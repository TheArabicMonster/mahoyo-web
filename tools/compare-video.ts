/**
 * Outil de comparaison vidéo mathématique frame par frame (0 token LLM) — SSIM + PSNR via ffmpeg.
 *
 * Deux modes d'entrée :
 * 1. Mode 2 vidéos manuelles : `--ref-video <path> --web-video <path>` (+ timestamps optionnels)
 * 2. Mode Playwright automatique : `--script 1-2.ks --from-page 69 --ref-video <path> ...`
 *
 * Produit dans `reports/video-compare/<run-id>/` :
 * - `summary.json` : statistiques complètes + série frame par frame ;
 * - `comparison.mp4` : vidéo synchronisée 3 panneaux (Original | Diff ×3 | Web) en H.264 ;
 * - `report.html` : rapport interactif autonome (sans CDN) avec courbe SSIM synchronisée.
 */
import { spawn, spawnSync } from "node:child_process";
import { createReadStream, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import { cpus } from "node:os";
import { basename, extname, join, normalize, resolve } from "node:path";
import { chromium } from "playwright";
import {
  COMPARE_VIDEO_USAGE,
  V2_ANALYSIS_HEIGHT,
  V2_ANALYSIS_WIDTH,
  V2_ZERO_TEXT_CSS,
  analyzeFramePairV2,
  buildFrameMetrics,
  buildVideoCompareHtml,
  computeComparisonStats,
  detectDivergenceClusters,
  escapeFfmpegFilterPath,
  findBestOffset,
  formatCliSummary,
  formatSignedOffset,
  formatTimestamp,
  makeRunId,
  mergeChunkFrameMetrics,
  parseCompareVideoArgs,
  parsePsnrStats,
  parseSsimStats,
  planChunks,
  resolveEffectiveStarts,
  stageRectToNormalizedBbox,
  summarizeV2Samples,
  type CompareVideoCli,
  type CompareVideoEncoder,
  type CompareVideoPixelFormat,
  type DivergenceCluster,
  type FrameMetric,
  type OffsetSearchResult,
  type SpriteDomBbox,
  type V2SampleMetric,
  type VideoCompareReport,
  type VideoCompareV2Summary,
} from "./compare-video-lib.js";

const ROOT = resolve(import.meta.dirname, "..");
const DIST_DIR = join(ROOT, "dist");
const DEFAULT_OUT_ROOT = join(ROOT, "reports", "video-compare");

const OFFSET_WIDTH = 64;
const OFFSET_HEIGHT = 36;
const OFFSET_FPS = 10;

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
      if (safePath.startsWith("/assets/")) {
        res.setHeader("Cache-Control", "public, max-age=3600");
      }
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

/** Mesure la durée d'une vidéo via ffprobe (avec repli par paquets si l'en-tête WebM omet la durée). */
function probeVideoDuration(videoPath: string): number | null {
  const res = spawnSync(
    "ffprobe",
    ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", videoPath],
    { encoding: "utf8" },
  );
  if (res.status === 0) {
    const val = Number.parseFloat(res.stdout.trim());
    if (Number.isFinite(val) && val > 0) return val;
  }
  const pkt = spawnSync(
    "ffprobe",
    ["-v", "error", "-select_streams", "v:0", "-show_entries", "packet=pts_time", "-of", "csv=p=0", videoPath],
    { encoding: "utf8" },
  );
  if (pkt.status === 0) {
    const lines = pkt.stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i--) {
      const val = Number.parseFloat(lines[i]!);
      if (Number.isFinite(val) && val > 0) return val;
    }
  }
  return null;
}

/** Extrait un flux de miniatures RGB24 basse résolution via ffmpeg pipe pour le recalage d'offset. */
function extractLowResRgbFrames(
  videoPath: string,
  startSec: number,
  durationSec: number,
  width: number,
  height: number,
  fps: number,
): Promise<Uint8Array[]> {
  const frameBytes = width * height * 3;
  const args = ["-v", "error"];
  if (startSec > 0) args.push("-ss", startSec.toFixed(4));
  if (durationSec > 0) args.push("-t", durationSec.toFixed(4));
  args.push(
    "-i",
    videoPath,
    "-vf",
    `fps=${fps},scale=${width}:${height}:flags=fast_bilinear,setsar=1`,
    "-f",
    "rawvideo",
    "-pix_fmt",
    "rgb24",
    "pipe:1",
  );

  return new Promise((resolveFrames, rejectFrames) => {
    const proc = spawn("ffmpeg", args, { stdio: ["ignore", "pipe", "pipe"] });
    const frames: Uint8Array[] = [];
    let leftover: Buffer = Buffer.alloc(0);
    let stderr = "";

    proc.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    proc.stdout.on("data", (chunk: Buffer) => {
      const buf = leftover.length > 0 ? Buffer.concat([leftover, chunk]) : chunk;
      let offset = 0;
      while (offset + frameBytes <= buf.length) {
        frames.push(new Uint8Array(buf.subarray(offset, offset + frameBytes)));
        offset += frameBytes;
      }
      leftover = offset < buf.length ? Buffer.from(buf.subarray(offset)) : Buffer.alloc(0);
    });
    proc.on("error", rejectFrames);
    proc.on("close", (code) => {
      if (code !== 0 && frames.length === 0) {
        rejectFrames(new Error(`ffmpeg extraction miniatures échouée (code ${code}) : ${stderr.trim()}`));
      } else {
        resolveFrames(frames);
      }
    });
  });
}

function buildEntryUrl(baseUrl: string): string {
  const parsed = new URL(baseUrl);
  parsed.searchParams.set("review", "1");
  parsed.hash = "#/title";
  return parsed.toString();
}

type SpriteTimelineEntry = {
  /** Secondes écoulées depuis le début du segment enregistré (`segmentStartWallMs`). */
  relSec: number;
  page: number | null;
  inTransition: boolean;
  sprites: SpriteDomBbox[];
};

type PlaywrightCaptureResult = {
  videoPath: string;
  estimatedWebStartSec: number;
  actualSegmentDurSec: number;
  recordedDurSec: number | null;
  reachedPage: number | null;
  spriteTimeline: SpriteTimelineEntry[];
};

/** Enregistre le jeu dans Playwright (1024×576 temps réel) à partir de `--from-page`. */
async function capturePlaywrightVideo(
  cli: CompareVideoCli,
  outDir: string,
): Promise<PlaywrightCaptureResult> {
  const scriptName = cli.script!;
  let server: Server | null = null;
  let baseUrl = cli.url;

  if (!baseUrl) {
    if (!existsSync(join(DIST_DIR, "index.html"))) {
      throw new Error("dist/index.html introuvable — lancez `npm run build` ou passez `--url http://localhost:5173`");
    }
    const assetsRoot = resolve(ROOT, cli.assets);
    const started = await startStaticServer(DIST_DIR, assetsRoot);
    server = started.server;
    baseUrl = started.baseUrl;
  }

  const rawVideoDir = join(outDir, "raw-web");
  mkdirSync(rawVideoDir, { recursive: true });

  const targetDurationSec =
    cli.durationSec ??
    (cli.refEndSec !== null ? cli.refEndSec - cli.refStartSec : cli.toPage !== null ? 180 : 20);

  console.log(
    `[compare-video] Capture Playwright : ${scriptName} (page ${cli.fromPage}${cli.toPage !== null ? `→${cli.toPage}` : ""}, durée cible ${targetDurationSec.toFixed(1)}s, lang=${cli.lang})`,
  );

  const browser = await chromium.launch({ headless: true });
  let recordedPath = "";
  let pageCreateWallMs = Date.now();
  let segmentStartWallMs = Date.now();
  let segmentEndWallMs = Date.now();
  let reachedPage: number | null = null;
  const spriteTimeline: SpriteTimelineEntry[] = [];

  try {
    const context = await browser.newContext({
      viewport: { width: 1024, height: 576 },
      serviceWorkers: "block",
      recordVideo: { dir: rawVideoDir, size: { width: 1024, height: 576 } },
    });
    const page = await context.newPage();
    pageCreateWallMs = Date.now();

    await page.addInitScript(
      ({ lang, instantText }: { lang: string; instantText: boolean }) => {
        try {
          sessionStorage.setItem("mahoyo-review-help-seen", "1");
          localStorage.setItem(
            "mahoyo.settings",
            JSON.stringify({
              language: lang,
              skipUnread: true,
              display: {
                textSpeedUnread: instantText ? 0 : 30,
                textSpeedRead: 0,
                instantUnreadPage: instantText,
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
      },
      { lang: cli.lang, instantText: cli.instantText },
    );

    await page.route("**/story-chain.json", (route) =>
      route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          version: 1,
          first: scriptName,
          next: {},
          chapters: [{ id: "cmp-video", label: "Compare", file: scriptName, arc: "Compare" }],
        }),
      }),
    );

    await page.goto(buildEntryUrl(baseUrl), { waitUntil: "domcontentloaded", timeout: 25_000 });
    await page.locator(".mh-ui-new-game").waitFor({ state: "visible", timeout: 25_000 });
    await page.locator(".mh-ui-new-game").click();

    const hideCss = [
      "#mh-review-hud, #mh-review-help, #mh-review-toast { display: none !important; }",
      cli.zeroText ? V2_ZERO_TEXT_CSS : "",
    ]
      .filter(Boolean)
      .join("\n");
    await page.addStyleTag({ content: hideCss });

    const readSample = async (collectSprites = false) =>
      page.evaluate((wantSprites: boolean) => {
        const rev = (window as unknown as {
          __mhReview?: {
            snapshot(): {
              state: string;
              mode: string;
              script: { scriptName: string | null; page: number | null; instruction: number | null };
              scene?: {
                sprites: { id: string; storage: string; x: number; y: number; z: number; opacity: number; visible?: boolean }[];
              };
              transition: { method: string; timeMs: number } | null;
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
        let stageRect: { left: number; top: number; width: number; height: number } | null = null;
        if (wantSprites && snap?.scene?.sprites) {
          const stageEl = document.getElementById("stage");
          const sr = stageEl?.getBoundingClientRect() ?? null;
          if (sr) {
            stageRect = { left: sr.left, top: sr.top, width: sr.width, height: sr.height };
            const metaById = new Map(snap.scene.sprites.map((s) => [s.id, s]));
            for (const el of document.querySelectorAll<HTMLElement>("#stage-sprites [data-sprite-id]")) {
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
        }
        return { snap, activeAnims, choices, stageRect, rawSpriteRects };
      }, collectSprites);

    // Attendre que la partie démarre (sortir de l'écran titre)
    const bootDeadline = Date.now() + 20_000;
    while (Date.now() < bootDeadline) {
      const { snap } = await readSample();
      if (snap && snap.state !== "title" && snap.state !== "loading") break;
      await page.waitForTimeout(40);
    }

    // Phase 1 : avance rapide jusqu'à `--from-page`
    let ctrlHeld = false;
    if (cli.fromPage > 0) {
      console.log(`[compare-video] Avance rapide jusqu'à la page ${cli.fromPage}…`);
      const ffDeadline = Date.now() + 120_000;
      while (Date.now() < ffDeadline) {
        const { snap, choices } = await readSample();
        if (!snap) {
          await page.waitForTimeout(40);
          continue;
        }
        const curPage = snap.script.page;
        if (curPage !== null && curPage >= cli.fromPage) {
          reachedPage = curPage;
          break;
        }
        if (snap.state === "title") {
          throw new Error(`Le script ${scriptName} s'est terminé avant d'atteindre --from-page ${cli.fromPage}`);
        }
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
          if (snap.mode === "skip") {
            await page.waitForTimeout(30);
          } else if (snap.state === "waiting-click") {
            await page.keyboard.press("Enter").catch(() => undefined);
            await page.waitForTimeout(70);
          } else {
            await page.waitForTimeout(40);
          }
        }
      }
      if (ctrlHeld) {
        await page.keyboard.up("Control").catch(() => undefined);
        ctrlHeld = false;
      }
      if (reachedPage === null) {
        throw new Error(`Impossible d'atteindre la page ${cli.fromPage} dans ${scriptName} (timeout 120s)`);
      }
      console.log(`[compare-video] Page ${reachedPage} atteinte — enregistrement temps réel…`);
    }

    // Phase 2 : enregistrement à vitesse réelle
    segmentStartWallMs = Date.now();
    const tailPadSec = cli.toPage !== null && cli.durationSec === null ? 0 : 0.6;
    const recordDeadline = segmentStartWallMs + (targetDurationSec + tailPadSec) * 1000;
    let lastStaticAt = 0;

    let lastSpriteSampleAt = 0;
    while (Date.now() < recordDeadline) {
      const nowMs = Date.now();
      const wantSprites = cli.metricsMode === "v2" && nowMs - lastSpriteSampleAt >= 200;
      const { snap, activeAnims, choices, stageRect, rawSpriteRects } = await readSample(wantSprites);
      if (snap) {
        if (wantSprites) {
          lastSpriteSampleAt = nowMs;
          const sprites: SpriteDomBbox[] = [];
          if (stageRect) {
            for (const sr of rawSpriteRects) {
              const bbox = stageRectToNormalizedBbox(sr, stageRect);
              if (!bbox) continue;
              if (sr.storage === "black" || (bbox.x1 - bbox.x0 >= 0.96 && bbox.y1 - bbox.y0 >= 0.96)) continue;
              sprites.push({
                id: sr.id,
                storage: sr.storage,
                bbox,
                stageX: sr.stageX,
                stageY: sr.stageY,
                z: sr.z,
              });
            }
          }
          spriteTimeline.push({
            relSec: (nowMs - segmentStartWallMs) / 1000,
            page: snap.script.page,
            inTransition: snap.transition !== null || activeAnims > 0,
            sprites,
          });
        }
        if (snap.state === "title") break;
        const curPage = snap.script.page;
        if (cli.toPage !== null && curPage !== null && curPage > cli.toPage) {
          break;
        }
        if (snap.state === "waiting-choice" && choices > 0) {
          await page.locator(".mh-ui-choices button").first().click().catch(() => undefined);
          lastStaticAt = 0;
        } else if (snap.state === "waiting-click") {
          if (activeAnims > 0 || snap.transition !== null) {
            lastStaticAt = 0;
          } else {
            if (lastStaticAt === 0) lastStaticAt = Date.now();
            if (Date.now() - lastStaticAt >= cli.clickDelayMs) {
              await page.keyboard.press("Enter").catch(() => undefined);
              lastStaticAt = 0;
            }
          }
        } else {
          lastStaticAt = 0;
        }
      }
      await page.waitForTimeout(50);
    }

    segmentEndWallMs = Date.now();
    const video = page.video();
    await context.close();
    if (video) recordedPath = await video.path();
  } finally {
    await browser.close();
    server?.close();
  }

  if (!recordedPath || !existsSync(recordedPath)) {
    throw new Error("Playwright n'a produit aucun fichier vidéo");
  }

  const actualSegmentDurSec = Math.max(0.1, (segmentEndWallMs - segmentStartWallMs) / 1000);
  const recordedDurSec = probeVideoDuration(recordedPath);
  const fallbackStartSec = Math.max(0, (segmentStartWallMs - pageCreateWallMs) / 1000);
  const estimatedWebStartSec =
    recordedDurSec !== null && recordedDurSec >= actualSegmentDurSec
      ? Math.max(0, recordedDurSec - actualSegmentDurSec)
      : fallbackStartSec;

  console.log(
    `[compare-video] Capture terminée : ${basename(recordedPath)} (durée totale=${recordedDurSec?.toFixed(2) ?? "?"}s, segment≈${actualSegmentDurSec.toFixed(2)}s, début estimé=${estimatedWebStartSec.toFixed(2)}s)`,
  );

  return {
    videoPath: recordedPath,
    estimatedWebStartSec,
    actualSegmentDurSec,
    recordedDurSec,
    reachedPage,
    spriteTimeline,
  };
}

type ResolvedEncoder = "h264_videotoolbox" | "libx264";

let cachedVideoToolboxAvailable: boolean | null = null;

function isVideoToolboxAvailable(): boolean {
  if (cachedVideoToolboxAvailable !== null) return cachedVideoToolboxAvailable;
  if (process.platform !== "darwin") {
    cachedVideoToolboxAvailable = false;
    return false;
  }
  const res = spawnSync("ffmpeg", ["-hide_banner", "-encoders"], { encoding: "utf8" });
  cachedVideoToolboxAvailable = res.status === 0 && res.stdout.includes("h264_videotoolbox");
  return cachedVideoToolboxAvailable;
}

function resolveVideoEncoder(requested: CompareVideoEncoder): ResolvedEncoder {
  if (requested === "libx264") return "libx264";
  if (requested === "videotoolbox") return "h264_videotoolbox";
  return isVideoToolboxAvailable() ? "h264_videotoolbox" : "libx264";
}

function encoderArgs(encoder: ResolvedEncoder): string[] {
  if (encoder === "h264_videotoolbox") {
    return ["-c:v", "h264_videotoolbox", "-q:v", "65", "-pix_fmt", "yuv420p", "-movflags", "+faststart"];
  }
  return ["-c:v", "libx264", "-preset", "veryfast", "-crf", "22", "-pix_fmt", "yuv420p", "-movflags", "+faststart"];
}

function runFfmpegAsync(args: readonly string[]): Promise<{ code: number; stderr: string }> {
  return new Promise((resolveProc, rejectProc) => {
    const proc = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    proc.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    proc.on("error", rejectProc);
    proc.on("close", (code) => resolveProc({ code: code ?? 1, stderr }));
  });
}

async function runPool<T, R>(items: readonly T[], concurrency: number, task: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIdx = 0;
  const workerCount = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIdx < items.length) {
        const idx = nextIdx++;
        results[idx] = await task(items[idx]!);
      }
    }),
  );
  return results;
}

/**
 * Exécute une passe ffmpeg sur un tronçon :
 * - si `comparisonMp4Path` est null (`--metrics-only`) : calcul pur SSIM + PSNR sans encodage MP4 ;
 * - sinon : SSIM + PSNR + vidéo 3 panneaux côte à côte (Original | Diff ×3 | Web) en H.264.
 * Retombe automatiquement sur `libx264` si `h264_videotoolbox` échoue.
 */
async function runFfmpegChunk(opts: {
  refVideo: string;
  webVideo: string;
  refStartSec: number;
  webStartSec: number;
  durationSec: number;
  fps: number;
  pixelFormat: CompareVideoPixelFormat;
  encoder: ResolvedEncoder;
  edgeSsim: boolean;
  decoderThreads: number | null;
  ssimLogPath: string;
  psnrLogPath: string;
  comparisonMp4Path: string | null;
}): Promise<ResolvedEncoder | null> {
  const {
    refVideo,
    webVideo,
    refStartSec,
    webStartSec,
    durationSec,
    fps,
    pixelFormat,
    encoder,
    edgeSsim,
    decoderThreads,
    ssimLogPath,
    psnrLogPath,
    comparisonMp4Path,
  } = opts;

  const scaleFlags = pixelFormat === "yuv" ? "bilinear" : "bicubic";
  const fmtFilter = pixelFormat === "rgb" ? ",format=rgb24" : "";
  const ssimPrep = edgeSsim ? "sobel," : "";

  const baseInputArgs: string[] = ["-y", "-v", "error"];
  if (decoderThreads !== null) baseInputArgs.push("-threads", String(decoderThreads));
  if (refStartSec > 0) baseInputArgs.push("-ss", refStartSec.toFixed(4));
  if (durationSec > 0) baseInputArgs.push("-t", durationSec.toFixed(4));
  baseInputArgs.push("-i", refVideo);

  if (decoderThreads !== null) baseInputArgs.push("-threads", String(decoderThreads));
  if (webStartSec > 0) baseInputArgs.push("-ss", webStartSec.toFixed(4));
  if (durationSec > 0) baseInputArgs.push("-t", durationSec.toFixed(4));
  baseInputArgs.push("-i", webVideo);

  if (!comparisonMp4Path) {
    const filterComplex = [
      `[0:v]fps=${fps},scale=1024:576:flags=${scaleFlags},setsar=1${fmtFilter},setpts=PTS-STARTPTS,split=2[r_s0][r_p]`,
      `[1:v]fps=${fps},scale=1024:576:flags=${scaleFlags},setsar=1${fmtFilter},setpts=PTS-STARTPTS,split=2[w_s0][w_p]`,
      `[r_s0]${ssimPrep}null[r_s]`,
      `[w_s0]${ssimPrep}null[w_s]`,
      `[r_s][w_s]ssim=shortest=1:stats_file='${escapeFfmpegFilterPath(ssimLogPath)}'[sout]`,
      `[r_p][w_p]psnr=shortest=1:stats_file='${escapeFfmpegFilterPath(psnrLogPath)}'[pout];[pout]nullsink`,
    ].join(";");
    const res = await runFfmpegAsync([...baseInputArgs, "-filter_complex", filterComplex, "-map", "[sout]", "-f", "null", "-"]);
    if (res.code !== 0) {
      throw new Error(`ffmpeg métriques échouée (code ${res.code}) : ${res.stderr.trim()}`);
    }
    if (!existsSync(ssimLogPath) || !existsSync(psnrLogPath)) {
      throw new Error("ffmpeg n'a pas généré les fichiers de métriques attendus (ssim.log, psnr.log)");
    }
    return null;
  }

  const filterComplex = [
    `[0:v]fps=${fps},scale=1024:576:flags=${scaleFlags},setsar=1${fmtFilter},setpts=PTS-STARTPTS,split=4[r_s0][r_p][r_d][r_o]`,
    `[1:v]fps=${fps},scale=1024:576:flags=${scaleFlags},setsar=1${fmtFilter},setpts=PTS-STARTPTS,split=4[w_s0][w_p][w_d][w_o]`,
    `[r_s0]${ssimPrep}null[r_s]`,
    `[w_s0]${ssimPrep}null[w_s]`,
    `[r_s][w_s]ssim=shortest=1:stats_file='${escapeFfmpegFilterPath(ssimLogPath)}'[sout];[sout]nullsink`,
    `[r_p][w_p]psnr=shortest=1:stats_file='${escapeFfmpegFilterPath(psnrLogPath)}'[pout];[pout]nullsink`,
    `[r_d][w_d]blend=all_mode=difference:shortest=1,format=rgb24,lutrgb=r='clip(val*3,0,255)':g='clip(val*3,0,255)':b='clip(val*3,0,255)'[diff]`,
    `[r_o]scale=640:360:flags=bilinear,format=rgb24[rp]`,
    `[diff]scale=640:360:flags=bilinear[dp]`,
    `[w_o]scale=640:360:flags=bilinear,format=rgb24[wp]`,
    `[rp][dp][wp]hstack=inputs=3:shortest=1,format=yuv420p[out]`,
  ].join(";");

  const tryEncode = async (enc: ResolvedEncoder): Promise<{ code: number; stderr: string }> =>
    runFfmpegAsync([
      ...baseInputArgs,
      "-filter_complex",
      filterComplex,
      "-map",
      "[out]",
      "-an",
      "-r",
      String(fps),
      ...encoderArgs(enc),
      comparisonMp4Path,
    ]);

  let usedEncoder: ResolvedEncoder = encoder;
  let res = await tryEncode(usedEncoder);
  if (res.code !== 0 && usedEncoder === "h264_videotoolbox") {
    usedEncoder = "libx264";
    res = await tryEncode(usedEncoder);
  }
  if (res.code !== 0) {
    throw new Error(`ffmpeg comparaison échouée (code ${res.code}) : ${res.stderr.trim()}`);
  }
  if (!existsSync(ssimLogPath) || !existsSync(psnrLogPath) || !existsSync(comparisonMp4Path)) {
    throw new Error("ffmpeg n'a pas généré tous les fichiers attendus (ssim.log, psnr.log, comparison.mp4)");
  }
  return usedEncoder;
}

/** Concatène sans ré-encodage (`-c copy`) les tronçons MP4 générés en parallèle. */
async function concatMp4Chunks(chunkPaths: readonly string[], outputPath: string, listPath: string): Promise<void> {
  const manifest = chunkPaths.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join("\n") + "\n";
  writeFileSync(listPath, manifest, "utf8");
  const res = await runFfmpegAsync([
    "-y",
    "-v",
    "error",
    "-f",
    "concat",
    "-safe",
    "0",
    "-i",
    listPath,
    "-c",
    "copy",
    "-movflags",
    "+faststart",
    outputPath,
  ]);
  rmSync(listPath, { force: true });
  if (res.code !== 0) {
    throw new Error(`ffmpeg concat échouée (code ${res.code}) : ${res.stderr.trim()}`);
  }
}

/** Génère un mini-clip 3 panneaux pour une plage de divergence en mode `--metrics-only`. */
async function renderClusterMiniClip(opts: {
  refVideo: string;
  webVideo: string;
  refStartSec: number;
  webStartSec: number;
  durationSec: number;
  fps: number;
  encoder: ResolvedEncoder;
  outputPath: string;
}): Promise<ResolvedEncoder> {
  const { refVideo, webVideo, refStartSec, webStartSec, durationSec, fps, encoder, outputPath } = opts;
  const filterComplex = [
    `[0:v]fps=${fps},scale=640:360:flags=bilinear,setsar=1,format=rgb24,setpts=PTS-STARTPTS,split=2[r_d][rp]`,
    `[1:v]fps=${fps},scale=640:360:flags=bilinear,setsar=1,format=rgb24,setpts=PTS-STARTPTS,split=2[w_d][wp]`,
    `[r_d][w_d]blend=all_mode=difference:shortest=1,lutrgb=r='clip(val*3,0,255)':g='clip(val*3,0,255)':b='clip(val*3,0,255)'[dp]`,
    `[rp][dp][wp]hstack=inputs=3:shortest=1,format=yuv420p[out]`,
  ].join(";");
  const baseArgs: string[] = [
    "-y",
    "-v",
    "error",
    "-ss",
    Math.max(0, refStartSec).toFixed(4),
    "-t",
    durationSec.toFixed(4),
    "-i",
    refVideo,
    "-ss",
    Math.max(0, webStartSec).toFixed(4),
    "-t",
    durationSec.toFixed(4),
    "-i",
    webVideo,
    "-filter_complex",
    filterComplex,
    "-map",
    "[out]",
    "-an",
    "-r",
    String(fps),
  ];
  let used: ResolvedEncoder = encoder;
  let res = await runFfmpegAsync([...baseArgs, ...encoderArgs(used), outputPath]);
  if (res.code !== 0 && used === "h264_videotoolbox") {
    used = "libx264";
    res = await runFfmpegAsync([...baseArgs, ...encoderArgs(used), outputPath]);
  }
  if (res.code !== 0) {
    throw new Error(`ffmpeg mini-clip échoué (code ${res.code}) : ${res.stderr.trim()}`);
  }
  return used;
}

async function main(): Promise<void> {
  const startedAtMs = Date.now();
  const cli = parseCompareVideoArgs(process.argv.slice(2));
  if (cli.help) {
    console.log(COMPARE_VIDEO_USAGE);
    return;
  }

  const refVideo = resolve(cli.refVideo);
  if (!existsSync(refVideo)) {
    throw new Error(`Vidéo de référence introuvable : ${refVideo}`);
  }

  const label =
    cli.mode === "playwright"
      ? `${(cli.script ?? "script").replace(/\.ks$/i, "")}-p${cli.fromPage}`
      : basename(cli.webVideo ?? "manual", extname(cli.webVideo ?? ""));
  const runId = makeRunId(label);
  const outDir = cli.outDir ? resolve(cli.outDir) : join(DEFAULT_OUT_ROOT, runId);
  mkdirSync(outDir, { recursive: true });

  let webVideoPath: string;
  let initialWebStartSec: number;
  let webTotalDurSec: number | null;
  let captureInfo: PlaywrightCaptureResult | null = null;

  if (cli.mode === "playwright") {
    captureInfo = await capturePlaywrightVideo(cli, outDir);
    webVideoPath = captureInfo.videoPath;
    initialWebStartSec = captureInfo.estimatedWebStartSec;
    webTotalDurSec = captureInfo.recordedDurSec;
  } else {
    webVideoPath = resolve(cli.webVideo!);
    if (!existsSync(webVideoPath)) {
      throw new Error(`Vidéo web introuvable : ${webVideoPath}`);
    }
    initialWebStartSec = cli.webStartSec;
    webTotalDurSec = probeVideoDuration(webVideoPath);
  }

  const refTotalDurSec = probeVideoDuration(refVideo);

  // Déterminer la durée de comparaison cible avant recalage
  const durationCandidates: number[] = [];
  if (cli.durationSec !== null) durationCandidates.push(cli.durationSec);
  if (cli.refEndSec !== null) durationCandidates.push(cli.refEndSec - cli.refStartSec);
  if (cli.mode === "manual" && cli.webEndSec !== null) durationCandidates.push(cli.webEndSec - cli.webStartSec);
  if (captureInfo) durationCandidates.push(captureInfo.actualSegmentDurSec);
  if (refTotalDurSec !== null && refTotalDurSec > cli.refStartSec) {
    durationCandidates.push(refTotalDurSec - cli.refStartSec);
  }
  if (webTotalDurSec !== null && webTotalDurSec > initialWebStartSec) {
    durationCandidates.push(webTotalDurSec - initialWebStartSec);
  }
  const initialCompareDur = durationCandidates.length > 0 ? Math.min(...durationCandidates) : 20;
  if (initialCompareDur <= 0.05) {
    throw new Error(`Durée de comparaison invalide ou nulle (${initialCompareDur.toFixed(3)}s)`);
  }

  // Recalage fin optionnel par corrélation RGB sur miniatures 64×36 à 10 fps
  let totalOffsetSec = cli.offsetSec;
  let searchResult: OffsetSearchResult | null = null;
  if (cli.autoOffset) {
    const pad = cli.offsetWindowSec;
    const baseRefStart = Math.max(0, cli.refStartSec + cli.offsetSec);
    const sampleDur = Math.min(initialCompareDur, 20);
    const refExtractStart = Math.max(0, baseRefStart - pad);
    const refBaseOffsetSec = refExtractStart - baseRefStart;
    const refExtractDur = baseRefStart - refExtractStart + sampleDur + pad;

    console.log(
      `[compare-video] Recalage auto-offset (${OFFSET_WIDTH}×${OFFSET_HEIGHT} @ ${OFFSET_FPS} fps, fenêtre ±${pad}s sur ${sampleDur.toFixed(1)}s)…`,
    );
    const [refThumbs, webThumbs] = await Promise.all([
      extractLowResRgbFrames(refVideo, refExtractStart, refExtractDur, OFFSET_WIDTH, OFFSET_HEIGHT, OFFSET_FPS),
      extractLowResRgbFrames(webVideoPath, initialWebStartSec, sampleDur, OFFSET_WIDTH, OFFSET_HEIGHT, OFFSET_FPS),
    ]);
    searchResult = findBestOffset(refThumbs, webThumbs, {
      sampleFps: OFFSET_FPS,
      refBaseOffsetSec,
      minOffsetSec: -pad,
      maxOffsetSec: pad,
    });
    totalOffsetSec = cli.offsetSec + searchResult.offsetSec;
    console.log(
      `[compare-video] Offset optimal : ${formatSignedOffset(totalOffsetSec)} (score ${(searchResult.bestScore * 100).toFixed(2)}% vs ${(searchResult.zeroScore * 100).toFixed(2)}% à 0s)`,
    );
  }

  const effective = resolveEffectiveStarts(cli.refStartSec, initialWebStartSec, totalOffsetSec);

  // Recalculer la durée disponible après application de l'offset
  const finalDurCandidates: number[] = [initialCompareDur];
  if (refTotalDurSec !== null && refTotalDurSec > effective.refStartSec) {
    finalDurCandidates.push(refTotalDurSec - effective.refStartSec);
  }
  if (webTotalDurSec !== null && webTotalDurSec > effective.webStartSec) {
    finalDurCandidates.push(webTotalDurSec - effective.webStartSec);
  }
  const compareDurationSec = Math.min(...finalDurCandidates);
  if (compareDurationSec <= 0.05) {
    throw new Error(`Durée effective trop courte après décalage (${compareDurationSec.toFixed(3)}s)`);
  }

  const comparisonMp4Path = cli.metricsOnly ? null : join(outDir, "comparison.mp4");
  const summaryJsonPath = join(outDir, "summary.json");
  const reportHtmlPath = join(outDir, "report.html");

  // Par défaut 1 worker : les décodeurs modernes (ex. dav1d AV1 4K60) saturent déjà tous les cœurs
  // CPU et un découpage multi-processus paie un re-seek GOP par tronçon. `--workers N` reste disponible
  // avec plafonnement automatique des threads par worker.
  const workerCount = cli.workers ?? 1;
  const chunks = planChunks(compareDurationSec, workerCount, { fps: cli.fps, minChunkSec: 10 });
  const activeWorkers = Math.min(workerCount, chunks.length);
  const decoderThreads = activeWorkers > 1 ? Math.max(1, Math.floor(cpus().length / activeWorkers)) : null;
  const preferredEncoder = resolveVideoEncoder(cli.encoder);

  console.log(
    `[compare-video] Analyse ffmpeg ${cli.metricsOnly ? "métriques seules" : "SSIM + PSNR + vidéo 3 panneaux"} (${cli.fps} fps, ${compareDurationSec.toFixed(2)}s, ${chunks.length} tronçon(s) × ${activeWorkers} worker(s), ${cli.pixelFormat.toUpperCase()}${cli.metricsOnly ? "" : `, ${preferredEncoder}`}, réf ${formatTimestamp(effective.refStartSec)}, web ${formatTimestamp(effective.webStartSec)})…`,
  );

  let usedEncoder: ResolvedEncoder | null = null;
  const chunkTempMp4s: string[] = [];

  const chunkResults = await runPool(chunks, workerCount, async (chunk) => {
    const ssimPath = join(outDir, `.ssim-chunk-${chunk.index}.log`);
    const psnrPath = join(outDir, `.psnr-chunk-${chunk.index}.log`);
    const chunkMp4 =
      comparisonMp4Path === null
        ? null
        : chunks.length === 1
          ? comparisonMp4Path
          : join(outDir, `.cmp-chunk-${String(chunk.index).padStart(3, "0")}.mp4`);

    const enc = await runFfmpegChunk({
      refVideo,
      webVideo: webVideoPath,
      refStartSec: effective.refStartSec + chunk.startOffsetSec,
      webStartSec: effective.webStartSec + chunk.startOffsetSec,
      durationSec: chunk.durationSec,
      fps: cli.fps,
      pixelFormat: cli.pixelFormat,
      encoder: preferredEncoder,
      edgeSsim: cli.edgeSsim,
      decoderThreads,
      ssimLogPath: ssimPath,
      psnrLogPath: psnrPath,
      comparisonMp4Path: chunkMp4,
    });
    if (enc) usedEncoder = enc;

    const ssimEntries = parseSsimStats(readFileSync(ssimPath, "utf8"));
    const psnrEntries = parsePsnrStats(readFileSync(psnrPath, "utf8"));
    rmSync(ssimPath, { force: true });
    rmSync(psnrPath, { force: true });

    const chunkFrames = buildFrameMetrics(ssimEntries, psnrEntries, {
      fps: cli.fps,
      refStartSec: effective.refStartSec + chunk.startOffsetSec,
      webStartSec: effective.webStartSec + chunk.startOffsetSec,
    });
    return { index: chunk.index, frames: chunkFrames, mp4: chunkMp4 };
  });

  chunkResults.sort((a, b) => a.index - b.index);
  const frames: FrameMetric[] =
    chunkResults.length === 1
      ? chunkResults[0]!.frames
      : mergeChunkFrameMetrics(
          chunkResults.map((r) => r.frames),
          { fps: cli.fps, refStartSec: effective.refStartSec, webStartSec: effective.webStartSec },
        );

  if (frames.length === 0) {
    throw new Error("Aucune frame SSIM extraite par ffmpeg");
  }

  if (comparisonMp4Path && chunks.length > 1) {
    for (const r of chunkResults) {
      if (r.mp4) chunkTempMp4s.push(r.mp4);
    }
    await concatMp4Chunks(chunkTempMp4s, comparisonMp4Path, join(outDir, ".concat-list.txt"));
    for (const tmp of chunkTempMp4s) rmSync(tmp, { force: true });
  }

  const stats = computeComparisonStats(frames, cli.thresholdPct, cli.fps);
  const clusters: DivergenceCluster[] = detectDivergenceClusters(frames, cli.thresholdPct, cli.fps);

  // Passe v2 (IRLS + masque texte crêtes 1D + GMS/EdgeCos + Tiled SSIM + shifts Δx,Δy & ROI sprites DOM)
  let v2Summary: VideoCompareV2Summary | undefined;
  if (cli.metricsMode === "v2") {
    console.log(
      `[compare-video] Analyse visuelle v2 (${V2_ANALYSIS_WIDTH}×${V2_ANALYSIS_HEIGHT} @ ${cli.v2Fps} fps, ${cli.mode === "playwright" && cli.zeroText ? "Zero-Text Web" : "Masque texte dual"})…`,
    );
    const [refV2Frames, webV2Frames] = await Promise.all([
      extractLowResRgbFrames(refVideo, effective.refStartSec, compareDurationSec, V2_ANALYSIS_WIDTH, V2_ANALYSIS_HEIGHT, cli.v2Fps),
      extractLowResRgbFrames(webVideoPath, effective.webStartSec, compareDurationSec, V2_ANALYSIS_WIDTH, V2_ANALYSIS_HEIGHT, cli.v2Fps),
    ]);
    const sampleCount = Math.min(refV2Frames.length, webV2Frames.length);
    const timeline = captureInfo?.spriteTimeline ?? [];
    const lookupTimeline = (relSec: number): SpriteTimelineEntry | null => {
      if (timeline.length === 0) return null;
      let best = timeline[0]!;
      let bestDist = Math.abs(best.relSec - relSec);
      for (const entry of timeline) {
        const d = Math.abs(entry.relSec - relSec);
        if (d < bestDist) {
          bestDist = d;
          best = entry;
        }
      }
      return bestDist <= 1.0 ? best : null;
    };

    const candidateIndices: number[] = [];
    for (let idx = 0; idx < sampleCount; idx++) {
      const timeSec = Number((idx / cli.v2Fps).toFixed(4));
      const tl = lookupTimeline(timeSec);
      if (!tl?.inTransition) candidateIndices.push(idx);
    }
    // Repli : si toutes les frames semblent en animation/transition, on évalue tout pour ne jamais produire 0 échantillon.
    const selectedIndices =
      candidateIndices.length > 0 ? candidateIndices : Array.from({ length: sampleCount }, (_, i) => i);

    const samples: V2SampleMetric[] = [];
    for (const idx of selectedIndices) {
      const timeSec = Number((idx / cli.v2Fps).toFixed(4));
      const tl = lookupTimeline(timeSec);
      const analysis = analyzeFramePairV2(
        webV2Frames[idx]!,
        refV2Frames[idx]!,
        V2_ANALYSIS_WIDTH,
        V2_ANALYSIS_HEIGHT,
        {
          zeroTextWeb: cli.mode === "playwright" && cli.zeroText,
          sprites: tl && tl.sprites.length > 0 ? tl.sprites : undefined,
        },
      );
      samples.push({
        index: idx + 1,
        timeSec,
        refTimeSec: Number((effective.refStartSec + timeSec).toFixed(4)),
        webTimeSec: Number((effective.webStartSec + timeSec).toFixed(4)),
        page: tl?.page ?? null,
        analysis,
      });
    }
    v2Summary = summarizeV2Samples(samples, {
      v2Fps: cli.v2Fps,
      zeroTextWeb: cli.mode === "playwright" && cli.zeroText,
    });
  }

  let generatedClips = 0;
  if (cli.metricsOnly && cli.maxClips > 0 && clusters.length > 0) {
    const targetClusters = clusters.slice(0, cli.maxClips);
    const clipsDir = join(outDir, "clips");
    mkdirSync(clipsDir, { recursive: true });
    console.log(
      `[compare-video] Encodage de ${targetClusters.length} mini-clip(s) pour les pires divergences (${preferredEncoder})…`,
    );
    await runPool(targetClusters, Math.min(workerCount, targetClusters.length), async (cluster) => {
      const padBefore = 0.5;
      const padAfter = 0.5;
      const relStart = Math.max(0, cluster.startTimeSec - padBefore);
      const clipDur = Math.min(10, Math.max(1.5, cluster.durationSec + padBefore + padAfter));
      const fileName = `cluster-${String(cluster.id).padStart(2, "0")}.mp4`;
      const outPath = join(clipsDir, fileName);
      const enc = await renderClusterMiniClip({
        refVideo,
        webVideo: webVideoPath,
        refStartSec: effective.refStartSec + relStart,
        webStartSec: effective.webStartSec + relStart,
        durationSec: Math.min(clipDur, Math.max(0.5, compareDurationSec - relStart)),
        fps: cli.fps,
        encoder: preferredEncoder,
        outputPath: outPath,
      });
      usedEncoder = enc;
      cluster.clipFile = `clips/${fileName}`;
      generatedClips++;
    });
  }

  const report: VideoCompareReport = {
    version: 1,
    generatedAt: new Date().toISOString(),
    runId,
    mode: cli.mode,
    inputs: {
      refVideo,
      webVideo: webVideoPath,
      script: cli.script,
      fromPage: cli.mode === "playwright" ? cli.fromPage : null,
      toPage: cli.mode === "playwright" ? cli.toPage : null,
      lang: cli.mode === "playwright" ? cli.lang : null,
      requestedRefStartSec: cli.refStartSec,
      requestedRefEndSec: cli.refEndSec,
      requestedWebStartSec: cli.webStartSec,
      requestedWebEndSec: cli.webEndSec,
      effectiveRefStartSec: effective.refStartSec,
      effectiveWebStartSec: effective.webStartSec,
      compareDurationSec: Number(compareDurationSec.toFixed(4)),
    },
    alignment: {
      autoOffset: cli.autoOffset,
      requestedOffsetSec: cli.offsetSec,
      appliedOffsetSec: effective.appliedOffsetSec,
      searchResult,
    },
    performance: {
      workers: Math.min(workerCount, chunks.length),
      chunkCount: chunks.length,
      metricsOnly: cli.metricsOnly,
      pixelFormat: cli.pixelFormat,
      encoder: usedEncoder,
      metricsMode: cli.metricsMode,
      zeroText: cli.mode === "playwright" ? cli.zeroText : false,
      edgeSsim: cli.edgeSsim,
    },
    stats,
    ...(v2Summary ? { v2: v2Summary } : {}),
    clusters,
    frames,
  };

  writeFileSync(summaryJsonPath, JSON.stringify(report, null, 2), "utf8");
  writeFileSync(reportHtmlPath, buildVideoCompareHtml(report, comparisonMp4Path ? "comparison.mp4" : null), "utf8");

  const elapsedSec = ((Date.now() - startedAtMs) / 1000).toFixed(1);
  console.log(
    formatCliSummary(report, {
      outDir,
      htmlPath: reportHtmlPath,
      jsonPath: summaryJsonPath,
      videoPath: comparisonMp4Path,
      clipsCount: generatedClips,
    }),
  );
  console.log(`[compare-video] Terminé en ${elapsedSec}s.`);
}

await main();
