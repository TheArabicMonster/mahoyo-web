/**
 * Étage 2 — Comparaison Motion-Diff (Original vs Port Web) par clips dynamiques recalés.
 *
 * Contrairement à une comparaison d'images fixes, cet outil :
 * 1. Indexe la vidéo walkthrough originale (ffmpeg → flux RGB 64×36 à 5 fps) en extrayant pour
 *    chaque frame : empreinte couleur hors-texte, luminance L(t), énergie de mouvement M(t) et
 *    flux optique grossier (dx, dy). L'index (~1-2 Mo/h) est mis en cache dans `reports/`.
 * 2. Rejoue le(s) script(s) `.ks` dans Playwright en enregistrant la vidéo continue (recordVideo)
 *    + journal KAG milliseconde par milliseconde : saute les pauses de lecture mais laisse chaque
 *    transition, animation, tremblement et timeline se dérouler à vitesse réelle.
 * 3. Découpe automatiquement les clips dynamiques, les recale sur la vidéo originale (alignement
 *    monotone + DTW sur luminance/mouvement) et calcule 3 scores : Visuel, Transition/Luminance,
 *    Dynamique/Mouvement.
 * 4. Génère pour les pires écarts un mini-clip MP4 côte-à-côte en boucle (Original | Diff | Web)
 *    et un dashboard HTML interactif (`reports/motion-diff-*.html`, hors git).
 *
 * Usage :
 *   npx tsx tools/compare-motion.ts --script 1-0.ks --video "/chemin/Part 1 Beginning.webm"
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import { basename, extname, join, normalize, resolve } from "node:path";
import { chromium } from "playwright";

const ROOT = resolve(import.meta.dirname, "..");
const DIST_DIR = join(ROOT, "dist");
const DEFAULT_ASSETS = join(ROOT, "public");
const DEFAULT_OUT_DIR = join(ROOT, "reports", "motion-diff");

const INDEX_FPS = 5;
const FW = 64;
const FH = 36;
const FRAME_BYTES = FW * FH * 3;
const GW = 16;
const GH = 9;

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webp": "image/webp",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ogg": "audio/ogg",
  ".opus": "audio/ogg",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".ks": "text/plain; charset=utf-8",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
};

type Cli = {
  scripts: string[];
  video: string;
  assets: string;
  outDir: string;
  maxClips: number;
  maxTimeSec: number;
  startHintSec: number;
  endHintSec: number | null;
  alignFromSec: number | null;
};

function parseArgs(argv: readonly string[]): Cli {
  const cli: Cli = {
    scripts: ["1-0.ks"],
    video: "",
    assets: process.env.MAHOYO_E2E_ASSETS?.trim() || DEFAULT_ASSETS,
    outDir: DEFAULT_OUT_DIR,
    maxClips: 12,
    maxTimeSec: 180,
    startHintSec: 0,
    endHintSec: null,
    alignFromSec: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--script" || a === "--scripts") cli.scripts = (argv[++i] ?? "1-0.ks").split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--video") cli.video = resolve(argv[++i] ?? "");
    else if (a === "--assets") cli.assets = resolve(argv[++i] ?? cli.assets);
    else if (a === "--out" || a === "--out-dir") cli.outDir = resolve(argv[++i] ?? cli.outDir);
    else if (a === "--max-clips") cli.maxClips = Math.max(1, Number.parseInt(argv[++i] ?? "12", 10) || 12);
    else if (a === "--max-time") cli.maxTimeSec = Math.max(10, Number.parseInt(argv[++i] ?? "180", 10) || 180);
    else if (a === "--start-sec") cli.startHintSec = Math.max(0, Number.parseFloat(argv[++i] ?? "0") || 0);
    else if (a === "--end-sec") cli.endHintSec = Number.parseFloat(argv[++i] ?? "") || null;
    else if (a === "--align-from") cli.alignFromSec = Number.parseFloat(argv[++i] ?? "") || null;
  }
  if (!cli.video) throw new Error("Option --video <fichier.webm|mp4> obligatoire");
  return cli;
}

type FrameFeature = {
  /** Grille 16×9 RGB (432 entiers 0..255). */
  sig: number[];
  /** Luminance moyenne (0..255). */
  luma: number;
  /** Énergie de mouvement inter-frames (0..255). */
  motion: number;
  /** Flux optique grossier (dx, dy) en pixels 64×36. */
  dx: number;
  dy: number;
};

type VideoIndex = {
  video: string;
  fps: number;
  frames: FrameFeature[];
};

/** Poids par cellule (16×9) : réduit l'impact de la zone de texte centrale (différence EN vs FR/JA). */
const CELL_WEIGHTS: number[] = (() => {
  const w: number[] = [];
  for (let gy = 0; gy < GH; gy++) {
    for (let gx = 0; gx < GW; gx++) {
      const inTextZone = gy >= 2 && gy <= 7 && gx >= 2 && gx <= 13;
      w.push(inTextZone ? 0.35 : 1.0);
    }
  }
  return w;
})();

function extractFrameFeature(cur: Uint8Array, prev: Uint8Array | null): FrameFeature {
  // 1. Signature 16×9 (blocs 4×4 de 64×36) + luminance moyenne
  const sig = new Array<number>(GW * GH * 3);
  let lumaSum = 0;
  for (let gy = 0; gy < GH; gy++) {
    for (let gx = 0; gx < GW; gx++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let dy = 0; dy < 4; dy++) {
        const y = gy * 4 + dy;
        for (let dx = 0; dx < 4; dx++) {
          const x = gx * 4 + dx;
          const p = (y * FW + x) * 3;
          r += cur[p]!;
          g += cur[p + 1]!;
          b += cur[p + 2]!;
        }
      }
      const rr = Math.round(r / 16);
      const gg = Math.round(g / 16);
      const bb = Math.round(b / 16);
      const idx = (gy * GW + gx) * 3;
      sig[idx] = rr;
      sig[idx + 1] = gg;
      sig[idx + 2] = bb;
      lumaSum += 0.299 * rr + 0.587 * gg + 0.114 * bb;
    }
  }
  const luma = Math.round((lumaSum / (GW * GH)) * 10) / 10;

  if (!prev) return { sig, luma, motion: 0, dx: 0, dy: 0 };

  // 2. Énergie de mouvement (hors texte bas/centre pondéré)
  let diffSum = 0;
  let weightSum = 0;
  for (let y = 0; y < FH; y++) {
    for (let x = 0; x < FW; x++) {
      const p = (y * FW + x) * 3;
      const d = Math.abs(cur[p]! - prev[p]!) + Math.abs(cur[p + 1]! - prev[p + 1]!) + Math.abs(cur[p + 2]! - prev[p + 2]!);
      diffSum += d;
      weightSum += 3;
    }
  }
  const motion = Math.round((diffSum / weightSum) * 10) / 10;

  // 3. Flux optique grossier par recherche SAD ±3 px sur la zone centrale 48×24 (si mouvement notable)
  let bestDx = 0;
  let bestDy = 0;
  if (motion > 1.5) {
    let bestSad = Infinity;
    for (let sy = -3; sy <= 3; sy++) {
      for (let sx = -3; sx <= 3; sx++) {
        let sad = 0;
        for (let y = 6; y < FH - 6; y += 2) {
          for (let x = 8; x < FW - 8; x += 2) {
            const p1 = (y * FW + x) * 3;
            const p2 = ((y + sy) * FW + (x + sx)) * 3;
            sad += Math.abs(cur[p1]! - prev[p2]!) + Math.abs(cur[p1 + 1]! - prev[p2 + 1]!) + Math.abs(cur[p1 + 2]! - prev[p2 + 2]!);
          }
        }
        if (sad < bestSad) {
          bestSad = sad;
          bestDx = sx;
          bestDy = sy;
        }
      }
    }
  }
  return { sig, luma, motion, dx: bestDx, dy: bestDy };
}

/** Extrait (ou charge depuis cache) les features temporelles d'une vidéo via ffmpeg pipe. */
async function indexVideo(videoPath: string, cacheDir: string, startSec = 0, endSec: number | null = null): Promise<VideoIndex> {
  const st = statSync(videoPath);
  const hash = createHash("sha1")
    .update(`${videoPath}:${st.size}:${st.mtimeMs}:${INDEX_FPS}:${startSec}:${endSec ?? "end"}`)
    .digest("hex")
    .slice(0, 12);
  const cachePath = join(cacheDir, `index-${basename(videoPath).replace(/[^a-z0-9._-]/gi, "_").slice(0, 40)}-${hash}.json`);
  if (existsSync(cachePath)) {
    console.log(`[compare-motion] index en cache : ${cachePath}`);
    return JSON.parse(readFileSync(cachePath, "utf8")) as VideoIndex;
  }

  console.log(`[compare-motion] indexation ffmpeg (${INDEX_FPS} fps) : ${basename(videoPath)}...`);
  const args = ["-v", "error"];
  if (startSec > 0) args.push("-ss", String(startSec));
  if (endSec !== null && endSec > startSec) args.push("-t", String(endSec - startSec));
  args.push("-i", videoPath, "-vf", `fps=${INDEX_FPS},scale=${FW}:${FH}:flags=fast_bilinear`, "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1");

  const frames: FrameFeature[] = [];
  let prev: Uint8Array | null = null;
  let leftover: Buffer = Buffer.alloc(0);

  await new Promise<void>((resolvePipe, rejectPipe) => {
    const proc = spawn("ffmpeg", args, { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    proc.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    proc.stdout.on("data", (chunk: Buffer) => {
      const buf = leftover.length > 0 ? Buffer.concat([leftover, chunk]) : chunk;
      let offset = 0;
      while (offset + FRAME_BYTES <= buf.length) {
        const frame = new Uint8Array(buf.subarray(offset, offset + FRAME_BYTES));
        frames.push(extractFrameFeature(frame, prev));
        prev = new Uint8Array(frame); // copie dédiée
        offset += FRAME_BYTES;
      }
      leftover = offset < buf.length ? Buffer.from(buf.subarray(offset)) : Buffer.alloc(0);
    });
    proc.on("error", rejectPipe);
    proc.on("close", (code) => {
      if (code !== 0 && frames.length === 0) rejectPipe(new Error(`ffmpeg exit ${code}: ${stderr}`));
      else resolvePipe();
    });
  });

  const index: VideoIndex = { video: videoPath, fps: INDEX_FPS, frames };
  mkdirSync(cacheDir, { recursive: true });
  writeFileSync(cachePath, JSON.stringify(index));
  console.log(`[compare-motion] ${frames.length} frames indexées (${(frames.length / INDEX_FPS).toFixed(1)}s)`);
  return index;
}

/** Distance visuelle pondérée (0 = identique, 255 = opposé) entre deux signatures 16×9 RGB. */
function visualDistance(a: readonly number[], b: readonly number[]): number {
  let sum = 0;
  let wSum = 0;
  for (let cell = 0; cell < GW * GH; cell++) {
    const w = CELL_WEIGHTS[cell]!;
    const i = cell * 3;
    const d = (Math.abs(a[i]! - b[i]!) + Math.abs(a[i + 1]! - b[i + 1]!) + Math.abs(a[i + 2]! - b[i + 2]!)) / 3;
    sum += d * w;
    wSum += w;
  }
  return sum / wSum;
}

function pearson(a: readonly number[], b: readonly number[]): number {
  const n = Math.min(a.length, b.length);
  if (n < 2) return 1;
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < n; i++) {
    ma += a[i]!;
    mb += b[i]!;
  }
  ma /= n;
  mb /= n;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    const xa = a[i]! - ma;
    const xb = b[i]! - mb;
    num += xa * xb;
    da += xa * xa;
    db += xb * xb;
  }
  if (da < 1e-6 && db < 1e-6) return 1;
  if (da < 1e-6 || db < 1e-6) return 0;
  return Math.max(-1, Math.min(1, num / Math.sqrt(da * db)));
}

function resample(values: readonly number[], targetLen: number): number[] {
  if (values.length === targetLen) return [...values];
  if (values.length === 0) return new Array<number>(targetLen).fill(0);
  const out = new Array<number>(targetLen);
  for (let i = 0; i < targetLen; i++) {
    const pos = (i * (values.length - 1)) / Math.max(1, targetLen - 1);
    const lo = Math.floor(pos);
    const hi = Math.min(values.length - 1, Math.ceil(pos));
    const t = pos - lo;
    out[i] = values[lo]! * (1 - t) + values[hi]! * t;
  }
  return out;
}

type KagEventLog = {
  tSec: number;
  script: string;
  page: number | null;
  instruction: number | null;
  state: string;
  bg: string | null;
  sprites: string[];
  transition: string | null;
  activeAnims: number;
};

/** Serveur statique combinant `dist/` et `public/assets`. */
function startStaticServer(distDir: string, assetsRoot: string): Promise<{ server: Server; baseUrl: string }> {
  return new Promise((resolveStart, rejectStart) => {
    const server = createHttpServer((req, res) => {
      const rawUrl = (req.url ?? "/").split("?")[0]!;
      let pathname = "/";
      try {
        pathname = decodeURIComponent(rawUrl);
      } catch {
        res.statusCode = 400;
        res.end();
        return;
      }
      if (pathname === "/") pathname = "/index.html";
      const safePath = normalize(pathname).replace(/^(\.\.(\/|\\|$))+/, "");
      const candidates = safePath.startsWith("/assets/")
        ? [join(assetsRoot, safePath), join(distDir, safePath)]
        : [join(distDir, safePath), join(assetsRoot, safePath)];
      let chosen: string | null = null;
      for (const candidate of candidates) {
        try {
          if (existsSync(candidate) && statSync(candidate).isFile()) {
            chosen = candidate;
            break;
          }
        } catch {
          // ignore
        }
      }
      if (!chosen) {
        res.statusCode = 404;
        res.end("Not found");
        return;
      }
      const ext = extname(chosen).toLowerCase();
      res.setHeader("Content-Type", MIME[ext] ?? "application/octet-stream");
      createReadStream(chosen).pipe(res);
    });
    server.once("error", rejectStart);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") return rejectStart(new Error("Port invalide"));
      resolveStart({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

/** Enregistre les scripts cibles en vidéo continue WebM + journal KAG horodaté. */
async function captureWebSession(
  scripts: readonly string[],
  assetsRoot: string,
  outDir: string,
  maxTimeSec: number,
): Promise<{ videoPath: string; events: KagEventLog[] }> {
  const { server, baseUrl } = await startStaticServer(DIST_DIR, assetsRoot);
  const browser = await chromium.launch({ headless: true });
  const rawVideoDir = join(outDir, "raw-web");
  mkdirSync(rawVideoDir, { recursive: true });

  const chainNext: Record<string, { to: string }[]> = {};
  for (let i = 0; i < scripts.length - 1; i++) {
    chainNext[scripts[i]!] = [{ to: scripts[i + 1]! }];
  }

  const events: KagEventLog[] = [];
  let recordedPath = "";

  try {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      serviceWorkers: "block",
      recordVideo: { dir: rawVideoDir, size: { width: 640, height: 360 } },
    });
    const page = await context.newPage();
    const recordStart = Date.now();

    await page.addInitScript(() => {
      try {
        sessionStorage.setItem("mahoyo-review-help-seen", "1");
        localStorage.setItem(
          "mahoyo.settings",
          JSON.stringify({
            language: "fr",
            skipUnread: false,
            display: {
              textSpeedUnread: 0,
              textSpeedRead: 0,
              instantUnreadPage: true,
              instantReadPage: true,
              stopAnimations: false,
              reduceMotion: false,
            },
            audio: { muted: true },
          }),
        );
      } catch {
        // ignore
      }
    });

    await page.route("**/story-chain.json", (route) =>
      route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          version: 1,
          first: scripts[0]!,
          next: chainNext,
          chapters: [{ id: "cmp", label: "Compare", file: scripts[0]!, arc: "Compare" }],
        }),
      }),
    );

    await page.goto(`${baseUrl}/?review=1#/title`, { waitUntil: "domcontentloaded", timeout: 20_000 });
    await page.locator(".mh-ui-new-game").waitFor({ state: "visible", timeout: 20_000 });
    await page.locator(".mh-ui-new-game").click();

    // Masque le HUD de revue pour ne pas polluer les captures comparatives
    await page.addStyleTag({ content: "#mh-review-hud, #mh-review-help, #mh-review-toast { display: none !important; }" });

    let seenGame = false;
    let lastStaticAt = 0;
    const deadline = Date.now() + maxTimeSec * 1000;

    while (Date.now() < deadline) {
      const sample = await page.evaluate(() => {
        const rev = (window as unknown as {
          __mhReview?: {
            snapshot(): {
              state: string;
              script: { scriptName: string | null; page: number | null; instruction: number | null };
              scene: { bg: string | null; sprites: { storage: string }[] };
              transition: { method: string; time: number } | null;
            };
          };
        }).__mhReview;
        const snap = rev?.snapshot() ?? null;
        // Compte uniquement les animations FINIES de scène (ignore l'indicateur de clic ET les boucles infinies loop=1).
        const activeAnims = document.getAnimations().filter((a) => {
          const eff = a.effect as KeyframeEffect | null;
          const target = eff?.target as HTMLElement | null;
          if (!target) return false;
          if (target.classList.contains("mh-stage-indicator") || target.classList.contains("mh-stage-wait")) return false;
          const timing = eff?.getTiming();
          if (timing && timing.iterations === Infinity) return false;
          return a.playState === "running";
        }).length;
        const choices = document.querySelectorAll(".mh-ui-choices button").length;
        return { snap, activeAnims, choices };
      });

      const tSec = Math.round(((Date.now() - recordStart) / 1000) * 100) / 100;
      const snap = sample.snap;
      if (snap) {
        if (snap.state !== "title" && snap.state !== "loading") seenGame = true;
        if (seenGame && snap.state === "title") break;

        events.push({
          tSec,
          script: snap.script.scriptName ?? scripts[0]!,
          page: snap.script.page,
          instruction: snap.script.instruction,
          state: snap.state,
          bg: snap.scene.bg,
          sprites: snap.scene.sprites.map((s) => s.storage),
          transition: snap.transition ? `${snap.transition.method}(${snap.transition.time}ms)` : null,
          activeAnims: sample.activeAnims,
        });

        if (snap.state === "waiting-choice" && sample.choices > 0) {
          await page.locator(".mh-ui-choices button").first().click().catch(() => {});
          lastStaticAt = 0;
        } else if (snap.state === "waiting-click") {
          if (sample.activeAnims > 0 || snap.transition) {
            // Laisse les animations et transitions se dérouler en temps réel !
            lastStaticAt = 0;
          } else {
            if (lastStaticAt === 0) lastStaticAt = Date.now();
            // Maintient 350 ms sur l'état posé (pour capturer les effets continus) puis avance
            if (Date.now() - lastStaticAt >= 350) {
              await page.keyboard.press("Enter").catch(() => {});
              lastStaticAt = 0;
            }
          }
        }
      }
      await page.waitForTimeout(80);
    }

    const video = page.video();
    await context.close();
    if (video) recordedPath = await video.path();
  } finally {
    await browser.close();
    server.close();
  }

  return { videoPath: recordedPath, events };
}

type DynamicClip = {
  id: number;
  webStartSec: number;
  webEndSec: number;
  refStartSec: number;
  refEndSec: number;
  script: string;
  page: number | null;
  instruction: number | null;
  bg: string | null;
  sprites: string[];
  transition: string | null;
  category: string;
  visualScore: number;
  transitionScore: number;
  motionScore: number;
  overallScore: number;
  cutsDetected: number;
  clipFile: string | null;
};

/** Découpe les segments dynamiques du web (où mouvement ou transition active) en clips de 1.2 à 8s. */
function segmentWebClips(webIndex: VideoIndex, events: readonly KagEventLog[]): { startF: number; endF: number; ev: KagEventLog }[] {
  const fps = webIndex.fps;
  const n = webIndex.frames.length;
  // Ignorer l'écran titre initial (premiers événements avant state !== "title" et !== "loading")
  const firstGameEv = events.find((e) => e.state !== "title" && e.state !== "loading");
  const startMinF = firstGameEv ? Math.max(0, Math.floor(firstGameEv.tSec * fps)) : 0;

  // Marque chaque frame active (mouvement > 2.2 OU transition/anim KAG en cours OU changement de bg)
  const active = new Uint8Array(n);
  for (let i = startMinF; i < n; i++) {
    if (webIndex.frames[i]!.motion > 2.2) active[i] = 1;
  }
  for (let i = 1; i < events.length; i++) {
    const e = events[i]!;
    const prev = events[i - 1]!;
    if (e.transition || e.activeAnims > 0 || e.bg !== prev.bg || e.sprites.join(",") !== prev.sprites.join(",")) {
      const f = Math.min(n - 1, Math.max(startMinF, Math.floor(e.tSec * fps)));
      for (let k = Math.max(startMinF, f - 2); k <= Math.min(n - 1, f + 4); k++) active[k] = 1;
    }
  }

  const raw: { startF: number; endF: number }[] = [];
  let i = startMinF;
  while (i < n) {
    if (!active[i]) {
      i++;
      continue;
    }
    const s = Math.max(startMinF, i - 2); // 0.4s avant
    while (i < n && (active[i] || (i + 2 < n && active[i + 2]))) i++;
    const e = Math.min(n - 1, i + 2); // 0.4s après
    if (e - s >= 5) {
      // Découpe les très longs clips (> 8s) en tranches de 6s pour un recalage DTW précis
      for (let cur = s; cur < e; cur += 30) {
        const end = Math.min(e, cur + 35);
        if (end - cur >= 5) raw.push({ startF: cur, endF: end });
      }
    }
  }

  const eventAt = (sec: number): KagEventLog => {
    let best = events[0] ?? {
      tSec: sec,
      script: "unknown",
      page: null,
      instruction: null,
      state: "playing",
      bg: null,
      sprites: [],
      transition: null,
      activeAnims: 0,
    };
    for (const e of events) {
      if (e.tSec <= sec + 0.2) best = e;
      else break;
    }
    return best;
  };

  return raw.map((seg) => ({ ...seg, ev: eventAt(((seg.startF + seg.endF) / 2) / fps) }));
}

/** Aligne un clip web sur la vidéo de référence (fenêtre glissante monotone + multi-échelle durée). */
function alignClipToReference(
  webFrames: readonly FrameFeature[],
  refFrames: readonly FrameFeature[],
  searchFromF: number,
  searchToF: number,
): {
  refStartF: number;
  refEndF: number;
  visualScore: number;
  transitionScore: number;
  motionScore: number;
  overallScore: number;
  cutsDetected: number;
} {
  const len = webFrames.length;
  const midWeb = webFrames[Math.floor(len / 2)]!;
  const startWeb = webFrames[0]!;
  const endWeb = webFrames[len - 1]!;

  // Passe 1 : recherche rapide du meilleur ancrage par 3 frames clés (début, milieu, fin)
  let bestCenter = Math.min(refFrames.length - 1, Math.max(0, searchFromF));
  let bestCoarse = Infinity;
  const lo = Math.max(0, searchFromF);
  const hi = Math.min(refFrames.length - len, searchToF);

  for (let s = lo; s <= hi; s += 2) {
    const m = Math.min(refFrames.length - 1, s + Math.floor(len / 2));
    const e = Math.min(refFrames.length - 1, s + len - 1);
    // Légère pénalité temporelle plafonnée (+4 unités RGB / 3 min, max +12) uniquement
    // après le premier ancrage (lo > 0) pour éviter les sauts sur écrans blancs/noirs.
    const timePenalty = lo > 0 ? Math.min(12, ((s - lo) / (INDEX_FPS * 180)) * 4) : 0;
    const d =
      visualDistance(startWeb.sig, refFrames[s]!.sig) * 0.3 +
      visualDistance(midWeb.sig, refFrames[m]!.sig) * 0.4 +
      visualDistance(endWeb.sig, refFrames[e]!.sig) * 0.3 +
      timePenalty;
    if (d < bestCoarse) {
      bestCoarse = d;
      bestCenter = s;
    }
  }

  // Passe 2 : raffinement local (±15 frames et échelles durée 0.75×..1.35×)
  let bestS = bestCenter;
  let bestLen = len;
  let bestScore = -1;
  let bestVisual = 0;
  let bestTrans = 0;
  let bestMotion = 0;

  const wLuma = webFrames.map((f) => f.luma);
  const wMotion = webFrames.map((f) => f.motion);
  const wFlow = webFrames.map((f) => Math.hypot(f.dx, f.dy));

  const scales = [0.8, 1.0, 1.25];
  for (const scale of scales) {
    const candLen = Math.max(4, Math.round(len * scale));
    const sLo = Math.max(0, bestCenter - 15);
    const sHi = Math.min(refFrames.length - candLen, bestCenter + 15);
    for (let s = sLo; s <= sHi; s++) {
      const slice = refFrames.slice(s, s + candLen);
      let visDistSum = 0;
      for (let k = 0; k < len; k++) {
        const rk = Math.min(slice.length - 1, Math.round((k * (slice.length - 1)) / Math.max(1, len - 1)));
        visDistSum += visualDistance(webFrames[k]!.sig, slice[rk]!.sig);
      }
      const meanVisDist = visDistSum / len;
      const visualScore = Math.max(0, Math.min(100, Math.round((1 - meanVisDist / 90) * 100)));

      const rLuma = resample(slice.map((f) => f.luma), len);
      const lumaDiff = wLuma.reduce((acc, v, idx) => acc + Math.abs(v - rLuma[idx]!), 0) / len;
      const lumaCorr = (pearson(wLuma, rLuma) + 1) / 2;
      const transitionScore = Math.max(0, Math.min(100, Math.round((lumaCorr * 0.6 + Math.max(0, 1 - lumaDiff / 60) * 0.4) * 100)));

      const rMotion = resample(slice.map((f) => f.motion), len);
      const rFlow = resample(slice.map((f) => Math.hypot(f.dx, f.dy)), len);
      const motionCorr = (pearson(wMotion, rMotion) + 1) / 2;
      const motionMagDiff = wMotion.reduce((acc, v, idx) => acc + Math.abs(v - rMotion[idx]!), 0) / len;
      const flowDiff = wFlow.reduce((acc, v, idx) => acc + Math.abs(v - rFlow[idx]!), 0) / len;
      const motionScore = Math.max(
        0,
        Math.min(100, Math.round((motionCorr * 0.45 + Math.max(0, 1 - motionMagDiff / 15) * 0.35 + Math.max(0, 1 - flowDiff / 2.5) * 0.2) * 100)),
      );

      const overall = Math.round(visualScore * 0.5 + transitionScore * 0.25 + motionScore * 0.25);
      if (overall > bestScore) {
        bestScore = overall;
        bestS = s;
        bestLen = candLen;
        bestVisual = visualScore;
        bestTrans = transitionScore;
        bestMotion = motionScore;
      }
    }
  }

  // Détecte les sauts/cuts isolés dans le web qui n'existent pas dans la référence
  let cutsDetected = 0;
  const rSlice = refFrames.slice(bestS, bestS + bestLen);
  const rLumaResampled = resample(rSlice.map((f) => f.luma), len);
  for (let k = 1; k < len; k++) {
    const dw = Math.abs(wLuma[k]! - wLuma[k - 1]!);
    const dr = Math.abs(rLumaResampled[k]! - rLumaResampled[k - 1]!);
    if (dw > 35 && dr < 15) cutsDetected += 1;
  }

  return {
    refStartF: bestS,
    refEndF: bestS + bestLen - 1,
    visualScore: bestVisual,
    transitionScore: bestTrans,
    motionScore: bestMotion,
    overallScore: Math.max(0, bestScore - cutsDetected * 8),
    cutsDetected,
  };
}

/** Génère un mini-clip MP4 3 panneaux (Original | Diff amplifié | Web) synchronisé. */
function renderSideBySideClip(
  refVideo: string,
  webVideo: string,
  refStartSec: number,
  refDurSec: number,
  webStartSec: number,
  webDurSec: number,
  outMp4: string,
): boolean {
  const dur = Math.max(1.2, Math.min(8.0, Math.max(refDurSec, webDurSec)));
  const filter = [
    `[0:v]scale=480:270:flags=fast_bilinear,fps=15,format=rgb24,setpts=PTS-STARTPTS[ref]`,
    `[1:v]scale=480:270:flags=fast_bilinear,fps=15,format=rgb24,setpts=PTS-STARTPTS[web]`,
    `[ref]split=2[ref1][ref2]`,
    `[web]split=2[web1][web2]`,
    `[ref1][web1]blend=all_mode=difference,eq=contrast=3.0:brightness=0.05[diff]`,
    `[ref2][diff][web2]hstack=inputs=3,format=yuv420p[out]`,
  ].join(";");

  const res = spawnSync(
    "ffmpeg",
    [
      "-y",
      "-v",
      "error",
      "-ss",
      refStartSec.toFixed(2),
      "-t",
      dur.toFixed(2),
      "-i",
      refVideo,
      "-ss",
      webStartSec.toFixed(2),
      "-t",
      dur.toFixed(2),
      "-i",
      webVideo,
      "-filter_complex",
      filter,
      "-map",
      "[out]",
      "-an",
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "24",
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      outMp4,
    ],
    { stdio: "pipe" },
  );
  return res.status === 0 && existsSync(outMp4);
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function buildHtmlReport(scripts: readonly string[], refVideo: string, clips: readonly DynamicClip[]): string {
  const groups = new Map<string, DynamicClip[]>();
  for (const c of clips) {
    const arr = groups.get(c.category) ?? [];
    arr.push(c);
    groups.set(c.category, arr);
  }
  const avgOverall = clips.length ? Math.round(clips.reduce((s, c) => s + c.overallScore, 0) / clips.length) : 0;
  const badCount = clips.filter((c) => c.overallScore < 75).length;

  const badge = (score: number): string => {
    const cls = score >= 85 ? "ok" : score >= 70 ? "warn" : "bad";
    return `<span class="badge ${cls}">${score}%</span>`;
  };

  const cards = clips
    .map(
      (c) => `
    <article class="card" data-cat="${escapeHtml(c.category)}" data-score="${c.overallScore}">
      <header>
        <div>
          <strong>#${c.id} — ${escapeHtml(c.script)} p${c.page ?? "?"}:i${c.instruction ?? "?"}</strong>
          <span class="meta">catégorie: <code>${escapeHtml(c.category)}</code> · bg: <code>${escapeHtml(c.bg ?? "none")}</code>${c.transition ? ` · ${escapeHtml(c.transition)}` : ""}</span>
        </div>
        <div class="scores">
          Global ${badge(c.overallScore)} · Visuel ${badge(c.visualScore)} · Transition ${badge(c.transitionScore)} · Mouvement ${badge(c.motionScore)}
          ${c.cutsDetected > 0 ? `<span class="badge bad">${c.cutsDetected} cut(s)</span>` : ""}
        </div>
      </header>
      <p class="times">Original: ${c.refStartSec.toFixed(1)}s → ${c.refEndSec.toFixed(1)}s | Web: ${c.webStartSec.toFixed(1)}s → ${c.webEndSec.toFixed(1)}s | Sprites: <code>${escapeHtml(c.sprites.join(", ") || "aucun")}</code></p>
      ${
        c.clipFile
          ? `<div class="video-wrap">
              <div class="labels"><span>Original (PS5)</span><span>Diff mouvement (×3)</span><span>Port Web (mahoyo-web)</span></div>
              <video src="${escapeHtml(c.clipFile)}" controls loop muted playsinline preload="metadata"></video>
              <div class="controls">
                <button type="button" onclick="setRate(this, 0.25)">0.25×</button>
                <button type="button" onclick="setRate(this, 0.5)">0.5×</button>
                <button type="button" onclick="setRate(this, 1)">1×</button>
                <button type="button" onclick="step(this, -1/15)">◀ −1 img</button>
                <button type="button" onclick="step(this, 1/15)">+1 img ▶</button>
              </div>
            </div>`
          : `<p class="meta">Clip vidéo non généré (score au-dessus du top ${clips.filter((x) => x.clipFile).length} pires écarts).</p>`
      }
    </article>`,
    )
    .join("\n");

  return `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8" />
<title>Motion-Diff — ${escapeHtml(scripts.join(", "))}</title>
<style>
  body { margin: 0; padding: 24px; background: #0c141d; color: #e8f1f3; font: 14px/1.5 system-ui, sans-serif; }
  h1 { margin: 0 0 6px; font-size: 20px; }
  .summary { display: flex; gap: 16px; flex-wrap: wrap; margin: 12px 0 20px; padding: 12px 16px; background: #132230; border: 1px solid #2a4659; border-radius: 8px; }
  .card { margin: 0 0 18px; padding: 14px 16px; background: #12202d; border: 1px solid #253d4e; border-radius: 8px; }
  .card header { display: flex; justify-content: space-between; align-items: baseline; flex-wrap: wrap; gap: 8px; }
  .meta, .times { color: #9db6c4; font-size: 12.5px; margin: 4px 0 10px; }
  code { background: #0a121a; padding: 1px 5px; border-radius: 4px; color: #8de4dc; }
  .badge { display: inline-block; padding: 1px 7px; border-radius: 999px; font-weight: 700; font-size: 12px; }
  .badge.ok { background: #164438; color: #7af0c2; }
  .badge.warn { background: #4d3b14; color: #ffd479; }
  .badge.bad { background: #5a1c22; color: #ff9aa2; }
  .video-wrap { max-width: 1120px; }
  .labels { display: grid; grid-template-columns: repeat(3, 1fr); font-size: 12px; color: #9ec5d4; text-align: center; margin-bottom: 4px; }
  video { width: 100%; border-radius: 6px; background: #000; display: block; }
  .controls { display: flex; gap: 6px; margin-top: 8px; }
  .controls button { background: #1c3142; color: #e8f1f3; border: 1px solid #355870; border-radius: 5px; padding: 4px 10px; cursor: pointer; font-size: 12px; }
  .controls button:hover { background: #26445b; }
</style>
</head>
<body>
  <h1>Comparaison Motion-Diff : ${escapeHtml(scripts.join(" → "))}</h1>
  <p class="meta">Référence : <code>${escapeHtml(basename(refVideo))}</code> · Trié du plus gros écart au plus petit</p>
  <div class="summary">
    <div><strong>${clips.length}</strong> clips dynamiques analysés</div>
    <div>Score moyen : ${badge(avgOverall)}</div>
    <div>Clips &lt; 75 % : <strong>${badCount}</strong></div>
    <div>Classes : ${[...groups.entries()].map(([k, v]) => `<code>${escapeHtml(k)}</code> (${v.length})`).join(" · ")}</div>
  </div>
  ${cards}
  <script>
    function setRate(btn, rate) {
      const v = btn.closest('.video-wrap').querySelector('video');
      v.playbackRate = rate;
      v.play();
    }
    function step(btn, delta) {
      const v = btn.closest('.video-wrap').querySelector('video');
      v.pause();
      v.currentTime = Math.max(0, Math.min(v.duration || 0, v.currentTime + delta));
    }
  </script>
</body>
</html>`;
}

async function main(): Promise<void> {
  const cli = parseArgs(process.argv.slice(2));
  if (!existsSync(cli.video)) throw new Error(`Vidéo introuvable : ${cli.video}`);
  if (!existsSync(join(DIST_DIR, "index.html"))) throw new Error(`dist/ manquant — lancez npm run build`);

  mkdirSync(cli.outDir, { recursive: true });
  const cacheDir = join(ROOT, "reports", "video-cache");

  // 1. Indexation de la vidéo de référence (mise en cache sur disque)
  const refIndex = await indexVideo(cli.video, cacheDir, cli.startHintSec, cli.endHintSec);

  // 2. Capture vidéo continue + journal KAG du port Web
  console.log(`[compare-motion] capture Playwright : ${cli.scripts.join(" → ")}...`);
  const { videoPath: webVideo, events } = await captureWebSession(cli.scripts, cli.assets, cli.outDir, cli.maxTimeSec);
  if (!webVideo || !existsSync(webVideo)) throw new Error("Échec de l'enregistrement vidéo Playwright");
  const webIndex = await indexVideo(webVideo, cli.outDir);

  // 3. Découpage en clips dynamiques + alignement monotone sur la référence
  const segments = segmentWebClips(webIndex, events);
  console.log(`[compare-motion] ${segments.length} clip(s) dynamique(s) détecté(s)`);

  const clips: DynamicClip[] = [];
  let cursorRefF =
    cli.alignFromSec !== null
      ? Math.max(0, Math.round((cli.alignFromSec - cli.startHintSec) * INDEX_FPS))
      : 0;
  let anchored = cli.alignFromSec !== null;

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    const subFrames = webIndex.frames.slice(seg.startF, seg.endF + 1);
    const meanLuma = subFrames.reduce((acc, f) => acc + f.luma, 0) / Math.max(1, subFrames.length);
    const isSolidClip = meanLuma < 12 || meanLuma > 243;
    // Avant le premier ancrage sur une scène non-unie, on balaie toute la vidéo de référence
    // afin qu'un script en milieu de vidéo (ex. 1-4.ks, 1-5.ks) s'ancre à la bonne minute.
    const searchFrom = anchored ? Math.max(0, cursorRefF - 25) : cursorRefF;
    const searchTo = anchored
      ? Math.min(refIndex.frames.length - 1, cursorRefF + 360 * INDEX_FPS)
      : refIndex.frames.length - 1;
    const match = alignClipToReference(subFrames, refIndex.frames, searchFrom, searchTo);
    if (!isSolidClip && match.overallScore >= 60) {
      cursorRefF = Math.max(cursorRefF, match.refStartF);
      anchored = true;
    }

    const cat = seg.ev.transition
      ? "transition"
      : seg.ev.sprites.length > 0
        ? "sprite-ou-partbg"
        : seg.ev.bg
          ? "fond-bg"
          : "autre";

    clips.push({
      id: i + 1,
      webStartSec: Math.round((seg.startF / webIndex.fps) * 100) / 100,
      webEndSec: Math.round((seg.endF / webIndex.fps) * 100) / 100,
      refStartSec: Math.round((cli.startHintSec + match.refStartF / refIndex.fps) * 100) / 100,
      refEndSec: Math.round((cli.startHintSec + match.refEndF / refIndex.fps) * 100) / 100,
      script: seg.ev.script,
      page: seg.ev.page,
      instruction: seg.ev.instruction,
      bg: seg.ev.bg,
      sprites: seg.ev.sprites,
      transition: seg.ev.transition,
      category: cat,
      visualScore: match.visualScore,
      transitionScore: match.transitionScore,
      motionScore: match.motionScore,
      overallScore: match.overallScore,
      cutsDetected: match.cutsDetected,
      clipFile: null,
    });
  }

  // Tri du pire écart au meilleur
  clips.sort((a, b) => a.overallScore - b.overallScore);

  // 4. Génération des mini-clips MP4 côte-à-côte pour les top N pires écarts
  const clipsDir = join(cli.outDir, "clips");
  mkdirSync(clipsDir, { recursive: true });
  const toRender = clips.slice(0, cli.maxClips);
  for (const clip of toRender) {
    const fileName = `clip-${String(clip.id).padStart(3, "0")}-${clip.script.replace(/[^a-z0-9_-]/gi, "")}.mp4`;
    const outMp4 = join(clipsDir, fileName);
    const ok = renderSideBySideClip(
      cli.video,
      webVideo,
      clip.refStartSec,
      clip.refEndSec - clip.refStartSec,
      clip.webStartSec,
      clip.webEndSec - clip.webStartSec,
      outMp4,
    );
    if (ok) clip.clipFile = `clips/${fileName}`;
  }

  const slug = cli.scripts.join("_").replace(/[^a-z0-9_-]/gi, "");
  const jsonPath = join(cli.outDir, `motion-diff-${slug}.json`);
  const htmlPath = join(cli.outDir, `motion-diff-${slug}.html`);
  writeFileSync(jsonPath, JSON.stringify({ generatedAt: new Date().toISOString(), scripts: cli.scripts, video: cli.video, clips }, null, 2));
  writeFileSync(htmlPath, buildHtmlReport(cli.scripts, cli.video, clips));

  const avg = clips.length ? Math.round(clips.reduce((s, c) => s + c.overallScore, 0) / clips.length) : 0;
  console.log(`\n=== RÉSUMÉ MOTION-DIFF (${cli.scripts.join(" → ")}) ===`);
  console.log(`Clips analysés : ${clips.length} | Score moyen : ${avg}% | MP4 générés : ${clips.filter((c) => c.clipFile).length}`);
  for (const c of clips.slice(0, 8)) {
    console.log(
      `  #${String(c.id).padStart(2)} ${c.script} p${c.page}:i${c.instruction} global=${c.overallScore}% (vis=${c.visualScore}% trans=${c.transitionScore}% mot=${c.motionScore}% cuts=${c.cutsDetected}) ref=${c.refStartSec.toFixed(1)}s bg=${c.bg}`,
    );
  }
  console.log(`Dashboard HTML : ${htmlPath}`);
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
