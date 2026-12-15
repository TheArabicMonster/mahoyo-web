/**
 * Étage 2 — Comparaison Motion-Diff (Original vs Port Web) par clips dynamiques recalés.
 *
 * Pipeline v2 (0 token LLM) :
 * 1. Indexe la vidéo walkthrough originale (ffmpeg → flux RGB 64×36 à 5 fps) : empreinte couleur
 *    16×9 hors-texte, empreinte gradients Sobel 16×9 (insensible au black-lift PS5), luminance L(t),
 *    énergie de mouvement M(t) et flux optique grossier (dx, dy). Cache sur disque dans `reports/`.
 * 2. Rejoue le(s) script(s) `.ks` dans Playwright (mode Zero-Text par défaut : masque la textbox Web)
 *    et journalise l'état KAG + boîtes englobantes DOM exactes des sprites visibles (Piste 5).
 * 3. Découpe les clips, les recale globalement par programmation dynamique monotone (Viterbi DP +
 *    filtrage d'états stables + ancrage 3 phases t0/t0.5/t1 pour panoramiques longs, Piste 4).
 * 4. Analyse chaque scène posée en v2 (640×360) : masque texte crêtes 1D + normalisation affine IRLS +
 *    GMS / Edge Cosine / Tiled Worst-3 SSIM + détection multi-échelle `(Δx, Δy)` par sprite DOM.
 * 5. Génère les mini-clips MP4 3 panneaux pour les pires écarts et le dashboard HTML interactif.
 *
 * Usage :
 *   npx tsx tools/compare-motion.ts --script 1-2.ks --video "/chemin/ref.webm" [--metrics v2|legacy] [--zero-text]
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import { basename, extname, join, normalize, resolve } from "node:path";
import { chromium } from "playwright";
import {
  V2_ANALYSIS_HEIGHT,
  V2_ANALYSIS_WIDTH,
  V2_ZERO_TEXT_CSS,
  analyzeFramePairV2,
  computeEdgeGrid16x9,
  evaluatePanPhaseScore,
  isSteadyRefFrame,
  multiFeatureDistance,
  stageRectToNormalizedBbox,
  viterbiAlignClips,
  type FrameAnalysisV2,
  type SpriteDomBbox,
  type ViterbiClipInput,
} from "./visual-metrics-lib.js";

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

type MetricsMode = "v2" | "legacy";
type AlignMode = "viterbi" | "greedy";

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
  fromPage: number;
  toPage: number | null;
  metricsMode: MetricsMode;
  alignMode: AlignMode;
  zeroText: boolean;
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
    fromPage: 0,
    toPage: null,
    metricsMode: "v2",
    alignMode: "viterbi",
    zeroText: true,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--script" || a === "--scripts") cli.scripts = (argv[++i] ?? "1-0.ks").split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--video") cli.video = resolve(argv[++i] ?? "");
    else if (a === "--assets") cli.assets = resolve(argv[++i] ?? cli.assets);
    else if (a === "--out" || a === "--out-dir") cli.outDir = resolve(argv[++i] ?? cli.outDir);
    else if (a === "--max-clips") cli.maxClips = Math.max(0, Number.parseInt(argv[++i] ?? "12", 10) || 12);
    else if (a === "--max-time") cli.maxTimeSec = Math.max(10, Number.parseInt(argv[++i] ?? "180", 10) || 180);
    else if (a === "--start-sec") cli.startHintSec = Math.max(0, Number.parseFloat(argv[++i] ?? "0") || 0);
    else if (a === "--end-sec") cli.endHintSec = Number.parseFloat(argv[++i] ?? "") || null;
    else if (a === "--align-from") cli.alignFromSec = Number.parseFloat(argv[++i] ?? "") || null;
    else if (a === "--from-page") cli.fromPage = Math.max(0, Number.parseInt(argv[++i] ?? "0", 10) || 0);
    else if (a === "--to-page") cli.toPage = Number.parseInt(argv[++i] ?? "", 10);
    else if (a === "--metrics") {
      const m = (argv[++i] ?? "v2").trim().toLowerCase();
      if (m !== "v2" && m !== "legacy") throw new Error(`--metrics invalide : ${m} (attendu v2 ou legacy)`);
      cli.metricsMode = m;
    } else if (a === "--align") {
      const m = (argv[++i] ?? "viterbi").trim().toLowerCase();
      if (m !== "viterbi" && m !== "greedy") throw new Error(`--align invalide : ${m} (attendu viterbi ou greedy)`);
      cli.alignMode = m;
    } else if (a === "--zero-text") {
      cli.zeroText = true;
    } else if (a === "--no-zero-text") {
      cli.zeroText = false;
    }
  }
  if (!cli.video) throw new Error("Option --video <fichier.webm|mp4> obligatoire");
  return cli;
}

type FrameFeature = {
  /** Grille 16×9 RGB (432 entiers 0..255). */
  sig: number[];
  /** Grille 16×9 d'énergie de gradients Sobel (144 entiers 0..255, v2). */
  edgeSig?: number[];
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
  version?: number;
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
  const edgeSig = computeEdgeGrid16x9(cur, FW, FH);

  if (!prev) return { sig, edgeSig, luma, motion: 0, dx: 0, dy: 0 };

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
  return { sig, edgeSig, luma, motion, dx: bestDx, dy: bestDy };
}

/** Extrait (ou charge depuis cache) les features temporelles d'une vidéo via ffmpeg pipe. */
async function indexVideo(videoPath: string, cacheDir: string, startSec = 0, endSec: number | null = null): Promise<VideoIndex> {
  const st = statSync(videoPath);
  const hash = createHash("sha1")
    .update(`v2:${videoPath}:${st.size}:${st.mtimeMs}:${INDEX_FPS}:${startSec}:${endSec ?? "end"}`)
    .digest("hex")
    .slice(0, 12);
  const cachePath = join(cacheDir, `index-v2-${basename(videoPath).replace(/[^a-z0-9._-]/gi, "_").slice(0, 40)}-${hash}.json`);
  if (existsSync(cachePath)) {
    console.log(`[compare-motion] index v2 en cache : ${cachePath}`);
    return JSON.parse(readFileSync(cachePath, "utf8")) as VideoIndex;
  }

  console.log(`[compare-motion] indexation ffmpeg v2 (${INDEX_FPS} fps, RGB+Sobel) : ${basename(videoPath)}...`);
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
        prev = new Uint8Array(frame);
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

  const index: VideoIndex = { video: videoPath, fps: INDEX_FPS, version: 2, frames };
  mkdirSync(cacheDir, { recursive: true });
  writeFileSync(cachePath, JSON.stringify(index));
  console.log(`[compare-motion] ${frames.length} frames indexées (${(frames.length / INDEX_FPS).toFixed(1)}s)`);
  return index;
}

/** Extrait une unique frame RGB24 à la résolution cible via ffmpeg (rapide avec `-ss` avant `-i`). */
function extractSingleFrameRgb(videoPath: string, timeSec: number, width: number, height: number): Uint8Array | null {
  const expected = width * height * 3;
  const res = spawnSync(
    "ffmpeg",
    [
      "-v",
      "error",
      "-ss",
      Math.max(0, timeSec).toFixed(3),
      "-i",
      videoPath,
      "-frames:v",
      "1",
      "-vf",
      `scale=${width}:${height}:flags=bicubic,setsar=1`,
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgb24",
      "pipe:1",
    ],
    { maxBuffer: expected + 1024 * 64 },
  );
  if (res.status !== 0 || !res.stdout || res.stdout.length < expected) return null;
  return new Uint8Array(res.stdout.subarray(0, expected));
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
  spriteRects: SpriteDomBbox[];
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

/** Enregistre les scripts cibles en vidéo continue WebM + journal KAG horodaté + BBox DOM des sprites. */
async function captureWebSession(
  cli: Cli,
): Promise<{ videoPath: string; events: KagEventLog[] }> {
  const { server, baseUrl } = await startStaticServer(DIST_DIR, cli.assets);
  const browser = await chromium.launch({ headless: true });
  const rawVideoDir = join(cli.outDir, "raw-web");
  mkdirSync(rawVideoDir, { recursive: true });

  const chainNext: Record<string, { to: string }[]> = {};
  for (let i = 0; i < cli.scripts.length - 1; i++) {
    chainNext[cli.scripts[i]!] = [{ to: cli.scripts[i + 1]! }];
  }

  const events: KagEventLog[] = [];
  let recordedPath = "";

  try {
    const context = await browser.newContext({
      viewport: { width: 1024, height: 576 },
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
            skipUnread: true,
            display: {
              textSpeedUnread: 0,
              textSpeedRead: 0,
              instantUnreadPage: true,
              instantReadPage: true,
              fastForwardScope: "all",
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
          first: cli.scripts[0]!,
          next: chainNext,
          chapters: [{ id: "cmp", label: "Compare", file: cli.scripts[0]!, arc: "Compare" }],
        }),
      }),
    );

    await page.goto(`${baseUrl}/?review=1#/title`, { waitUntil: "domcontentloaded", timeout: 25_000 });
    await page.locator(".mh-ui-new-game").waitFor({ state: "visible", timeout: 25_000 });
    await page.locator(".mh-ui-new-game").click();

    const hideCss = [
      "#mh-review-hud, #mh-review-help, #mh-review-toast { display: none !important; }",
      cli.zeroText ? V2_ZERO_TEXT_CSS : "",
    ]
      .filter(Boolean)
      .join("\n");
    await page.addStyleTag({ content: hideCss });

    const readSample = async () =>
      page.evaluate(() => {
        const rev = (window as unknown as {
          __mhReview?: {
            snapshot(): {
              state: string;
              mode: string;
              script: { scriptName: string | null; page: number | null; instruction: number | null };
              scene: {
                bg: string | null;
                sprites: { id: string; storage: string; x: number; y: number; z: number; opacity: number; visible?: boolean }[];
              };
              transition: { method: string; timeMs?: number; time?: number } | null;
            };
          };
        }).__mhReview;
        const snap = rev?.snapshot() ?? null;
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

        const stageEl = document.getElementById("stage");
        const stageRect = stageEl?.getBoundingClientRect() ?? null;
        const rawSpriteRects: {
          id: string;
          storage: string;
          left: number;
          top: number;
          width: number;
          height: number;
          stageX?: number;
          stageY?: number;
          z?: number;
        }[] = [];

        if (stageRect && snap) {
          const metaById = new Map(snap.scene.sprites.map((s) => [s.id, s]));
          const els = document.querySelectorAll<HTMLElement>("#stage-sprites [data-sprite-id]");
          for (const el of els) {
            const id = el.dataset.spriteId ?? "";
            const meta = metaById.get(id);
            if (!meta || meta.visible === false || meta.opacity <= 0.05) continue;
            const style = getComputedStyle(el);
            if (style.display === "none" || style.visibility === "hidden" || Number.parseFloat(style.opacity || "1") <= 0.05) {
              continue;
            }
            const r = el.getBoundingClientRect();
            if (r.width <= 1 || r.height <= 1) continue;
            rawSpriteRects.push({
              id,
              storage: meta.storage,
              left: r.left,
              top: r.top,
              width: r.width,
              height: r.height,
              stageX: meta.x,
              stageY: meta.y,
              z: meta.z,
            });
          }
        }
        return {
          snap,
          activeAnims,
          choices,
          stageRect: stageRect
            ? { left: stageRect.left, top: stageRect.top, width: stageRect.width, height: stageRect.height }
            : null,
          rawSpriteRects,
        };
      });

    // Attente démarrage (sortie de l'écran titre)
    const bootDeadline = Date.now() + 20_000;
    while (Date.now() < bootDeadline) {
      const { snap } = await readSample();
      if (snap && snap.state !== "title" && snap.state !== "loading") break;
      await page.waitForTimeout(40);
    }

    // Avance rapide optionnelle jusqu'à `--from-page`
    if (cli.fromPage > 0) {
      console.log(`[compare-motion] avance rapide jusqu'à la page ${cli.fromPage}…`);
      let ctrlHeld = false;
      const ffDeadline = Date.now() + 120_000;
      while (Date.now() < ffDeadline) {
        const { snap, choices } = await readSample();
        if (!snap) {
          await page.waitForTimeout(40);
          continue;
        }
        if (snap.state === "title") break;
        const curPage = snap.script.page;
        if (curPage !== null && curPage >= cli.fromPage) break;
        if (snap.state === "waiting-choice" && choices > 0) {
          if (ctrlHeld) {
            await page.keyboard.up("Control").catch(() => undefined);
            ctrlHeld = false;
          }
          await page.locator(".mh-ui-choices button").first().click().catch(() => undefined);
          await page.waitForTimeout(40);
          continue;
        }
        const remaining = curPage !== null ? cli.fromPage - curPage : 10;
        if (remaining > 2) {
          if (!ctrlHeld) {
            await page.keyboard.down("Control").catch(() => undefined);
            ctrlHeld = true;
          }
          await page.waitForTimeout(40);
        } else {
          if (ctrlHeld) {
            await page.keyboard.up("Control").catch(() => undefined);
            ctrlHeld = false;
          }
          if (snap.state === "waiting-click") {
            await page.keyboard.press("Enter").catch(() => undefined);
            await page.waitForTimeout(60);
          } else {
            await page.waitForTimeout(40);
          }
        }
      }
      if (ctrlHeld) await page.keyboard.up("Control").catch(() => undefined);
    }

    let seenGame = false;
    let lastStaticAt = 0;
    const deadline = Date.now() + cli.maxTimeSec * 1000;

    while (Date.now() < deadline) {
      const sample = await readSample();
      const tSec = Math.round(((Date.now() - recordStart) / 1000) * 100) / 100;
      const snap = sample.snap;
      if (snap) {
        if (snap.state !== "title" && snap.state !== "loading") seenGame = true;
        if (seenGame && snap.state === "title") break;
        if (cli.toPage !== null && snap.script.page !== null && snap.script.page > cli.toPage) break;

        const spriteRects: SpriteDomBbox[] = [];
        if (sample.stageRect) {
          for (const sr of sample.rawSpriteRects) {
            const bbox = stageRectToNormalizedBbox(sr, sample.stageRect);
            if (!bbox) continue;
            // Ignore les fonds noirs/pleins écrans qui couvrent >= 95 % de la scène
            if (sr.storage === "black" || (bbox.x1 - bbox.x0 >= 0.96 && bbox.y1 - bbox.y0 >= 0.96)) continue;
            spriteRects.push({
              id: sr.id,
              storage: sr.storage,
              bbox,
              stageX: sr.stageX,
              stageY: sr.stageY,
              z: sr.z,
            });
          }
        }

        const transMs = snap.transition?.timeMs ?? snap.transition?.time ?? 0;
        events.push({
          tSec,
          script: snap.script.scriptName ?? cli.scripts[0]!,
          page: snap.script.page,
          instruction: snap.script.instruction,
          state: snap.state,
          bg: snap.scene.bg,
          sprites: snap.scene.sprites.map((s) => s.storage),
          spriteRects,
          transition: snap.transition ? `${snap.transition.method}(${transMs}ms)` : null,
          activeAnims: sample.activeAnims,
        });

        if (snap.state === "waiting-choice" && sample.choices > 0) {
          await page.locator(".mh-ui-choices button").first().click().catch(() => {});
          lastStaticAt = 0;
        } else if (snap.state === "waiting-click") {
          if (sample.activeAnims > 0 || snap.transition) {
            lastStaticAt = 0;
          } else {
            if (lastStaticAt === 0) lastStaticAt = Date.now();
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
  isLongPan?: boolean;
  panPhaseScore?: number;
  v2?: FrameAnalysisV2 | null;
  clipFile: string | null;
};

/** Découpe les segments dynamiques/changements de scène du web en clips de 1.2 à 8s. */
function segmentWebClips(webIndex: VideoIndex, events: readonly KagEventLog[]): { startF: number; endF: number; ev: KagEventLog; settledF: number }[] {
  const fps = webIndex.fps;
  const n = webIndex.frames.length;
  const firstGameEv = events.find((e) => e.state !== "title" && e.state !== "loading");
  const startMinF = firstGameEv ? Math.max(0, Math.floor(firstGameEv.tSec * fps)) : 0;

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
    const s = Math.max(startMinF, i - 2);
    while (i < n && (active[i] || (i + 2 < n && active[i + 2]))) i++;
    const e = Math.min(n - 1, i + 2);
    if (e - s >= 5) {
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
      spriteRects: [],
      transition: null,
      activeAnims: 0,
    };
    for (const e of events) {
      if (e.tSec <= sec + 0.25) best = e;
      else break;
    }
    return best;
  };

  return raw.map((seg) => {
    // Choisit la frame web la plus posée (motion minimale dans la seconde moitié du clip) pour le scoring v2
    const halfStart = Math.min(seg.endF, seg.startF + Math.floor((seg.endF - seg.startF) * 0.55));
    let settledF = seg.endF;
    let bestMot = Infinity;
    for (let f = halfStart; f <= seg.endF; f++) {
      const m = webIndex.frames[f]?.motion ?? 99;
      if (m < bestMot) {
        bestMot = m;
        settledF = f;
      }
    }
    return { ...seg, settledF, ev: eventAt(settledF / fps) };
  });
}

/** Raffine localement un clip web autour d'un ancrage de référence (multi-échelle durée + panoramique 3 phases). */
function refineClipAtAnchor(
  webFrames: readonly FrameFeature[],
  refFrames: readonly FrameFeature[],
  anchorRefF: number,
  windowRadius = 20,
): {
  refStartF: number;
  refEndF: number;
  refSettledF: number;
  visualScore: number;
  transitionScore: number;
  motionScore: number;
  overallScore: number;
  cutsDetected: number;
  isLongPan: boolean;
  panPhaseScore: number | undefined;
} {
  const len = webFrames.length;
  const wLuma = webFrames.map((f) => f.luma);
  const wMotion = webFrames.map((f) => f.motion);
  const wFlow = webFrames.map((f) => Math.hypot(f.dx, f.dy));
  const meanMotion = wMotion.reduce((a, b) => a + b, 0) / Math.max(1, len);
  const isLongPan = len >= 18 && meanMotion >= 1.4;

  let bestS = Math.max(0, Math.min(refFrames.length - len, anchorRefF));
  let bestLen = len;
  let bestScore = -1;
  let bestVisual = 0;
  let bestTrans = 0;
  let bestMotion = 0;
  let bestPanPhase: number | undefined;

  const scales = isLongPan ? [0.75, 1.0, 1.35, 1.75] : [0.8, 1.0, 1.25];
  for (const scale of scales) {
    const candLen = Math.max(4, Math.round(len * scale));
    const sLo = Math.max(0, anchorRefF - windowRadius);
    const sHi = Math.min(refFrames.length - candLen, anchorRefF + windowRadius);
    for (let s = sLo; s <= sHi; s++) {
      const slice = refFrames.slice(s, s + candLen);
      let visDistSum = 0;
      for (let k = 0; k < len; k++) {
        const rk = Math.min(slice.length - 1, Math.round((k * (slice.length - 1)) / Math.max(1, len - 1)));
        visDistSum += multiFeatureDistance(webFrames[k]!, slice[rk]!, CELL_WEIGHTS);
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

      let panScoreVal: number | undefined;
      let overall: number;
      if (isLongPan) {
        const pan = evaluatePanPhaseScore(webFrames, slice, CELL_WEIGHTS);
        panScoreVal = pan.panScore;
        overall = Math.round(visualScore * 0.35 + pan.panScore * 0.35 + transitionScore * 0.15 + motionScore * 0.15);
      } else {
        overall = Math.round(visualScore * 0.5 + transitionScore * 0.25 + motionScore * 0.25);
      }

      if (overall > bestScore) {
        bestScore = overall;
        bestS = s;
        bestLen = candLen;
        bestVisual = visualScore;
        bestTrans = transitionScore;
        bestMotion = motionScore;
        bestPanPhase = panScoreVal;
      }
    }
  }

  let cutsDetected = 0;
  const rSlice = refFrames.slice(bestS, bestS + bestLen);
  const rLumaResampled = resample(rSlice.map((f) => f.luma), len);
  for (let k = 1; k < len; k++) {
    const dw = Math.abs(wLuma[k]! - wLuma[k - 1]!);
    const dr = Math.abs(rLumaResampled[k]! - rLumaResampled[k - 1]!);
    if (dw > 35 && dr < 15) cutsDetected += 1;
  }

  // Steady-state gating : sélectionne la frame de référence posée dans la seconde moitié du clip (+3 frames de marge)
  const webSettled = webFrames[len - 1]!;
  const candLo = Math.min(refFrames.length - 1, bestS + Math.floor(bestLen * 0.5));
  const candHi = Math.min(refFrames.length - 1, bestS + bestLen + 5);
  let refSettledF = Math.min(refFrames.length - 1, bestS + bestLen - 1);
  let bestSettledCost = Infinity;
  for (let rf = candLo; rf <= candHi; rf++) {
    const d = multiFeatureDistance(webSettled, refFrames[rf]!, CELL_WEIGHTS);
    const steadyPen = isSteadyRefFrame(refFrames, rf, 2, 1.4) ? 0 : 8.0;
    if (d + steadyPen < bestSettledCost) {
      bestSettledCost = d + steadyPen;
      refSettledF = rf;
    }
  }

  return {
    refStartF: bestS,
    refEndF: bestS + bestLen - 1,
    refSettledF,
    visualScore: bestVisual,
    transitionScore: bestTrans,
    motionScore: bestMotion,
    overallScore: Math.max(0, bestScore - cutsDetected * 8),
    cutsDetected,
    isLongPan,
    panPhaseScore: bestPanPhase,
  };
}

/** Aligne un clip web sur la référence en mode glouton (repli `--align greedy`). */
function alignClipGreedy(
  webFrames: readonly FrameFeature[],
  refFrames: readonly FrameFeature[],
  searchFromF: number,
  searchToF: number,
) {
  const len = webFrames.length;
  const midWeb = webFrames[Math.floor(len / 2)]!;
  const startWeb = webFrames[0]!;
  const endWeb = webFrames[len - 1]!;

  let bestCenter = Math.min(refFrames.length - 1, Math.max(0, searchFromF));
  let bestCoarse = Infinity;
  const lo = Math.max(0, searchFromF);
  const hi = Math.min(refFrames.length - len, searchToF);

  for (let s = lo; s <= hi; s += 2) {
    const m = Math.min(refFrames.length - 1, s + Math.floor(len / 2));
    const e = Math.min(refFrames.length - 1, s + len - 1);
    const timePenalty = lo > 0 ? Math.min(12, ((s - lo) / (INDEX_FPS * 180)) * 4) : 0;
    const d =
      multiFeatureDistance(startWeb, refFrames[s]!, CELL_WEIGHTS) * 0.3 +
      multiFeatureDistance(midWeb, refFrames[m]!, CELL_WEIGHTS) * 0.4 +
      multiFeatureDistance(endWeb, refFrames[e]!, CELL_WEIGHTS) * 0.3 +
      timePenalty;
    if (d < bestCoarse) {
      bestCoarse = d;
      bestCenter = s;
    }
  }
  return refineClipAtAnchor(webFrames, refFrames, bestCenter, 15);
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

function buildHtmlReport(cli: Cli, clips: readonly DynamicClip[]): string {
  const groups = new Map<string, DynamicClip[]>();
  for (const c of clips) {
    const arr = groups.get(c.category) ?? [];
    arr.push(c);
    groups.set(c.category, arr);
  }
  const avgOverall = clips.length ? Math.round(clips.reduce((s, c) => s + c.overallScore, 0) / clips.length) : 0;
  const badCount = clips.filter((c) => (c.v2 ? c.v2.flagged : c.overallScore < 75)).length;
  const shiftedCount = clips.filter((c) => c.v2?.shift.shifted).length;

  const badge = (score: number, okThresh = 85, warnThresh = 70): string => {
    const cls = score >= okThresh ? "ok" : score >= warnThresh ? "warn" : "bad";
    return `<span class="badge ${cls}">${Math.round(score)}%</span>`;
  };

  const cards = clips
    .map((c) => {
      const v2Block = c.v2
        ? `<div class="v2-box ${c.v2.flagged ? "flagged" : "clean"}">
             <div><strong>Algo v2</strong> : Hybride ${badge(c.v2.hybridScorePct, 40, 18)} · GMS ${badge(c.v2.gmsMeanPct, 84, 78)} · EdgeCos ${badge(c.v2.edgeCosPct, 55, 38)} · Tiled-SSIM(W3) ${badge(c.v2.tileWorst3SsimPct, 45, 30)} · Masque ${c.v2.maskedPct.toFixed(0)}%</div>
             <div class="v2-diag">${escapeHtml(c.v2.diagnosticSummary)}</div>
             ${
               c.v2.spriteDiagnostics.length > 0
                 ? `<ul class="sprite-list">${c.v2.spriteDiagnostics
                     .map(
                       (sp) =>
                         `<li class="${sp.shifted ? "shifted" : "aligned"}">${escapeHtml(sp.summary)} <span class="meta">(pic ${sp.peakScore.toFixed(2)} vs ${sp.alignedScore.toFixed(2)})</span></li>`,
                     )
                     .join("")}</ul>`
                 : ""
             }
           </div>`
        : "";

      return `
    <article class="card" data-cat="${escapeHtml(c.category)}" data-score="${c.overallScore}">
      <header>
        <div>
          <strong>#${c.id} — ${escapeHtml(c.script)} p${c.page ?? "?"}:i${c.instruction ?? "?"}</strong>
          <span class="meta">catégorie: <code>${escapeHtml(c.category)}</code> · bg: <code>${escapeHtml(c.bg ?? "none")}</code>${c.transition ? ` · ${escapeHtml(c.transition)}` : ""}${c.isLongPan ? ` · panoramique (phase ${c.panPhaseScore ?? "?"}%)` : ""}</span>
        </div>
        <div class="scores">
          Global ${badge(c.overallScore)} · Visuel ${badge(c.visualScore)} · Transition ${badge(c.transitionScore)} · Mouvement ${badge(c.motionScore)}
          ${c.cutsDetected > 0 ? `<span class="badge bad">${c.cutsDetected} cut(s)</span>` : ""}
        </div>
      </header>
      <p class="times">Original: ${c.refStartSec.toFixed(1)}s → ${c.refEndSec.toFixed(1)}s | Web: ${c.webStartSec.toFixed(1)}s → ${c.webEndSec.toFixed(1)}s | Sprites: <code>${escapeHtml(c.sprites.join(", ") || "aucun")}</code></p>
      ${v2Block}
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
          : `<p class="meta">Clip vidéo non généré (hors top ${clips.filter((x) => x.clipFile).length} pires écarts).</p>`
      }
    </article>`;
    })
    .join("\n");

  return `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8" />
<title>Motion-Diff (${cli.metricsMode}) — ${escapeHtml(cli.scripts.join(", "))}</title>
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
  .v2-box { margin: 8px 0 12px; padding: 8px 12px; border-radius: 6px; font-size: 12.5px; background: #0e1a26; border-left: 3px solid #2e6b5e; }
  .v2-box.flagged { border-left-color: #e05263; background: #1d141c; }
  .v2-diag { margin-top: 4px; font-weight: 600; color: #f0f6f8; }
  .sprite-list { margin: 6px 0 0 18px; padding: 0; }
  .sprite-list li.shifted { color: #ff9aa2; font-weight: 600; }
  .sprite-list li.aligned { color: #8fd9bf; }
  .video-wrap { max-width: 1120px; }
  .labels { display: grid; grid-template-columns: repeat(3, 1fr); font-size: 12px; color: #9ec5d4; text-align: center; margin-bottom: 4px; }
  video { width: 100%; border-radius: 6px; background: #000; display: block; }
  .controls { display: flex; gap: 6px; margin-top: 8px; }
  .controls button { background: #1c3142; color: #e8f1f3; border: 1px solid #355870; border-radius: 5px; padding: 4px 10px; cursor: pointer; font-size: 12px; }
  .controls button:hover { background: #26445b; }
</style>
</head>
<body>
  <h1>Comparaison Motion-Diff (${escapeHtml(cli.metricsMode.toUpperCase())} · ${escapeHtml(cli.alignMode)} · ${cli.zeroText ? "Zero-Text" : "Texte visible"}) : ${escapeHtml(cli.scripts.join(" → "))}</h1>
  <p class="meta">Référence : <code>${escapeHtml(basename(cli.video))}</code> · Trié par sévérité</p>
  <div class="summary">
    <div><strong>${clips.length}</strong> clips analysés</div>
    <div>Score motion moyen : ${badge(avgOverall)}</div>
    <div>Anomalies signalées : <strong>${badCount}</strong>${cli.metricsMode === "v2" ? ` (dont <strong>${shiftedCount}</strong> décalage(s) géométrique(s))` : ""}</div>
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

  // 1. Indexation de la vidéo de référence (RGB + Sobel 16×9, mise en cache sur disque)
  const refIndex = await indexVideo(cli.video, cacheDir, cli.startHintSec, cli.endHintSec);

  // 2. Capture vidéo continue + journal KAG + BBox DOM sprites
  console.log(
    `[compare-motion] capture Playwright : ${cli.scripts.join(" → ")} (metrics=${cli.metricsMode}, align=${cli.alignMode}, zeroText=${cli.zeroText})...`,
  );
  const { videoPath: webVideo, events } = await captureWebSession(cli);
  if (!webVideo || !existsSync(webVideo)) throw new Error("Échec de l'enregistrement vidéo Playwright");
  const webIndex = await indexVideo(webVideo, cli.outDir);

  // 3. Découpage en clips + alignement global Viterbi DP (ou repli greedy)
  const segments = segmentWebClips(webIndex, events);
  console.log(`[compare-motion] ${segments.length} clip(s) détecté(s)`);

  const startMinRefF =
    cli.alignFromSec !== null ? Math.max(0, Math.round((cli.alignFromSec - cli.startHintSec) * INDEX_FPS)) : 0;

  let viterbiAnchors: number[] | null = null;
  if (cli.alignMode === "viterbi" && segments.length > 0) {
    const vInputs: ViterbiClipInput[] = segments.map((seg) => {
      const subFrames = webIndex.frames.slice(seg.startF, seg.endF + 1);
      const meanLuma = subFrames.reduce((acc, f) => acc + f.luma, 0) / Math.max(1, subFrames.length);
      const meanMotion = subFrames.reduce((acc, f) => acc + f.motion, 0) / Math.max(1, subFrames.length);
      return {
        frames: subFrames,
        isSolid: meanLuma < 12 || meanLuma > 243,
        preferSteady: !seg.ev.transition && meanMotion < 1.8,
      };
    });
    viterbiAnchors = viterbiAlignClips(vInputs, refIndex.frames, {
      fps: INDEX_FPS,
      cellWeights: CELL_WEIGHTS,
      startMinRefF,
      stride: 2,
    });
  }

  const clips: DynamicClip[] = [];
  let cursorRefF = startMinRefF;
  let anchored = cli.alignFromSec !== null;

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    const subFrames = webIndex.frames.slice(seg.startF, seg.endF + 1);
    const meanLuma = subFrames.reduce((acc, f) => acc + f.luma, 0) / Math.max(1, subFrames.length);
    const isSolidClip = meanLuma < 12 || meanLuma > 243;

    const match =
      viterbiAnchors !== null
        ? refineClipAtAnchor(subFrames, refIndex.frames, viterbiAnchors[i]!, 20)
        : alignClipGreedy(
            subFrames,
            refIndex.frames,
            anchored ? Math.max(0, cursorRefF - 25) : cursorRefF,
            anchored ? Math.min(refIndex.frames.length - 1, cursorRefF + 360 * INDEX_FPS) : refIndex.frames.length - 1,
          );

    if (viterbiAnchors === null && !isSolidClip && match.overallScore >= 60) {
      cursorRefF = Math.max(cursorRefF, match.refStartF);
      anchored = true;
    }

    // Analyse v2 sur la paire de frames posées (Pistes 1, 2, 3 & 5)
    let v2Result: FrameAnalysisV2 | null = null;
    if (cli.metricsMode === "v2" && !isSolidClip) {
      const webSettledSec = seg.settledF / webIndex.fps;
      const refSettledSec = cli.startHintSec + match.refSettledF / refIndex.fps;
      const webRgb = extractSingleFrameRgb(webVideo, webSettledSec, V2_ANALYSIS_WIDTH, V2_ANALYSIS_HEIGHT);
      const refRgb = extractSingleFrameRgb(cli.video, refSettledSec, V2_ANALYSIS_WIDTH, V2_ANALYSIS_HEIGHT);
      if (webRgb && refRgb) {
        v2Result = analyzeFramePairV2(webRgb, refRgb, V2_ANALYSIS_WIDTH, V2_ANALYSIS_HEIGHT, {
          zeroTextWeb: cli.zeroText,
          sprites: seg.ev.spriteRects.length > 0 ? seg.ev.spriteRects : undefined,
        });
      }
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
      isLongPan: match.isLongPan,
      panPhaseScore: match.panPhaseScore,
      v2: v2Result,
      clipFile: null,
    });
  }

  // Tri : en mode v2, les clips signalés en premier (du pire score hybride au meilleur), sinon score global
  clips.sort((a, b) => {
    if (cli.metricsMode === "v2") {
      const fa = a.v2?.flagged ? 1 : 0;
      const fb = b.v2?.flagged ? 1 : 0;
      if (fa !== fb) return fb - fa;
      const ha = a.v2?.hybridScorePct ?? a.overallScore;
      const hb = b.v2?.hybridScorePct ?? b.overallScore;
      if (ha !== hb) return ha - hb;
    }
    return a.overallScore - b.overallScore;
  });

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
  writeFileSync(
    jsonPath,
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        metricsMode: cli.metricsMode,
        alignMode: cli.alignMode,
        zeroText: cli.zeroText,
        scripts: cli.scripts,
        video: cli.video,
        clips,
      },
      null,
      2,
    ),
  );
  writeFileSync(htmlPath, buildHtmlReport(cli, clips));

  const avg = clips.length ? Math.round(clips.reduce((s, c) => s + c.overallScore, 0) / clips.length) : 0;
  const flaggedCount = clips.filter((c) => c.v2?.flagged).length;
  console.log(`\n=== RÉSUMÉ MOTION-DIFF (${cli.scripts.join(" → ")} | ${cli.metricsMode} | ${cli.alignMode}) ===`);
  console.log(
    `Clips analysés : ${clips.length} | Score motion moyen : ${avg}% | Signalés v2 : ${flaggedCount} | MP4 générés : ${clips.filter((c) => c.clipFile).length}`,
  );
  for (const c of clips.slice(0, 10)) {
    const v2Info = c.v2
      ? ` | v2=${c.v2.hybridScorePct.toFixed(1)}% (GMS=${c.v2.gmsMeanPct.toFixed(1)}% EdgeCos=${c.v2.edgeCosPct.toFixed(1)}%) [${c.v2.diagnosticSummary}]`
      : "";
    console.log(
      `  #${String(c.id).padStart(2)} ${c.script} p${c.page}:i${c.instruction} mot=${c.overallScore}% ref=${c.refStartSec.toFixed(1)}s bg=${c.bg}${v2Info}`,
    );
  }
  console.log(`Dashboard HTML : ${htmlPath}`);
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
