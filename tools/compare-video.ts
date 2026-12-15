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
import { basename, extname, join, normalize, resolve } from "node:path";
import { chromium } from "playwright";
import {
  COMPARE_VIDEO_USAGE,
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
  parseCompareVideoArgs,
  parsePsnrStats,
  parseSsimStats,
  resolveEffectiveStarts,
  type CompareVideoCli,
  type OffsetSearchResult,
  type VideoCompareReport,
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

type PlaywrightCaptureResult = {
  videoPath: string;
  estimatedWebStartSec: number;
  actualSegmentDurSec: number;
  recordedDurSec: number | null;
  reachedPage: number | null;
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

    await page.addStyleTag({
      content: "#mh-review-hud, #mh-review-help, #mh-review-toast { display: none !important; }",
    });

    const readSample = async () =>
      page.evaluate(() => {
        const rev = (window as unknown as {
          __mhReview?: {
            snapshot(): {
              state: string;
              mode: string;
              script: { scriptName: string | null; page: number | null; instruction: number | null };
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
        return { snap, activeAnims, choices };
      });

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

    while (Date.now() < recordDeadline) {
      const { snap, activeAnims, choices } = await readSample();
      if (snap) {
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
  };
}

/**
 * Exécute ffmpeg en une seule passe : calcule SSIM + PSNR sur 1024×576 (rgb24) et génère
 * `comparison.mp4` 3 panneaux côte à côte (Original | Diff ×3 | Web) en H.264.
 */
function runFfmpegComparison(opts: {
  refVideo: string;
  webVideo: string;
  refStartSec: number;
  webStartSec: number;
  durationSec: number;
  fps: number;
  ssimLogPath: string;
  psnrLogPath: string;
  comparisonMp4Path: string;
}): void {
  const { refVideo, webVideo, refStartSec, webStartSec, durationSec, fps, ssimLogPath, psnrLogPath, comparisonMp4Path } =
    opts;

  const filterComplex = [
    `[0:v]fps=${fps},scale=1024:576:flags=bicubic,setsar=1,format=rgb24,setpts=PTS-STARTPTS,split=4[r_s][r_p][r_d][r_o]`,
    `[1:v]fps=${fps},scale=1024:576:flags=bicubic,setsar=1,format=rgb24,setpts=PTS-STARTPTS,split=4[w_s][w_p][w_d][w_o]`,
    `[r_s][w_s]ssim=shortest=1:stats_file='${escapeFfmpegFilterPath(ssimLogPath)}'[sout];[sout]nullsink`,
    `[r_p][w_p]psnr=shortest=1:stats_file='${escapeFfmpegFilterPath(psnrLogPath)}'[pout];[pout]nullsink`,
    `[r_d][w_d]blend=all_mode=difference:shortest=1,lutrgb=r='clip(val*3,0,255)':g='clip(val*3,0,255)':b='clip(val*3,0,255)'[diff]`,
    `[r_o]scale=640:360:flags=bilinear[rp]`,
    `[diff]scale=640:360:flags=bilinear[dp]`,
    `[w_o]scale=640:360:flags=bilinear[wp]`,
    `[rp][dp][wp]hstack=inputs=3:shortest=1,format=yuv420p[out]`,
  ].join(";");

  const args: string[] = ["-y", "-v", "error"];
  if (refStartSec > 0) args.push("-ss", refStartSec.toFixed(4));
  if (durationSec > 0) args.push("-t", durationSec.toFixed(4));
  args.push("-i", refVideo);

  if (webStartSec > 0) args.push("-ss", webStartSec.toFixed(4));
  if (durationSec > 0) args.push("-t", durationSec.toFixed(4));
  args.push("-i", webVideo);

  args.push(
    "-filter_complex",
    filterComplex,
    "-map",
    "[out]",
    "-an",
    "-r",
    String(fps),
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "22",
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
    comparisonMp4Path,
  );

  const res = spawnSync("ffmpeg", args, { encoding: "utf8" });
  if (res.status !== 0) {
    throw new Error(`ffmpeg comparaison échouée (code ${res.status}) : ${res.stderr.trim()}`);
  }
  if (!existsSync(ssimLogPath) || !existsSync(psnrLogPath) || !existsSync(comparisonMp4Path)) {
    throw new Error("ffmpeg n'a pas généré tous les fichiers attendus (ssim.log, psnr.log, comparison.mp4)");
  }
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

  const ssimLogPath = join(outDir, ".ssim-stats.log");
  const psnrLogPath = join(outDir, ".psnr-stats.log");
  const comparisonMp4Path = join(outDir, "comparison.mp4");
  const summaryJsonPath = join(outDir, "summary.json");
  const reportHtmlPath = join(outDir, "report.html");

  console.log(
    `[compare-video] Analyse ffmpeg SSIM + PSNR + vidéo 3 panneaux (${cli.fps} fps, ${compareDurationSec.toFixed(2)}s, réf ${formatTimestamp(effective.refStartSec)}, web ${formatTimestamp(effective.webStartSec)})…`,
  );

  runFfmpegComparison({
    refVideo,
    webVideo: webVideoPath,
    refStartSec: effective.refStartSec,
    webStartSec: effective.webStartSec,
    durationSec: compareDurationSec,
    fps: cli.fps,
    ssimLogPath,
    psnrLogPath,
    comparisonMp4Path,
  });

  const ssimEntries = parseSsimStats(readFileSync(ssimLogPath, "utf8"));
  const psnrEntries = parsePsnrStats(readFileSync(psnrLogPath, "utf8"));
  rmSync(ssimLogPath, { force: true });
  rmSync(psnrLogPath, { force: true });

  if (ssimEntries.length === 0) {
    throw new Error("Aucune frame SSIM extraite par ffmpeg");
  }

  const frames = buildFrameMetrics(ssimEntries, psnrEntries, {
    fps: cli.fps,
    refStartSec: effective.refStartSec,
    webStartSec: effective.webStartSec,
  });
  const stats = computeComparisonStats(frames, cli.thresholdPct, cli.fps);
  const clusters = detectDivergenceClusters(frames, cli.thresholdPct, cli.fps);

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
    stats,
    clusters,
    frames,
  };

  writeFileSync(summaryJsonPath, JSON.stringify(report, null, 2), "utf8");
  writeFileSync(reportHtmlPath, buildVideoCompareHtml(report, "comparison.mp4"), "utf8");

  const elapsedSec = ((Date.now() - startedAtMs) / 1000).toFixed(1);
  console.log(
    formatCliSummary(report, {
      outDir,
      htmlPath: reportHtmlPath,
      jsonPath: summaryJsonPath,
      videoPath: comparisonMp4Path,
    }),
  );
  console.log(`[compare-video] Terminé en ${elapsedSec}s.`);
}

await main();
