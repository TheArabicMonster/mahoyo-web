/**
 * Logique pure et testable de l'outil de comparaison vidéo mathématique frame par frame
 * (`tools/compare-video.ts`) — 0 token LLM, 100 % calculs mathématiques (SSIM + PSNR via ffmpeg).
 */

import {
  V2_DEFAULT_HYBRID_THRESHOLD,
  type FrameAnalysisV2,
  type RegionShiftResult,
  type SpriteRoiDiagnostic,
} from "./visual-metrics-lib.js";

export {
  V2_ANALYSIS_HEIGHT,
  V2_ANALYSIS_WIDTH,
  V2_DEFAULT_HYBRID_THRESHOLD,
  V2_ZERO_TEXT_CSS,
  affineNormalizeLumaIrls,
  analyzeFramePairV2,
  buildShiftPyramid,
  combineMasks,
  computeEdgeGrid16x9,
  computeMaskedGradientMetrics,
  computeMaskedSsimMetrics,
  computeSobelGradients,
  createStaticChromeMask,
  detectRegionalShifts,
  detectTextMaskRidge,
  diagnoseSpriteRois,
  evaluatePanPhaseScore,
  evaluateRegionShift,
  formatSpriteDiagnosticFr,
  isSteadyRefFrame,
  multiFeatureDistance,
  rgbToLumaAndSat,
  samplePanAnchorIndices,
  stageRectToNormalizedBbox,
  viterbiAlignClips,
  type AffineLumaFit,
  type AnalyzeFrameV2Options,
  type FrameAnalysisV2,
  type IndexedFrameLike,
  type MaskedGradientMetrics,
  type MaskedSsimMetrics,
  type NamedRegion,
  type NormalizedRect,
  type RegionShiftResult,
  type RegionalShiftSummary,
  type SpriteDomBbox,
  type SpriteRoiDiagnostic,
  type ViterbiAlignmentOptions,
  type ViterbiClipInput,
} from "./visual-metrics-lib.js";

export type CompareVideoMode = "manual" | "playwright";

export type CompareVideoMetricsMode = "v2" | "legacy";

export type CompareVideoLang = "fr" | "en" | "ja";

export type CompareVideoPixelFormat = "yuv" | "rgb";

export type CompareVideoEncoder = "auto" | "videotoolbox" | "libx264";

export type ChunkPlan = {
  index: number;
  startOffsetSec: number;
  durationSec: number;
};

export type CompareVideoCli = {
  mode: CompareVideoMode;
  refVideo: string;
  webVideo: string | null;
  refStartSec: number;
  refEndSec: number | null;
  webStartSec: number;
  webEndSec: number | null;
  durationSec: number | null;
  fps: number;
  thresholdPct: number;
  offsetSec: number;
  offsetExplicit: boolean;
  autoOffset: boolean;
  offsetWindowSec: number;
  workers: number | null;
  metricsOnly: boolean;
  maxClips: number;
  pixelFormat: CompareVideoPixelFormat;
  encoder: CompareVideoEncoder;
  metricsMode: CompareVideoMetricsMode;
  zeroText: boolean;
  v2Fps: number;
  edgeSsim: boolean;
  script: string | null;
  fromPage: number;
  toPage: number | null;
  lang: CompareVideoLang;
  url: string | null;
  assets: string;
  outDir: string | null;
  clickDelayMs: number;
  instantText: boolean;
  help: boolean;
};

export type SsimEntry = {
  frame: number;
  all: number;
  r?: number;
  g?: number;
  b?: number;
  y?: number;
  u?: number;
  v?: number;
  db: number | null;
};

export type PsnrEntry = {
  frame: number;
  mseAvg: number;
  psnrAvg: number | null;
};

export type FrameMetric = {
  /** Numéro de frame 1-indexé. */
  frame: number;
  /** Position dans la vidéo comparée (secondes, 0 pour la frame 1). */
  timeSec: number;
  /** Position correspondante dans la vidéo de référence (secondes). */
  refTimeSec: number;
  /** Position correspondante dans la vidéo web (secondes). */
  webTimeSec: number;
  /** Score SSIM brut (0..1). */
  ssim: number;
  /** Similarité en pourcentage (ssim * 100, arrondi à 2 décimales). */
  similarityPct: number;
  /** PSNR moyen en dB, ou `null` si frames strictement identiques (∞ dB). */
  psnrDb: number | null;
};

export type ComparisonStats = {
  frameCount: number;
  durationSec: number;
  fps: number;
  thresholdPct: number;
  meanPct: number;
  medianPct: number;
  p5Pct: number;
  p95Pct: number;
  minPct: number;
  maxPct: number;
  meanPsnrDb: number | null;
  minPsnrDb: number | null;
  psnrInfCount: number;
  belowThresholdCount: number;
  belowThresholdPct: number;
};

export type DivergenceCluster = {
  id: number;
  startFrame: number;
  endFrame: number;
  frameCount: number;
  startTimeSec: number;
  endTimeSec: number;
  durationSec: number;
  refStartTimeSec: number;
  refEndTimeSec: number;
  webStartTimeSec: number;
  webEndTimeSec: number;
  minPct: number;
  meanPct: number;
  worstFrame: number;
  worstTimeSec: number;
  worstRefTimeSec: number;
  worstWebTimeSec: number;
  /** Clip MP4 3 panneaux relatif (ex. `clips/cluster-01.mp4`) en mode `--metrics-only`. */
  clipFile?: string;
};

export type OffsetSearchResult = {
  offsetSec: number;
  bestScore: number;
  zeroScore: number;
  improvement: number;
  testedLags: number;
  sampleFps: number;
};

export type V2SampleMetric = {
  index: number;
  timeSec: number;
  refTimeSec: number;
  webTimeSec: number;
  page: number | null;
  analysis: FrameAnalysisV2;
};

export type VideoCompareV2Summary = {
  v2Fps: number;
  zeroTextWeb: boolean;
  hybridThresholdPct: number;
  sampleCount: number;
  flaggedCount: number;
  shiftedCount: number;
  meanHybridPct: number;
  minHybridPct: number;
  meanGmsPct: number;
  meanEdgeCosPct: number;
  meanSsimMaskedPct: number;
  meanTileWorst3SsimPct: number;
  topAnomalies: {
    index: number;
    timeSec: number;
    refTimeSec: number;
    page: number | null;
    hybridScorePct: number;
    gmsMeanPct: number;
    edgeCosPct: number;
    tileWorst3SsimPct: number;
    shift: RegionShiftResult;
    spriteDiagnostics: SpriteRoiDiagnostic[];
    diagnosticSummary: string;
  }[];
  samples: V2SampleMetric[];
};

export type VideoCompareReport = {
  version: 1;
  generatedAt: string;
  runId: string;
  mode: CompareVideoMode;
  inputs: {
    refVideo: string;
    webVideo: string;
    script: string | null;
    fromPage: number | null;
    toPage: number | null;
    lang: CompareVideoLang | null;
    requestedRefStartSec: number;
    requestedRefEndSec: number | null;
    requestedWebStartSec: number;
    requestedWebEndSec: number | null;
    effectiveRefStartSec: number;
    effectiveWebStartSec: number;
    compareDurationSec: number;
  };
  alignment: {
    autoOffset: boolean;
    requestedOffsetSec: number;
    appliedOffsetSec: number;
    searchResult: OffsetSearchResult | null;
  };
  performance?: {
    workers: number;
    chunkCount: number;
    metricsOnly: boolean;
    pixelFormat: CompareVideoPixelFormat;
    encoder: string | null;
    metricsMode?: CompareVideoMetricsMode;
    zeroText?: boolean;
    edgeSsim?: boolean;
  };
  stats: ComparisonStats;
  v2?: VideoCompareV2Summary;
  clusters: DivergenceCluster[];
  frames: FrameMetric[];
};

export const COMPARE_VIDEO_USAGE = `Usage : npm run compare:video -- [options]

Mode 1 — Deux vidéos manuelles :
  npm run compare:video -- \\
    --ref-video <original.webm|mp4> --web-video <web.webm|mp4> \\
    [--ref-start 37:50 --ref-end 39:10] [--web-start 0:00 --web-end 1:20] \\
    [--fps 30] [--threshold 90] [--offset 0] [--auto-offset]

Mode 2 — Capture Playwright automatique :
  npm run compare:video -- \\
    --script 1-2.ks --from-page 69 [--to-page 71] [--duration 20] \\
    --ref-video <original.webm|mp4> --ref-start 38:47 --ref-end 39:03 \\
    [--lang fr] [--url http://localhost:5173] [--fps 30] [--threshold 90]

Options :
  --ref-video <chemin>     Vidéo de référence (obligatoire)
  --web-video <chemin>     Vidéo web manuelle (mode 2 vidéos)
  --ref-start <ts>         Début référence (HH:MM:SS.ms, MM:SS, ou secondes ; défaut 0)
  --ref-end <ts>           Fin référence (optionnel)
  --web-start <ts>         Début vidéo web (défaut 0)
  --web-end <ts>           Fin vidéo web (optionnel)
  --duration <sec>         Durée maximale de comparaison/capture en secondes
  --fps <n>                Fréquence d'analyse (défaut 30)
  --threshold <pct>        Seuil de similarité SSIM en % (défaut 90)
  --offset <sec>           Décalage explicite appliqué à la référence (+sec = avance ref)
  --auto-offset            Active le recalage fin par corrélation RGB (défaut: oui en Playwright, non en manuel)
  --no-auto-offset         Désactive le recalage fin automatique
  --offset-window <sec>    Demi-fenêtre de recherche d'offset en secondes (défaut 3)
  --workers <n>            Nombre de workers ffmpeg en parallèle (défaut 1 : évite le surcoût de re-seek GOP sur AV1/4K)
  --metrics-only           Scan rapide sans comparison.mp4 complet (yuv420p + mini-clips des pires plages)
  --max-clips <n>          Nombre max de mini-clips générés en --metrics-only (défaut 5 ; 0 = aucun)
  --pixel-format <yuv|rgb> Espace colorimétrique SSIM/PSNR (défaut: yuv en --metrics-only, rgb sinon)
  --encoder <mode>         Encodeur H.264 : auto (videotoolbox sur macOS puis libx264), videotoolbox, libx264
  --metrics <v2|legacy>    Moteur de métriques : v2 (masque texte + IRLS + GMS/EdgeCos + shifts Δx,Δy, défaut) ou legacy (SSIM/PSNR seul)
  --v2-fps <n>             Cadence d'échantillonnage de l'analyse v2 (défaut 1 fps)
  --edge-ssim              Applique un filtre Sobel avant SSIM dans ffmpeg (insensible au black-lift PS5)
  --zero-text              Masque la boîte de texte Web en mode Playwright (défaut : actif en Playwright)
  --no-zero-text           Conserve la boîte de texte visible en mode Playwright
  --script <fichier.ks>    Script KAG à rejouer (active le mode Playwright)
  --from-page <n>          Page de départ à enregistrer (défaut 0)
  --to-page <n>            Page d'arrêt (incluse, optionnel)
  --lang <fr|en|ja>        Langue du jeu en mode Playwright (défaut fr)
  --url <http://...>       URL d'un serveur déjà lancé (sinon serveur local dist/ + public/assets)
  --assets <dossier>       Racine public contenant assets/ (défaut public/ ou MAHOYO_E2E_ASSETS)
  --click-delay <ms>       Pause sur waiting-click avant Entrée en mode Playwright (défaut 350)
  --real-text-speed        Conserve la frappe progressive du texte au lieu du texte instantané
  --out <dossier>          Dossier de sortie (défaut reports/video-compare/<run-id>/)
  -h, --help               Affiche cette aide`;

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/**
 * Parse un timestamp `HH:MM:SS.ms`, `MM:SS`, `MM:SS.ms` ou nombre de secondes brut.
 */
export function parseTimestamp(raw: string): number {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error("Timestamp vide");
  if (/^-/.test(trimmed)) throw new Error(`Timestamp négatif interdit : "${raw}"`);

  if (!trimmed.includes(":")) {
    if (!/^\d+(?:\.\d+)?$/.test(trimmed)) {
      throw new Error(`Timestamp invalide : "${raw}"`);
    }
    const sec = Number(trimmed);
    if (!Number.isFinite(sec) || sec < 0) throw new Error(`Timestamp invalide : "${raw}"`);
    return sec;
  }

  const parts = trimmed.split(":");
  if (parts.length !== 2 && parts.length !== 3) {
    throw new Error(`Format de timestamp invalide : "${raw}" (attendu MM:SS ou HH:MM:SS)`);
  }

  const last = parts[parts.length - 1]!;
  if (!/^\d+(?:\.\d+)?$/.test(last)) {
    throw new Error(`Secondes invalides dans le timestamp : "${raw}"`);
  }
  const seconds = Number(last);
  if (!Number.isFinite(seconds) || seconds < 0 || seconds >= 60) {
    throw new Error(`Secondes hors plage [0, 60) dans "${raw}"`);
  }

  if (parts.length === 2) {
    const minsRaw = parts[0]!;
    if (!/^\d+$/.test(minsRaw)) throw new Error(`Minutes invalides dans "${raw}"`);
    const minutes = Number(minsRaw);
    return minutes * 60 + seconds;
  }

  const hoursRaw = parts[0]!;
  const minsRaw = parts[1]!;
  if (!/^\d+$/.test(hoursRaw) || !/^\d+$/.test(minsRaw)) {
    throw new Error(`Heures/minutes invalides dans "${raw}"`);
  }
  const hours = Number(hoursRaw);
  const minutes = Number(minsRaw);
  if (minutes < 0 || minutes >= 60) {
    throw new Error(`Minutes hors plage [0, 60) dans "${raw}"`);
  }
  return hours * 3600 + minutes * 60 + seconds;
}

/**
 * Formate une durée en secondes vers `MM:SS.mmm` (ou `HH:MM:SS.mmm` au-delà d'une heure).
 */
export function formatTimestamp(sec: number, includeMs = true): string {
  const safe = Number.isFinite(sec) && sec > 0 ? sec : 0;
  const totalMs = Math.round(safe * 1000);
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const s = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const m = totalMin % 60;
  const h = Math.floor(totalMin / 60);

  const mm = String(h > 0 ? m : totalMin).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  const prefix = h > 0 ? `${String(h).padStart(2, "0")}:${mm}:${ss}` : `${mm}:${ss}`;
  if (!includeMs) return prefix;
  return `${prefix}.${String(ms).padStart(3, "0")}`;
}

export function formatSignedOffset(sec: number): string {
  if (!Number.isFinite(sec) || Math.abs(sec) < 0.0005) return "0.000s";
  const sign = sec > 0 ? "+" : "-";
  return `${sign}${Math.abs(sec).toFixed(3)}s`;
}

/**
 * Échappe un chemin de fichier pour les options de filtre ffmpeg (`stats_file=...`).
 */
export function escapeFfmpegFilterPath(filePath: string): string {
  return filePath
    .replace(/\\/g, "\\\\")
    .replace(/:/g, "\\:")
    .replace(/'/g, "\\'");
}

/**
 * Parse les arguments CLI pour `tools/compare-video.ts`.
 */
export function parseCompareVideoArgs(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): CompareVideoCli {
  let help = false;
  let refVideo = "";
  let webVideo: string | null = null;
  let refStartSec = 0;
  let refEndSec: number | null = null;
  let webStartSec = 0;
  let webEndSec: number | null = null;
  let durationSec: number | null = null;
  let fps = 30;
  let thresholdPct = 90;
  let offsetSec = 0;
  let offsetExplicit = false;
  let autoOffsetFlag: boolean | null = null;
  let offsetWindowSec = 3;
  let workers: number | null = null;
  let metricsOnly = false;
  let maxClips = 5;
  let pixelFormatFlag: CompareVideoPixelFormat | null = null;
  let encoder: CompareVideoEncoder = "auto";
  let metricsMode: CompareVideoMetricsMode = "v2";
  let zeroTextFlag: boolean | null = null;
  let v2Fps = 1;
  let edgeSsim = false;
  let script: string | null = null;
  let fromPage = 0;
  let toPage: number | null = null;
  let lang: CompareVideoLang = "fr";
  let url: string | null = null;
  let assets = env.MAHOYO_E2E_ASSETS?.trim() || "public";
  let outDir: string | null = null;
  let clickDelayMs = 350;
  let instantText = true;

  const needValue = (flag: string, i: number): string => {
    const val = argv[i + 1];
    if (val === undefined) throw new Error(`Option ${flag} : valeur manquante`);
    return val;
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "-h" || arg === "--help") {
      help = true;
    } else if (arg === "--ref-video") {
      refVideo = needValue(arg, i);
      i++;
    } else if (arg === "--web-video") {
      webVideo = needValue(arg, i);
      i++;
    } else if (arg === "--ref-start") {
      refStartSec = parseTimestamp(needValue(arg, i));
      i++;
    } else if (arg === "--ref-end") {
      refEndSec = parseTimestamp(needValue(arg, i));
      i++;
    } else if (arg === "--web-start") {
      webStartSec = parseTimestamp(needValue(arg, i));
      i++;
    } else if (arg === "--web-end") {
      webEndSec = parseTimestamp(needValue(arg, i));
      i++;
    } else if (arg === "--duration") {
      const val = Number.parseFloat(needValue(arg, i));
      if (!Number.isFinite(val) || val <= 0) throw new Error(`--duration invalide : ${argv[i + 1]}`);
      durationSec = val;
      i++;
    } else if (arg === "--fps") {
      const val = Number.parseFloat(needValue(arg, i));
      if (!Number.isFinite(val) || val < 1 || val > 120) throw new Error(`--fps invalide : ${argv[i + 1]} (plage 1..120)`);
      fps = val;
      i++;
    } else if (arg === "--threshold") {
      const val = Number.parseFloat(needValue(arg, i));
      if (!Number.isFinite(val) || val < 0 || val > 100) throw new Error(`--threshold invalide : ${argv[i + 1]} (plage 0..100)`);
      thresholdPct = val;
      i++;
    } else if (arg === "--offset") {
      const val = Number.parseFloat(needValue(arg, i));
      if (!Number.isFinite(val)) throw new Error(`--offset invalide : ${argv[i + 1]}`);
      offsetSec = val;
      offsetExplicit = true;
      i++;
    } else if (arg === "--auto-offset") {
      autoOffsetFlag = true;
    } else if (arg === "--no-auto-offset") {
      autoOffsetFlag = false;
    } else if (arg === "--offset-window") {
      const val = Number.parseFloat(needValue(arg, i));
      if (!Number.isFinite(val) || val <= 0 || val > 30) {
        throw new Error(`--offset-window invalide : ${argv[i + 1]} (plage 0..30s)`);
      }
      offsetWindowSec = val;
      i++;
    } else if (arg === "--workers") {
      const val = Number.parseInt(needValue(arg, i), 10);
      if (!Number.isInteger(val) || val < 1 || val > 16) {
        throw new Error(`--workers invalide : ${argv[i + 1]} (plage 1..16)`);
      }
      workers = val;
      i++;
    } else if (arg === "--metrics-only") {
      metricsOnly = true;
    } else if (arg === "--max-clips") {
      const val = Number.parseInt(needValue(arg, i), 10);
      if (!Number.isInteger(val) || val < 0 || val > 50) {
        throw new Error(`--max-clips invalide : ${argv[i + 1]} (plage 0..50)`);
      }
      maxClips = val;
      i++;
    } else if (arg === "--no-clips") {
      maxClips = 0;
    } else if (arg === "--pixel-format") {
      const val = needValue(arg, i).trim().toLowerCase();
      if (val !== "yuv" && val !== "rgb") {
        throw new Error(`--pixel-format invalide : ${val} (attendu yuv ou rgb)`);
      }
      pixelFormatFlag = val;
      i++;
    } else if (arg === "--encoder") {
      const val = needValue(arg, i).trim().toLowerCase();
      if (val !== "auto" && val !== "videotoolbox" && val !== "libx264") {
        throw new Error(`--encoder invalide : ${val} (attendu auto, videotoolbox ou libx264)`);
      }
      encoder = val;
      i++;
    } else if (arg === "--metrics") {
      const val = needValue(arg, i).trim().toLowerCase();
      if (val !== "v2" && val !== "legacy") {
        throw new Error(`--metrics invalide : ${val} (attendu v2 ou legacy)`);
      }
      metricsMode = val;
      i++;
    } else if (arg === "--v2-fps") {
      const val = Number.parseFloat(needValue(arg, i));
      if (!Number.isFinite(val) || val <= 0 || val > 30) {
        throw new Error(`--v2-fps invalide : ${argv[i + 1]} (plage 0..30)`);
      }
      v2Fps = val;
      i++;
    } else if (arg === "--edge-ssim") {
      edgeSsim = true;
    } else if (arg === "--zero-text") {
      zeroTextFlag = true;
    } else if (arg === "--no-zero-text") {
      zeroTextFlag = false;
    } else if (arg === "--script") {
      script = needValue(arg, i).trim();
      i++;
    } else if (arg === "--from-page") {
      const val = Number.parseInt(needValue(arg, i), 10);
      if (!Number.isInteger(val) || val < 0) throw new Error(`--from-page invalide : ${argv[i + 1]}`);
      fromPage = val;
      i++;
    } else if (arg === "--to-page") {
      const val = Number.parseInt(needValue(arg, i), 10);
      if (!Number.isInteger(val) || val < 0) throw new Error(`--to-page invalide : ${argv[i + 1]}`);
      toPage = val;
      i++;
    } else if (arg === "--lang") {
      const val = needValue(arg, i).trim().toLowerCase();
      if (val !== "fr" && val !== "en" && val !== "ja") {
        throw new Error(`--lang invalide : ${val} (attendu fr, en ou ja)`);
      }
      lang = val;
      i++;
    } else if (arg === "--url") {
      url = needValue(arg, i).trim();
      i++;
    } else if (arg === "--assets") {
      assets = needValue(arg, i).trim();
      i++;
    } else if (arg === "--out" || arg === "--out-dir") {
      outDir = needValue(arg, i).trim();
      i++;
    } else if (arg === "--click-delay") {
      const val = Number.parseInt(needValue(arg, i), 10);
      if (!Number.isInteger(val) || val < 0) throw new Error(`--click-delay invalide : ${argv[i + 1]}`);
      clickDelayMs = val;
      i++;
    } else if (arg === "--real-text-speed") {
      instantText = false;
    } else if (arg === "--instant-text") {
      instantText = true;
    } else {
      throw new Error(`Option inconnue : ${arg}`);
    }
  }

  if (help) {
    return {
      mode: script ? "playwright" : "manual",
      refVideo,
      webVideo,
      refStartSec,
      refEndSec,
      webStartSec,
      webEndSec,
      durationSec,
      fps,
      thresholdPct,
      offsetSec,
      offsetExplicit,
      autoOffset: autoOffsetFlag ?? Boolean(script),
      offsetWindowSec,
      workers,
      metricsOnly,
      maxClips,
      pixelFormat: pixelFormatFlag ?? (metricsOnly ? "yuv" : "rgb"),
      encoder,
      metricsMode,
      zeroText: zeroTextFlag ?? Boolean(script),
      v2Fps,
      edgeSsim,
      script,
      fromPage,
      toPage,
      lang,
      url,
      assets,
      outDir,
      clickDelayMs,
      instantText,
      help: true,
    };
  }

  if (!refVideo) {
    throw new Error("Option --ref-video <fichier> obligatoire");
  }
  if (webVideo && script) {
    throw new Error("Choisissez soit --web-video (mode 2 vidéos), soit --script (mode Playwright), pas les deux");
  }
  if (!webVideo && !script) {
    throw new Error("Spécifiez --web-video <fichier> (mode manuel) ou --script <fichier.ks> (mode Playwright)");
  }
  if (refEndSec !== null && refEndSec <= refStartSec) {
    throw new Error(`--ref-end (${refEndSec}s) doit être strictement supérieur à --ref-start (${refStartSec}s)`);
  }
  if (webEndSec !== null && webEndSec <= webStartSec) {
    throw new Error(`--web-end (${webEndSec}s) doit être strictement supérieur à --web-start (${webStartSec}s)`);
  }
  if (toPage !== null && toPage < fromPage) {
    throw new Error(`--to-page (${toPage}) doit être supérieur ou égal à --from-page (${fromPage})`);
  }

  const mode: CompareVideoMode = script ? "playwright" : "manual";
  // En mode Playwright, --auto-offset est actif par défaut sauf si --no-auto-offset ou --offset explicite.
  const autoOffset = autoOffsetFlag !== null ? autoOffsetFlag : mode === "playwright" && !offsetExplicit;
  const pixelFormat: CompareVideoPixelFormat = pixelFormatFlag ?? (metricsOnly ? "yuv" : "rgb");
  const zeroText = zeroTextFlag ?? mode === "playwright";

  return {
    mode,
    refVideo,
    webVideo,
    refStartSec,
    refEndSec,
    webStartSec,
    webEndSec,
    durationSec,
    fps,
    thresholdPct,
    offsetSec,
    offsetExplicit,
    autoOffset,
    offsetWindowSec,
    workers,
    metricsOnly,
    maxClips,
    pixelFormat,
    encoder,
    metricsMode,
    zeroText,
    v2Fps,
    edgeSsim,
    script,
    fromPage,
    toPage,
    lang,
    url,
    assets,
    outDir,
    clickDelayMs,
    instantText,
    help: false,
  };
}

/**
 * Parse un fichier de statistiques produit par le filtre ffmpeg `ssim=stats_file=...`.
 * Gère les formats RGB (`R:.. G:.. B:.. All:.. (db)`) et YUV (`Y:.. U:.. V:.. All:.. (db)`).
 */
export function parseSsimStats(content: string): SsimEntry[] {
  const entries: SsimEntry[] = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const frameMatch = /\bn:(\d+)/.exec(line);
    const allMatch = /\bAll:(-?\d+(?:\.\d+)?)/.exec(line);
    if (!frameMatch || !allMatch) continue;
    const frame = Number.parseInt(frameMatch[1]!, 10);
    const allRaw = Number.parseFloat(allMatch[1]!);
    if (!Number.isFinite(frame) || !Number.isFinite(allRaw)) continue;
    const all = Math.max(0, Math.min(1, allRaw));

    const entry: SsimEntry = { frame, all, db: null };
    const dbMatch = /\(([^)]+)\)\s*$/.exec(line);
    if (dbMatch) {
      const dbRaw = dbMatch[1]!.trim().toLowerCase();
      if (dbRaw !== "inf" && dbRaw !== "infinity") {
        const dbVal = Number.parseFloat(dbRaw);
        if (Number.isFinite(dbVal)) entry.db = dbVal;
      }
    }

    const rM = /\bR:(-?\d+(?:\.\d+)?)/.exec(line);
    const gM = /\bG:(-?\d+(?:\.\d+)?)/.exec(line);
    const bM = /\bB:(-?\d+(?:\.\d+)?)/.exec(line);
    const yM = /\bY:(-?\d+(?:\.\d+)?)/.exec(line);
    const uM = /\bU:(-?\d+(?:\.\d+)?)/.exec(line);
    const vM = /\bV:(-?\d+(?:\.\d+)?)/.exec(line);
    if (rM) entry.r = Number.parseFloat(rM[1]!);
    if (gM) entry.g = Number.parseFloat(gM[1]!);
    if (bM) entry.b = Number.parseFloat(bM[1]!);
    if (yM) entry.y = Number.parseFloat(yM[1]!);
    if (uM) entry.u = Number.parseFloat(uM[1]!);
    if (vM) entry.v = Number.parseFloat(vM[1]!);

    entries.push(entry);
  }
  entries.sort((a, b) => a.frame - b.frame);
  return entries;
}

/**
 * Parse un fichier de statistiques produit par le filtre ffmpeg `psnr=stats_file=...`.
 */
export function parsePsnrStats(content: string): PsnrEntry[] {
  const entries: PsnrEntry[] = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const frameMatch = /\bn:(\d+)/.exec(line);
    const mseMatch = /\bmse_avg:(\d+(?:\.\d+)?)/.exec(line);
    const psnrMatch = /\bpsnr_avg:([^\s]+)/.exec(line);
    if (!frameMatch || !psnrMatch) continue;
    const frame = Number.parseInt(frameMatch[1]!, 10);
    const mseAvg = mseMatch ? Number.parseFloat(mseMatch[1]!) : 0;
    const psnrRaw = psnrMatch[1]!.trim().toLowerCase();
    let psnrAvg: number | null = null;
    if (psnrRaw !== "inf" && psnrRaw !== "infinity") {
      const val = Number.parseFloat(psnrRaw);
      if (Number.isFinite(val)) psnrAvg = val;
    }
    entries.push({ frame, mseAvg: Number.isFinite(mseAvg) ? mseAvg : 0, psnrAvg });
  }
  entries.sort((a, b) => a.frame - b.frame);
  return entries;
}

/**
 * Fusionne les séries SSIM et PSNR par frame en y associant les timestamps exacts.
 */
export function buildFrameMetrics(
  ssimEntries: readonly SsimEntry[],
  psnrEntries: readonly PsnrEntry[],
  opts: { fps: number; refStartSec: number; webStartSec: number },
): FrameMetric[] {
  const psnrByFrame = new Map<number, PsnrEntry>();
  for (const entry of psnrEntries) {
    psnrByFrame.set(entry.frame, entry);
  }
  const metrics: FrameMetric[] = [];
  for (let idx = 0; idx < ssimEntries.length; idx++) {
    const s = ssimEntries[idx]!;
    const p = psnrByFrame.get(s.frame);
    const timeSec = roundTo((s.frame - 1) / opts.fps, 4);
    const ssim = Math.max(0, Math.min(1, s.all));
    metrics.push({
      frame: s.frame,
      timeSec,
      refTimeSec: roundTo(opts.refStartSec + timeSec, 4),
      webTimeSec: roundTo(opts.webStartSec + timeSec, 4),
      ssim: roundTo(ssim, 6),
      similarityPct: roundTo(ssim * 100, 2),
      psnrDb: p && p.psnrAvg !== null ? roundTo(p.psnrAvg, 2) : null,
    });
  }
  return metrics;
}

/**
 * Percentile linéaire (méthode R-7) sur un tableau déjà trié par ordre croissant.
 */
export function percentile(sortedAsc: readonly number[], p: number): number {
  if (sortedAsc.length === 0) return 0;
  if (sortedAsc.length === 1) return sortedAsc[0]!;
  const clamped = Math.max(0, Math.min(100, p));
  const rank = (clamped / 100) * (sortedAsc.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.min(sortedAsc.length - 1, Math.ceil(rank));
  const weight = rank - lo;
  return sortedAsc[lo]! * (1 - weight) + sortedAsc[hi]! * weight;
}

/**
 * Calcule les statistiques agrégées d'une comparaison frame par frame.
 */
export function computeComparisonStats(
  frames: readonly FrameMetric[],
  thresholdPct: number,
  fps: number,
): ComparisonStats {
  const n = frames.length;
  if (n === 0) {
    return {
      frameCount: 0,
      durationSec: 0,
      fps,
      thresholdPct,
      meanPct: 0,
      medianPct: 0,
      p5Pct: 0,
      p95Pct: 0,
      minPct: 0,
      maxPct: 0,
      meanPsnrDb: null,
      minPsnrDb: null,
      psnrInfCount: 0,
      belowThresholdCount: 0,
      belowThresholdPct: 0,
    };
  }

  const sims = frames.map((f) => f.similarityPct);
  const sorted = [...sims].sort((a, b) => a - b);
  let sumSim = 0;
  let belowCount = 0;
  let psnrSum = 0;
  let psnrFiniteCount = 0;
  let psnrInfCount = 0;
  let minPsnr = Infinity;

  for (const f of frames) {
    sumSim += f.similarityPct;
    if (f.similarityPct < thresholdPct) belowCount++;
    if (f.psnrDb === null) {
      psnrInfCount++;
    } else {
      psnrSum += f.psnrDb;
      psnrFiniteCount++;
      if (f.psnrDb < minPsnr) minPsnr = f.psnrDb;
    }
  }

  return {
    frameCount: n,
    durationSec: roundTo(n / fps, 3),
    fps,
    thresholdPct,
    meanPct: roundTo(sumSim / n, 2),
    medianPct: roundTo(percentile(sorted, 50), 2),
    p5Pct: roundTo(percentile(sorted, 5), 2),
    p95Pct: roundTo(percentile(sorted, 95), 2),
    minPct: roundTo(sorted[0]!, 2),
    maxPct: roundTo(sorted[n - 1]!, 2),
    meanPsnrDb: psnrFiniteCount > 0 ? roundTo(psnrSum / psnrFiniteCount, 2) : null,
    minPsnrDb: psnrFiniteCount > 0 ? roundTo(minPsnr, 2) : null,
    psnrInfCount,
    belowThresholdCount: belowCount,
    belowThresholdPct: roundTo((belowCount / n) * 100, 2),
  };
}

/**
 * Détecte les intervalles contigus de frames dont la similarité est strictement inférieure au seuil,
 * triés du pire au moins pire (par `minPct` croissant, puis `meanPct` croissant, puis durée décroissante).
 */
export function detectDivergenceClusters(
  frames: readonly FrameMetric[],
  thresholdPct: number,
  fps?: number,
): DivergenceCluster[] {
  const inferredFps =
    fps ??
    (frames.length >= 2 && frames[1]!.timeSec > frames[0]!.timeSec
      ? 1 / (frames[1]!.timeSec - frames[0]!.timeSec)
      : 30);
  const frameDur = 1 / inferredFps;

  const raw: Omit<DivergenceCluster, "id">[] = [];
  let i = 0;
  while (i < frames.length) {
    if (frames[i]!.similarityPct >= thresholdPct) {
      i++;
      continue;
    }
    const startIdx = i;
    let sum = 0;
    let worst = frames[i]!;
    while (i < frames.length && frames[i]!.similarityPct < thresholdPct) {
      const cur = frames[i]!;
      sum += cur.similarityPct;
      if (cur.similarityPct < worst.similarityPct) worst = cur;
      i++;
    }
    const first = frames[startIdx]!;
    const last = frames[i - 1]!;
    const count = i - startIdx;
    raw.push({
      startFrame: first.frame,
      endFrame: last.frame,
      frameCount: count,
      startTimeSec: first.timeSec,
      endTimeSec: last.timeSec,
      durationSec: roundTo(count * frameDur, 3),
      refStartTimeSec: first.refTimeSec,
      refEndTimeSec: last.refTimeSec,
      webStartTimeSec: first.webTimeSec,
      webEndTimeSec: last.webTimeSec,
      minPct: worst.similarityPct,
      meanPct: roundTo(sum / count, 2),
      worstFrame: worst.frame,
      worstTimeSec: worst.timeSec,
      worstRefTimeSec: worst.refTimeSec,
      worstWebTimeSec: worst.webTimeSec,
    });
  }

  raw.sort((a, b) => {
    if (a.minPct !== b.minPct) return a.minPct - b.minPct;
    if (a.meanPct !== b.meanPct) return a.meanPct - b.meanPct;
    if (a.frameCount !== b.frameCount) return b.frameCount - a.frameCount;
    return a.startFrame - b.startFrame;
  });

  return raw.map((cluster, idx) => ({ id: idx + 1, ...cluster }));
}

/**
 * Similarité RGB normalisée (0..1, 1 = identique) entre deux tampons RGB24 de même taille.
 */
export function frameRgbSimilarity(a: Uint8Array, b: Uint8Array): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let diffSum = 0;
  for (let i = 0; i < len; i++) {
    diffSum += Math.abs(a[i]! - b[i]!);
  }
  return Math.max(0, Math.min(1, 1 - diffSum / (len * 255)));
}

/**
 * Recherche par corrélation RGB le meilleur décalage temporel entre `refFrames` et `webFrames`.
 *
 * `refBaseOffsetSec` désigne la position temporelle de `refFrames[0]` relativement à `refStart`
 * (ex. `-3.0` si `refFrames` a été extrait à partir de `refStart - 3.0s`).
 * Un décalage `offsetSec` positif signifie que la référence commence plus tard (`refStart + offsetSec`).
 */
export function findBestOffset(
  refFrames: readonly Uint8Array[],
  webFrames: readonly Uint8Array[],
  opts: {
    sampleFps: number;
    refBaseOffsetSec: number;
    minOffsetSec: number;
    maxOffsetSec: number;
  },
): OffsetSearchResult {
  const { sampleFps, refBaseOffsetSec, minOffsetSec, maxOffsetSec } = opts;
  if (refFrames.length === 0 || webFrames.length === 0 || sampleFps <= 0) {
    return { offsetSec: 0, bestScore: 0, zeroScore: 0, improvement: 0, testedLags: 0, sampleFps };
  }

  const minK = Math.ceil((minOffsetSec - refBaseOffsetSec) * sampleFps - 1e-6);
  const maxK = Math.floor((maxOffsetSec - refBaseOffsetSec) * sampleFps + 1e-6);
  const minOverlap = Math.max(1, Math.min(webFrames.length, Math.floor(webFrames.length * 0.4)));

  const scoreAtLag = (k: number): number | null => {
    const startW = Math.max(0, -k);
    const endW = Math.min(webFrames.length, refFrames.length - k);
    const overlap = endW - startW;
    if (overlap < minOverlap) return null;
    let sum = 0;
    for (let w = startW; w < endW; w++) {
      sum += frameRgbSimilarity(refFrames[w + k]!, webFrames[w]!);
    }
    return sum / overlap;
  };

  const zeroK = Math.round(-refBaseOffsetSec * sampleFps);
  const zeroScore = scoreAtLag(zeroK) ?? 0;

  let bestLag = zeroK;
  let bestScore = -1;
  let bestPenalized = -Infinity;
  let testedLags = 0;

  for (let k = minK; k <= maxK; k++) {
    const rawScore = scoreAtLag(k);
    if (rawScore === null) continue;
    testedLags++;
    const deltaSec = refBaseOffsetSec + k / sampleFps;
    // Légère préférence pour offset=0 en cas d'égalité stricte (scène parfaitement statique).
    const penalized = rawScore - 1e-4 * Math.abs(deltaSec);
    if (penalized > bestPenalized) {
      bestPenalized = penalized;
      bestScore = rawScore;
      bestLag = k;
    }
  }

  if (testedLags === 0) {
    return { offsetSec: 0, bestScore: 0, zeroScore: 0, improvement: 0, testedLags: 0, sampleFps };
  }

  const bestOffsetSec = roundTo(refBaseOffsetSec + bestLag / sampleFps, 4);
  return {
    offsetSec: Math.abs(bestOffsetSec) < 1e-4 ? 0 : bestOffsetSec,
    bestScore: roundTo(bestScore, 5),
    zeroScore: roundTo(zeroScore, 5),
    improvement: roundTo(bestScore - zeroScore, 5),
    testedLags,
    sampleFps,
  };
}

/**
 * Applique un décalage `offsetSec` sur `(refStartSec, webStartSec)` sans jamais produire de
 * timestamp négatif : si `refStartSec + offsetSec < 0`, le reliquat décale `webStartSec` en avant.
 */
export function resolveEffectiveStarts(
  refStartSec: number,
  webStartSec: number,
  offsetSec: number,
): { refStartSec: number; webStartSec: number; appliedOffsetSec: number } {
  const shiftedRef = refStartSec + offsetSec;
  if (shiftedRef >= 0) {
    return {
      refStartSec: roundTo(shiftedRef, 4),
      webStartSec: roundTo(Math.max(0, webStartSec), 4),
      appliedOffsetSec: roundTo(offsetSec, 4),
    };
  }
  const shiftWeb = -shiftedRef;
  return {
    refStartSec: 0,
    webStartSec: roundTo(Math.max(0, webStartSec) + shiftWeb, 4),
    appliedOffsetSec: roundTo(offsetSec, 4),
  };
}

/**
 * Découpe une durée totale en tronçons alignés sur la grille `1/fps` pour le traitement
 * ffmpeg multi-workers. Retourne un seul tronçon si `workers <= 1` ou si la durée est trop courte.
 */
export function planChunks(
  totalDurationSec: number,
  workers: number,
  opts: { fps?: number; minChunkSec?: number } = {},
): ChunkPlan[] {
  if (!Number.isFinite(totalDurationSec) || totalDurationSec <= 0) return [];
  const fps = opts.fps && opts.fps > 0 ? opts.fps : 30;
  const minChunkSec = opts.minChunkSec && opts.minChunkSec > 0 ? opts.minChunkSec : 10;
  const maxByDur = Math.max(1, Math.floor(totalDurationSec / minChunkSec));
  const count = Math.max(1, Math.min(Math.floor(workers), maxByDur));
  if (count <= 1) {
    return [{ index: 0, startOffsetSec: 0, durationSec: roundTo(totalDurationSec, 4) }];
  }

  const totalFrames = Math.max(count, Math.round(totalDurationSec * fps));
  const chunks: ChunkPlan[] = [];
  let cursorFrame = 0;
  for (let i = 0; i < count; i++) {
    const remainingChunks = count - i;
    const remainingFrames = totalFrames - cursorFrame;
    const takeFrames = i === count - 1 ? remainingFrames : Math.max(1, Math.round(remainingFrames / remainingChunks));
    const startOffsetSec = roundTo(cursorFrame / fps, 4);
    const durationSec =
      i === count - 1
        ? roundTo(Math.max(0, totalDurationSec - startOffsetSec), 4)
        : roundTo(takeFrames / fps, 4);
    if (durationSec > 0) {
      chunks.push({ index: i, startOffsetSec, durationSec });
    }
    cursorFrame += takeFrames;
  }
  return chunks;
}

/**
 * Fusionne les métriques frame par frame issues de plusieurs tronçons parallèles en une série
 * continue (numérotation `1..N`, timestamps recalculés sur la cadence `fps`).
 */
export function mergeChunkFrameMetrics(
  chunkFrames: readonly (readonly FrameMetric[])[],
  opts: { fps: number; refStartSec: number; webStartSec: number },
): FrameMetric[] {
  const merged: FrameMetric[] = [];
  let frameNo = 1;
  for (const list of chunkFrames) {
    for (const f of list) {
      const timeSec = roundTo((frameNo - 1) / opts.fps, 4);
      merged.push({
        frame: frameNo,
        timeSec,
        refTimeSec: roundTo(opts.refStartSec + timeSec, 4),
        webTimeSec: roundTo(opts.webStartSec + timeSec, 4),
        ssim: f.ssim,
        similarityPct: f.similarityPct,
        psnrDb: f.psnrDb,
      });
      frameNo++;
    }
  }
  return merged;
}

/**
 * Construit un identifiant de dossier propre et horodaté pour `reports/video-compare/<run-id>`.
 */
export function makeRunId(label: string, now: Date = new Date()): string {
  const pad = (n: number): string => String(n).padStart(2, "0");
  const stamp = [
    now.getFullYear(),
    pad(now.getMonth() + 1),
    pad(now.getDate()),
  ].join("-") + "_" + [pad(now.getHours()), pad(now.getMinutes()), pad(now.getSeconds())].join("-");
  const clean = label
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return clean ? `${stamp}_${clean}` : stamp;
}

/**
 * Agrège une série d'analyses v2 échantillonnées sur la vidéo en un résumé de rapport.
 */
export function summarizeV2Samples(
  samples: readonly V2SampleMetric[],
  opts: { v2Fps: number; zeroTextWeb: boolean; hybridThresholdPct?: number },
): VideoCompareV2Summary {
  const hybridThresholdPct = opts.hybridThresholdPct ?? V2_DEFAULT_HYBRID_THRESHOLD;
  const n = samples.length;
  if (n === 0) {
    return {
      v2Fps: opts.v2Fps,
      zeroTextWeb: opts.zeroTextWeb,
      hybridThresholdPct,
      sampleCount: 0,
      flaggedCount: 0,
      shiftedCount: 0,
      meanHybridPct: 100,
      minHybridPct: 100,
      meanGmsPct: 100,
      meanEdgeCosPct: 100,
      meanSsimMaskedPct: 100,
      meanTileWorst3SsimPct: 100,
      topAnomalies: [],
      samples: [],
    };
  }
  let sumHyb = 0;
  let minHyb = 100;
  let sumGms = 0;
  let sumEdge = 0;
  let sumSsim = 0;
  let sumTileSsim = 0;
  let flaggedCount = 0;
  let shiftedCount = 0;

  for (const s of samples) {
    const a = s.analysis;
    sumHyb += a.hybridScorePct;
    if (a.hybridScorePct < minHyb) minHyb = a.hybridScorePct;
    sumGms += a.gmsMeanPct;
    sumEdge += a.edgeCosPct;
    sumSsim += a.ssimMaskedPct;
    sumTileSsim += a.tileWorst3SsimPct;
    if (a.flagged) flaggedCount++;
    if (a.shift.shifted) shiftedCount++;
  }

  const topAnomalies = samples
    .filter((s) => s.analysis.flagged)
    .sort((a, b) => {
      const sa = a.analysis.shift.shifted ? 1 : 0;
      const sb = b.analysis.shift.shifted ? 1 : 0;
      if (sa !== sb) return sb - sa;
      return a.analysis.hybridScorePct - b.analysis.hybridScorePct;
    })
    .slice(0, 12)
    .map((s) => ({
      index: s.index,
      timeSec: s.timeSec,
      refTimeSec: s.refTimeSec,
      page: s.page,
      hybridScorePct: s.analysis.hybridScorePct,
      gmsMeanPct: s.analysis.gmsMeanPct,
      edgeCosPct: s.analysis.edgeCosPct,
      tileWorst3SsimPct: s.analysis.tileWorst3SsimPct,
      shift: s.analysis.shift,
      spriteDiagnostics: s.analysis.spriteDiagnostics,
      diagnosticSummary: s.analysis.diagnosticSummary,
    }));

  return {
    v2Fps: opts.v2Fps,
    zeroTextWeb: opts.zeroTextWeb,
    hybridThresholdPct,
    sampleCount: n,
    flaggedCount,
    shiftedCount,
    meanHybridPct: roundTo(sumHyb / n, 2),
    minHybridPct: roundTo(minHyb, 2),
    meanGmsPct: roundTo(sumGms / n, 2),
    meanEdgeCosPct: roundTo(sumEdge / n, 2),
    meanSsimMaskedPct: roundTo(sumSsim / n, 2),
    meanTileWorst3SsimPct: roundTo(sumTileSsim / n, 2),
    topAnomalies,
    samples: [...samples],
  };
}

/**
 * Résumé CLI compact et lisible (top 5 des pires plages + chemins de sortie).
 */
export function formatCliSummary(
  report: VideoCompareReport,
  paths: { outDir: string; htmlPath: string; jsonPath: string; videoPath: string | null; clipsCount?: number },
): string {
  const { stats, alignment, inputs, clusters, performance: perf } = report;
  const lines: string[] = [];
  lines.push("══════════════════════════════════════════════════════════════════════");
  lines.push(`  COMPARAISON VIDÉO MATHÉMATIQUE (SSIM + PSNR) — ${report.runId}`);
  lines.push("══════════════════════════════════════════════════════════════════════");
  lines.push(
    `  Mode        : ${report.mode}${inputs.script ? ` (${inputs.script}, p.${inputs.fromPage ?? 0}${inputs.toPage !== null ? `..${inputs.toPage}` : ""}, lang=${inputs.lang ?? "fr"})` : ""}${perf?.metricsOnly ? " [metrics-only]" : ""}`,
  );
  lines.push(
    `  Plage Réf   : ${formatTimestamp(inputs.effectiveRefStartSec)} → ${formatTimestamp(inputs.effectiveRefStartSec + stats.durationSec)}`,
  );
  lines.push(
    `  Plage Web   : ${formatTimestamp(inputs.effectiveWebStartSec)} → ${formatTimestamp(inputs.effectiveWebStartSec + stats.durationSec)}`,
  );
  lines.push(
    `  Offset      : ${formatSignedOffset(alignment.appliedOffsetSec)} (${alignment.autoOffset ? "auto-offset RGB" : "manuel"}) | ${stats.fps} fps | ${stats.frameCount} frames (${stats.durationSec.toFixed(2)}s)`,
  );
  if (perf) {
    lines.push(
      `  Pipeline    : ${perf.workers} worker(s) (${perf.chunkCount} tronçon(s)) | ${perf.pixelFormat.toUpperCase()} | encodeur ${perf.encoder ?? "aucun"}`,
    );
  }
  lines.push("──────────────────────────────────────────────────────────────────────");
  lines.push(
    `  Similarité  : Moy ${stats.meanPct.toFixed(2)}% | Médiane ${stats.medianPct.toFixed(2)}% | P5 ${stats.p5Pct.toFixed(2)}% | Min ${stats.minPct.toFixed(2)}% | Max ${stats.maxPct.toFixed(2)}%`,
  );
  lines.push(
    `  PSNR moyen  : ${stats.meanPsnrDb !== null ? `${stats.meanPsnrDb.toFixed(2)} dB` : "∞ dB"}${stats.minPsnrDb !== null ? ` (min ${stats.minPsnrDb.toFixed(2)} dB)` : ""}`,
  );
  lines.push(
    `  < Seuil ${stats.thresholdPct}% : ${stats.belowThresholdCount}/${stats.frameCount} frames (${stats.belowThresholdPct.toFixed(2)}%) — ${clusters.length} plage(s) contiguë(s)`,
  );

  if (clusters.length > 0) {
    lines.push("──────────────────────────────────────────────────────────────────────");
    lines.push("  Top 5 des pires plages de divergence :");
    for (const c of clusters.slice(0, 5)) {
      lines.push(
        `   #${c.id}  vidéo ${formatTimestamp(c.startTimeSec)}→${formatTimestamp(c.endTimeSec)} (${c.frameCount}f, ${c.durationSec.toFixed(2)}s) | réf ${formatTimestamp(c.refStartTimeSec)} | min ${c.minPct.toFixed(2)}% (moy ${c.meanPct.toFixed(2)}%)${c.clipFile ? ` [${c.clipFile}]` : ""}`,
      );
    }
  } else {
    lines.push("  Aucune frame sous le seuil de divergence.");
  }

  if (report.v2 && report.v2.sampleCount > 0) {
    const v2 = report.v2;
    lines.push("──────────────────────────────────────────────────────────────────────");
    lines.push(
      `  Algo v2     : Hybride moy ${v2.meanHybridPct.toFixed(1)}% (min ${v2.minHybridPct.toFixed(1)}%) | GMS ${v2.meanGmsPct.toFixed(1)}% | EdgeCos ${v2.meanEdgeCosPct.toFixed(1)}% | Tiled-SSIM(W3) ${v2.meanTileWorst3SsimPct.toFixed(1)}%`,
    );
    lines.push(
      `  Anomalies   : ${v2.flaggedCount}/${v2.sampleCount} échantillon(s) signalé(s) (${v2.shiftedCount} décalage(s) géométrique(s)) | ${v2.zeroTextWeb ? "Zero-Text Web" : "Masque texte dual"}`,
    );
    for (const a of v2.topAnomalies.slice(0, 5)) {
      lines.push(
        `   [v2] ${formatTimestamp(a.timeSec)} (réf ${formatTimestamp(a.refTimeSec)}${a.page !== null ? `, p.${a.page}` : ""}) | Hyb ${a.hybridScorePct.toFixed(1)}% | ${a.diagnosticSummary}`,
      );
    }
  }

  lines.push("──────────────────────────────────────────────────────────────────────");
  lines.push(`  Rapport HTML : ${paths.htmlPath}`);
  lines.push(`  Données JSON : ${paths.jsonPath}`);
  if (paths.videoPath) {
    lines.push(`  Vidéo 3x     : ${paths.videoPath}`);
  } else if (paths.clipsCount && paths.clipsCount > 0) {
    lines.push(`  Mini-clips   : ${paths.clipsCount} clip(s) dans ${paths.outDir}/clips/`);
  } else {
    lines.push("  Vidéo 3x     : désactivée (--metrics-only)");
  }
  lines.push("══════════════════════════════════════════════════════════════════════");
  return lines.join("\n");
}

function escapeHtml(raw: string): string {
  return raw.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
}

function serializeEmbeddedJson(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/**
 * Génère un rapport HTML 100 % autonome (sans CDN) avec :
 * - Cartes de synthèse ;
 * - Lecteur vidéo 3 panneaux synchronisé (`comparison.mp4`) avec vitesse 0.25x/0.5x/1x, ±1 frame, ±1s ;
 * - Courbe interactive Canvas de la similarité (%) frame par frame, seuil rouge, curseur temps réel, clic/glisser ;
 * - Tableau des pires intervalles & frames cliquables.
 */
export function buildVideoCompareHtml(report: VideoCompareReport, videoFileName: string | null = "comparison.mp4"): string {
  const { stats, alignment, inputs, clusters } = report;
  const firstClipCluster = clusters.find((c) => Boolean(c.clipFile)) ?? null;
  const initialVideoSrc = videoFileName ?? firstClipCluster?.clipFile ?? null;
  const hasVideo = initialVideoSrc !== null;
  const isClipMode = videoFileName === null && firstClipCluster !== null;
  const scoreClass = (pct: number): string => {
    if (pct >= stats.thresholdPct) return "ok";
    if (pct >= stats.thresholdPct - 10) return "warn";
    return "bad";
  };

  const embedded = serializeEmbeddedJson({
    fps: stats.fps,
    thresholdPct: stats.thresholdPct,
    durationSec: stats.durationSec,
    frameCount: stats.frameCount,
    hasFullVideo: videoFileName !== null,
    initialClipStartSec: isClipMode ? Math.max(0, firstClipCluster.startTimeSec - 0.5) : 0,
    clusters,
    frames: report.frames.map((f) => [
      f.frame,
      f.timeSec,
      f.refTimeSec,
      f.webTimeSec,
      f.similarityPct,
      f.psnrDb,
    ]),
  });

  const clusterRows =
    clusters.length === 0
      ? `<tr><td colspan="7" class="empty">Aucune frame sous le seuil de ${stats.thresholdPct}%.</td></tr>`
      : clusters
          .map(
            (c) => `<tr class="cluster-row" data-start-frame="${c.startFrame}" data-end-frame="${c.endFrame}" data-jump-sec="${c.startTimeSec}"${c.clipFile ? ` data-clip-file="${escapeHtml(c.clipFile)}"` : ""}>
  <td>#${c.id}</td>
  <td class="mono">${escapeHtml(formatTimestamp(c.startTimeSec))} → ${escapeHtml(formatTimestamp(c.endTimeSec))}</td>
  <td class="mono">${escapeHtml(formatTimestamp(c.refStartTimeSec))} → ${escapeHtml(formatTimestamp(c.refEndTimeSec))}</td>
  <td class="mono">${c.frameCount}f (${c.durationSec.toFixed(2)}s)</td>
  <td><span class="pill ${scoreClass(c.minPct)}">${c.minPct.toFixed(2)}%</span></td>
  <td class="mono">${c.meanPct.toFixed(2)}%</td>
  <td>
    <button type="button" class="mini-btn" data-seek-frame="${c.startFrame}"${c.clipFile ? ` data-clip-file="${escapeHtml(c.clipFile)}"` : ""}>${c.clipFile ? "▶ Clip" : "Début"}</button>
    <button type="button" class="mini-btn danger" data-seek-frame="${c.worstFrame}"${c.clipFile ? ` data-clip-file="${escapeHtml(c.clipFile)}"` : ""}>Pire (#${c.worstFrame} · ${escapeHtml(formatTimestamp(c.worstTimeSec))})</button>
  </td>
</tr>`,
          )
          .join("\n");

  const worstFrames = [...report.frames]
    .sort((a, b) => a.similarityPct - b.similarityPct || a.frame - b.frame)
    .slice(0, 20);

  const worstFrameRows =
    worstFrames.length === 0
      ? `<tr><td colspan="6" class="empty">Aucune frame mesurée.</td></tr>`
      : worstFrames
          .map(
            (f, i) => `<tr class="frame-row" data-jump-frame="${f.frame}">
  <td>#${i + 1}</td>
  <td class="mono">Frame ${f.frame}</td>
  <td class="mono">${escapeHtml(formatTimestamp(f.timeSec))}</td>
  <td class="mono">${escapeHtml(formatTimestamp(f.refTimeSec))}</td>
  <td><span class="pill ${scoreClass(f.similarityPct)}">${f.similarityPct.toFixed(2)}%</span></td>
  <td class="mono">${f.psnrDb !== null ? `${f.psnrDb.toFixed(2)} dB` : "∞ dB"}</td>
</tr>`,
          )
          .join("\n");

  const modeBadge =
    report.mode === "playwright"
      ? `Playwright · ${inputs.script ?? ""} (p.${inputs.fromPage ?? 0}${inputs.toPage !== null ? `→${inputs.toPage}` : ""} · ${inputs.lang ?? "fr"})`
      : "2 vidéos manuelles";

  const v2HtmlSection =
    report.v2 && report.v2.sampleCount > 0
      ? `<section class="panel">
      <strong>Analyse visuelle v2 (IRLS + Masque texte crêtes 1D + GMS/EdgeCos + Détection décalages Δx,Δy)</strong>
      <div class="cards">
        <div class="card">
          <span class="label">Score hybride v2</span>
          <span class="val ${report.v2.minHybridPct < report.v2.hybridThresholdPct ? "bad" : "ok"}">${report.v2.meanHybridPct.toFixed(1)}%</span>
          <span class="sub">Min : ${report.v2.minHybridPct.toFixed(1)}% (seuil ${report.v2.hybridThresholdPct}%)</span>
        </div>
        <div class="card">
          <span class="label">GMS moyen</span>
          <span class="val ${report.v2.meanGmsPct >= 84 ? "ok" : report.v2.meanGmsPct >= 78 ? "warn" : "bad"}">${report.v2.meanGmsPct.toFixed(1)}%</span>
          <span class="sub">EdgeCos : ${report.v2.meanEdgeCosPct.toFixed(1)}%</span>
        </div>
        <div class="card">
          <span class="label">Tiled SSIM (W3)</span>
          <span class="val ${report.v2.meanTileWorst3SsimPct >= 45 ? "ok" : report.v2.meanTileWorst3SsimPct >= 30 ? "warn" : "bad"}">${report.v2.meanTileWorst3SsimPct.toFixed(1)}%</span>
          <span class="sub">SSIM masqué : ${report.v2.meanSsimMaskedPct.toFixed(1)}%</span>
        </div>
        <div class="card">
          <span class="label">Anomalies v2</span>
          <span class="val ${report.v2.flaggedCount > 0 ? "bad" : "ok"}">${report.v2.flaggedCount} / ${report.v2.sampleCount}</span>
          <span class="sub">${report.v2.shiftedCount} décalage(s) · ${report.v2.zeroTextWeb ? "Zero-Text" : "Masque dual"}</span>
        </div>
      </div>
      <div class="table-scroll">
        <table>
          <thead>
            <tr>
              <th>Temps vidéo</th>
              <th>Temps réf</th>
              <th>Hybride</th>
              <th>GMS</th>
              <th>EdgeCos</th>
              <th>Diagnostic (décalages Δx, Δy &amp; sprites)</th>
            </tr>
          </thead>
          <tbody>
            ${
              report.v2.topAnomalies.length === 0
                ? `<tr><td colspan="6" class="empty">Aucune anomalie géométrique ou structurelle détectée par l'algo v2.</td></tr>`
                : report.v2.topAnomalies
                    .map(
                      (a) => `<tr class="frame-row" data-jump-frame="${Math.max(1, Math.round(a.timeSec * stats.fps) + 1)}">
              <td class="mono">${escapeHtml(formatTimestamp(a.timeSec))}</td>
              <td class="mono">${escapeHtml(formatTimestamp(a.refTimeSec))}</td>
              <td><span class="pill ${a.hybridScorePct < report.v2!.hybridThresholdPct ? "bad" : "warn"}">${a.hybridScorePct.toFixed(1)}%</span></td>
              <td class="mono">${a.gmsMeanPct.toFixed(1)}%</td>
              <td class="mono">${a.edgeCosPct.toFixed(1)}%</td>
              <td style="white-space:normal">${escapeHtml(a.diagnosticSummary)}</td>
            </tr>`,
                    )
                    .join("\n")
            }
          </tbody>
        </table>
      </div>
    </section>`
      : "";

  return `<!doctype html>
<html lang="fr">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Comparaison vidéo — ${escapeHtml(report.runId)}</title>
  <style>
    :root {
      color-scheme: dark;
      --bg: #0c0f16;
      --panel: #151a24;
      --panel-2: #1b2230;
      --border: #283246;
      --text: #e6edf7;
      --muted: #93a1b8;
      --accent: #38bdf8;
      --ok: #22c55e;
      --warn: #f59e0b;
      --bad: #ef4444;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 20px;
      background: var(--bg);
      color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      font-size: 14px;
      line-height: 1.45;
    }
    .wrap { max-width: 1440px; margin: 0 auto; display: flex; flex-direction: column; gap: 16px; }
    header {
      display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 8px;
      border-bottom: 1px solid var(--border); padding-bottom: 12px;
    }
    h1 { margin: 0; font-size: 20px; font-weight: 700; }
    .meta { color: var(--muted); font-size: 12px; display: flex; flex-wrap: wrap; gap: 12px; }
    .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; }
    .card {
      background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 12px 14px;
      display: flex; flex-direction: column; gap: 4px;
    }
    .card .label { color: var(--muted); font-size: 11px; text-transform: uppercase; letter-spacing: .04em; }
    .card .val { font-size: 22px; font-weight: 700; font-variant-numeric: tabular-nums; }
    .card .sub { color: var(--muted); font-size: 11px; }
    .val.ok { color: var(--ok); }
    .val.warn { color: var(--warn); }
    .val.bad { color: var(--bad); }
    .panel {
      background: var(--panel); border: 1px solid var(--border); border-radius: 12px; padding: 14px;
      display: flex; flex-direction: column; gap: 10px;
    }
    .panel-headers {
      display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px;
      font-size: 12px; font-weight: 600; color: var(--muted); text-align: center;
    }
    .video-shell { background: #000; border-radius: 8px; overflow: hidden; border: 1px solid var(--border); }
    video { width: 100%; display: block; background: #000; }
    .controls {
      display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px;
    }
    .btn-group { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
    button {
      background: var(--panel-2); color: var(--text); border: 1px solid var(--border);
      border-radius: 7px; padding: 6px 11px; cursor: pointer; font-size: 13px; font-weight: 500;
    }
    button:hover { border-color: var(--accent); }
    button.active { background: #0c4a6e; border-color: var(--accent); color: #e0f2fe; }
    .mini-btn { padding: 3px 8px; font-size: 12px; }
    .mini-btn.danger { border-color: rgba(239, 68, 68, 0.5); color: #fecaca; }
    .hud {
      display: flex; flex-wrap: wrap; gap: 12px; align-items: center;
      font-variant-numeric: tabular-nums; font-size: 13px; color: var(--muted);
    }
    .hud strong { color: var(--text); }
    .chart-bar {
      display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 8px;
    }
    .chart-wrap { position: relative; width: 100%; height: 240px; user-select: none; }
    canvas#ssim-chart { width: 100%; height: 100%; display: block; cursor: crosshair; border-radius: 8px; background: #0e131d; border: 1px solid var(--border); }
    .tooltip {
      position: absolute; pointer-events: none; display: none;
      background: rgba(12, 15, 22, 0.94); border: 1px solid var(--accent); border-radius: 8px;
      padding: 6px 9px; font-size: 12px; white-space: nowrap; z-index: 5;
      box-shadow: 0 6px 20px rgba(0,0,0,0.45);
    }
    .tables { display: grid; grid-template-columns: 1fr; gap: 16px; }
    .table-scroll { overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { padding: 8px 10px; border-bottom: 1px solid var(--border); text-align: left; white-space: nowrap; }
    th { color: var(--muted); font-weight: 600; font-size: 11px; text-transform: uppercase; letter-spacing: .04em; }
    tbody tr { cursor: pointer; }
    tbody tr:hover { background: rgba(56, 189, 248, 0.08); }
    tbody tr.current { background: rgba(56, 189, 248, 0.16); outline: 1px solid rgba(56, 189, 248, 0.4); }
    .empty { text-align: center; color: var(--muted); padding: 18px; cursor: default; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-variant-numeric: tabular-nums; }
    .pill {
      display: inline-block; padding: 2px 7px; border-radius: 999px; font-weight: 700; font-size: 12px;
      font-variant-numeric: tabular-nums;
    }
    .pill.ok { background: rgba(34, 197, 94, 0.18); color: #86efac; }
    .pill.warn { background: rgba(245, 158, 11, 0.2); color: #fcd34d; }
    .pill.bad { background: rgba(239, 68, 68, 0.2); color: #fca5a5; }
    details summary { cursor: pointer; font-weight: 600; color: var(--text); padding: 4px 0; }
    .hint { color: var(--muted); font-size: 12px; }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div>
        <h1>Comparaison vidéo frame par frame — ${escapeHtml(report.runId)}</h1>
        <div class="meta">
          <span>Mode : ${escapeHtml(modeBadge)}</span>
          <span>Réf : <span class="mono">${escapeHtml(formatTimestamp(inputs.effectiveRefStartSec))} → ${escapeHtml(formatTimestamp(inputs.effectiveRefStartSec + stats.durationSec))}</span></span>
          <span>Web : <span class="mono">${escapeHtml(formatTimestamp(inputs.effectiveWebStartSec))} → ${escapeHtml(formatTimestamp(inputs.effectiveWebStartSec + stats.durationSec))}</span></span>
          <span>Généré : ${escapeHtml(report.generatedAt)}</span>
        </div>
      </div>
      <div class="hint">Raccourcis : Espace (lecture) · ← / → (±1 frame) · Maj+← / Maj+→ (±1s)</div>
    </header>

    <section class="cards">
      <div class="card">
        <span class="label">Similarité moyenne</span>
        <span class="val ${scoreClass(stats.meanPct)}">${stats.meanPct.toFixed(2)}%</span>
        <span class="sub">SSIM × 100 (1024×576)</span>
      </div>
      <div class="card">
        <span class="label">Médiane</span>
        <span class="val ${scoreClass(stats.medianPct)}">${stats.medianPct.toFixed(2)}%</span>
        <span class="sub">P95 : ${stats.p95Pct.toFixed(2)}%</span>
      </div>
      <div class="card">
        <span class="label">P5 (5e percentile)</span>
        <span class="val ${scoreClass(stats.p5Pct)}">${stats.p5Pct.toFixed(2)}%</span>
        <span class="sub">Max : ${stats.maxPct.toFixed(2)}%</span>
      </div>
      <div class="card">
        <span class="label">Min</span>
        <span class="val ${scoreClass(stats.minPct)}">${stats.minPct.toFixed(2)}%</span>
        <span class="sub">PSNR moy : ${stats.meanPsnrDb !== null ? `${stats.meanPsnrDb.toFixed(2)} dB` : "∞ dB"}</span>
      </div>
      <div class="card">
        <span class="label">Frames &lt; ${stats.thresholdPct}%</span>
        <span class="val ${stats.belowThresholdCount > 0 ? "bad" : "ok"}">${stats.belowThresholdCount}</span>
        <span class="sub">${stats.belowThresholdPct.toFixed(2)}% · ${clusters.length} plage(s)</span>
      </div>
      <div class="card">
        <span class="label">Offset appliqué</span>
        <span class="val mono" style="font-size:19px">${escapeHtml(formatSignedOffset(alignment.appliedOffsetSec))}</span>
        <span class="sub">${alignment.autoOffset ? "Recalage auto RGB" : "Manuel"}</span>
      </div>
      <div class="card">
        <span class="label">Cadence</span>
        <span class="val mono" style="font-size:19px">${stats.fps} fps</span>
        <span class="sub">${stats.frameCount} frames · ${stats.durationSec.toFixed(2)}s</span>
      </div>
    </section>

    <section class="panel">
      ${hasVideo ? `<div class="panel-headers">
        <span>Original (Référence)</span>
        <span>Différence (×3)${isClipMode ? ' <strong id="clip-label">(Mini-clip #1)</strong>' : ""}</span>
        <span>Web (mahoyo-web)</span>
      </div>
      <div class="video-shell">
        <video id="cmp-video" src="${escapeHtml(initialVideoSrc!)}" preload="auto" playsinline></video>
      </div>` : `<div class="hint">Mode <code>--metrics-only</code> sans vidéo : cliquez sur la courbe ou les tableaux pour inspecter chaque frame.</div>`}
      <div class="controls">
        <div class="btn-group">
          ${hasVideo ? `<button type="button" id="btn-play">▶ Lecture</button>` : ""}
          <button type="button" id="btn-back-1s">−1s</button>
          <button type="button" id="btn-back-1f">−1 frame</button>
          <button type="button" id="btn-fwd-1f">+1 frame</button>
          <button type="button" id="btn-fwd-1s">+1s</button>
        </div>
        ${hasVideo ? `<div class="btn-group" id="speed-group">
          <span class="hint">Vitesse :</span>
          <button type="button" data-speed="0.25">0.25x</button>
          <button type="button" data-speed="0.5">0.5x</button>
          <button type="button" data-speed="1" class="active">1x</button>
        </div>` : ""}
        <div class="hud" id="frame-hud">
          <span>Frame <strong id="hud-frame">1 / ${stats.frameCount}</strong></span>
          <span>Vidéo <strong class="mono" id="hud-time">00:00.000</strong></span>
          <span>Réf <strong class="mono" id="hud-ref">${escapeHtml(formatTimestamp(inputs.effectiveRefStartSec))}</strong></span>
          <span>Web <strong class="mono" id="hud-web">${escapeHtml(formatTimestamp(inputs.effectiveWebStartSec))}</strong></span>
          <span id="hud-sim" class="pill ok">—</span>
          <span>PSNR <strong class="mono" id="hud-psnr">—</strong></span>
        </div>
      </div>
    </section>

    <section class="panel">
      <div class="chart-bar">
        <strong>Courbe de similarité SSIM (%) frame par frame</strong>
        <div class="btn-group">
          <span class="hint">Cliquer ou glisser sur la courbe pour naviguer</span>
          <button type="button" id="btn-zoom-y">Zoom Y : 0–100%</button>
        </div>
      </div>
      <div class="chart-wrap">
        <canvas id="ssim-chart"></canvas>
        <div class="tooltip" id="chart-tooltip"></div>
      </div>
    </section>

    <section class="tables">
      ${v2HtmlSection}
      <div class="panel">
        <strong>Pires intervalles de divergence (&lt; ${stats.thresholdPct}%, triés du pire au moins pire)</strong>
        <div class="table-scroll">
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>Plage vidéo</th>
                <th>Plage référence</th>
                <th>Durée</th>
                <th>Min</th>
                <th>Moy</th>
                <th>Navigation</th>
              </tr>
            </thead>
            <tbody id="clusters-body">
              ${clusterRows}
            </tbody>
          </table>
        </div>
      </div>

      <div class="panel">
        <details>
          <summary>Top 20 des pires frames individuelles</summary>
          <div class="table-scroll" style="margin-top:10px">
            <table>
              <thead>
                <tr>
                  <th>Rang</th>
                  <th>Frame</th>
                  <th>Temps vidéo</th>
                  <th>Temps référence</th>
                  <th>Similarité</th>
                  <th>PSNR</th>
                </tr>
              </thead>
              <tbody id="worst-frames-body">
                ${worstFrameRows}
              </tbody>
            </table>
          </div>
        </details>
      </div>
    </section>
  </div>

  <script id="report-data" type="application/json">${embedded}</script>
  <script>
    (function () {
      const data = JSON.parse(document.getElementById("report-data").textContent || "{}");
      const fps = Number(data.fps) || 30;
      const thresholdPct = Number(data.thresholdPct) || 90;
      const frames = Array.isArray(data.frames) ? data.frames : [];
      const clusters = Array.isArray(data.clusters) ? data.clusters : [];
      const video = document.getElementById("cmp-video");
      const clipLabel = document.getElementById("clip-label");
      const hasFullVideo = Boolean(data.hasFullVideo);
      let activeClipStartSec = Number(data.initialClipStartSec) || 0;
      const canvas = document.getElementById("ssim-chart");
      const ctx = canvas.getContext("2d");
      const tooltip = document.getElementById("chart-tooltip");
      const btnPlay = document.getElementById("btn-play");
      const btnZoomY = document.getElementById("btn-zoom-y");
      const hudFrame = document.getElementById("hud-frame");
      const hudTime = document.getElementById("hud-time");
      const hudRef = document.getElementById("hud-ref");
      const hudWeb = document.getElementById("hud-web");
      const hudSim = document.getElementById("hud-sim");
      const hudPsnr = document.getElementById("hud-psnr");
      const clusterRows = Array.from(document.querySelectorAll("#clusters-body tr.cluster-row"));

      let zoomAutoY = false;
      let hoverIdx = -1;
      let dragging = false;
      let currentIdx = 0;

      const PAD = { left: 48, right: 16, top: 14, bottom: 28 };

      function fmtTs(sec) {
        const safe = Number.isFinite(sec) && sec > 0 ? sec : 0;
        const totalMs = Math.round(safe * 1000);
        const ms = totalMs % 1000;
        const totalSec = Math.floor(totalMs / 1000);
        const s = totalSec % 60;
        const totalMin = Math.floor(totalSec / 60);
        const m = totalMin % 60;
        const h = Math.floor(totalMin / 60);
        const mm = String(h > 0 ? m : totalMin).padStart(2, "0");
        const ss = String(s).padStart(2, "0");
        const base = h > 0 ? String(h).padStart(2, "0") + ":" + mm + ":" + ss : mm + ":" + ss;
        return base + "." + String(ms).padStart(3, "0");
      }

      function pillClass(pct) {
        if (pct >= thresholdPct) return "pill ok";
        if (pct >= thresholdPct - 10) return "pill warn";
        return "pill bad";
      }

      function idxFromTime(t) {
        if (!frames.length) return 0;
        const i = Math.round(t * fps);
        return Math.max(0, Math.min(frames.length - 1, i));
      }

      function seekToFrameIndex(idx, pause) {
        if (!frames.length) return;
        const clamped = Math.max(0, Math.min(frames.length - 1, idx));
        if (video) {
          if (pause && !video.paused) video.pause();
          const absTime = (clamped + 0.15) / fps;
          const targetTime = Math.max(0, hasFullVideo ? absTime : absTime - activeClipStartSec);
          video.currentTime = Math.min(Number.isFinite(video.duration) ? video.duration : targetTime, targetTime);
        }
        currentIdx = clamped;
        updateHud(clamped);
        drawChart();
      }

      function loadClusterClip(clipFile, startSec, labelText, seekIdx) {
        if (!video || !clipFile) return;
        activeClipStartSec = Math.max(0, startSec - 0.5);
        if (clipLabel) clipLabel.textContent = "(" + labelText + ")";
        if (video.getAttribute("src") !== clipFile) {
          video.setAttribute("src", clipFile);
          video.addEventListener("loadedmetadata", () => seekToFrameIndex(seekIdx, true), { once: true });
          video.load();
        } else {
          seekToFrameIndex(seekIdx, true);
        }
      }

      function updateHud(idx) {
        const f = frames[idx];
        if (!f) return;
        hudFrame.textContent = f[0] + " / " + frames.length;
        hudTime.textContent = fmtTs(f[1]);
        hudRef.textContent = fmtTs(f[2]);
        hudWeb.textContent = fmtTs(f[3]);
        hudSim.textContent = f[4].toFixed(2) + "%";
        hudSim.className = pillClass(f[4]);
        hudPsnr.textContent = f[5] !== null ? f[5].toFixed(2) + " dB" : "∞ dB";

        const frameNo = f[0];
        for (const row of clusterRows) {
          const s = Number(row.dataset.startFrame);
          const e = Number(row.dataset.endFrame);
          row.classList.toggle("current", frameNo >= s && frameNo <= e);
        }
      }

      function yBounds() {
        if (!zoomAutoY || !frames.length) return { minY: 0, maxY: 100 };
        let minV = 100;
        for (let i = 0; i < frames.length; i++) {
          if (frames[i][4] < minV) minV = frames[i][4];
        }
        const floor = Math.max(0, Math.floor((Math.min(minV, thresholdPct) - 5) / 5) * 5);
        return { minY: floor, maxY: 100 };
      }

      function drawChart() {
        const rect = canvas.getBoundingClientRect();
        const w = Math.max(200, Math.floor(rect.width));
        const h = Math.max(120, Math.floor(rect.height));
        const dpr = window.devicePixelRatio || 1;
        if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
          canvas.width = Math.floor(w * dpr);
          canvas.height = Math.floor(h * dpr);
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, w, h);

        const plotW = w - PAD.left - PAD.right;
        const plotH = h - PAD.top - PAD.bottom;
        const { minY, maxY } = yBounds();
        const spanY = Math.max(1, maxY - minY);
        const xOf = (idx) => PAD.left + (frames.length <= 1 ? 0 : (idx / (frames.length - 1)) * plotW);
        const yOf = (val) => PAD.top + (1 - (Math.max(minY, Math.min(maxY, val)) - minY) / spanY) * plotH;

        // Grille Y
        ctx.strokeStyle = "#1f2937";
        ctx.lineWidth = 1;
        ctx.fillStyle = "#93a1b8";
        ctx.font = "11px ui-monospace, monospace";
        ctx.textAlign = "right";
        ctx.textBaseline = "middle";
        const steps = 4;
        for (let s = 0; s <= steps; s++) {
          const val = minY + (spanY * s) / steps;
          const y = yOf(val);
          ctx.beginPath();
          ctx.moveTo(PAD.left, y);
          ctx.lineTo(w - PAD.right, y);
          ctx.stroke();
          ctx.fillText(val.toFixed(0) + "%", PAD.left - 6, y);
        }

        // Zones de divergence sous le seuil
        ctx.fillStyle = "rgba(239, 68, 68, 0.14)";
        for (const c of clusters) {
          const x1 = xOf(Math.max(0, c.startFrame - 1));
          const x2 = xOf(Math.min(frames.length - 1, c.endFrame - 1));
          ctx.fillRect(x1, PAD.top, Math.max(2, x2 - x1), plotH);
        }

        // Ligne de seuil rouge
        if (thresholdPct >= minY && thresholdPct <= maxY) {
          const ty = yOf(thresholdPct);
          ctx.save();
          ctx.strokeStyle = "#ef4444";
          ctx.lineWidth = 1.5;
          ctx.setLineDash([6, 4]);
          ctx.beginPath();
          ctx.moveTo(PAD.left, ty);
          ctx.lineTo(w - PAD.right, ty);
          ctx.stroke();
          ctx.restore();
          ctx.fillStyle = "#fca5a5";
          ctx.textAlign = "left";
          ctx.fillText("Seuil " + thresholdPct + "%", PAD.left + 6, Math.max(PAD.top + 8, ty - 8));
        }

        // Courbe SSIM
        if (frames.length > 0) {
          ctx.strokeStyle = "#38bdf8";
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          for (let i = 0; i < frames.length; i++) {
            const x = xOf(i);
            const y = yOf(frames[i][4]);
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.stroke();

          // Remplissage léger sous la courbe
          ctx.lineTo(xOf(frames.length - 1), PAD.top + plotH);
          ctx.lineTo(xOf(0), PAD.top + plotH);
          ctx.closePath();
          ctx.fillStyle = "rgba(56, 189, 248, 0.08)";
          ctx.fill();
        }

        // Graduations X
        ctx.fillStyle = "#93a1b8";
        ctx.textAlign = "center";
        ctx.textBaseline = "top";
        const xTicks = Math.min(8, Math.max(2, Math.floor(plotW / 110)));
        for (let t = 0; t <= xTicks; t++) {
          const idx = Math.round((t / xTicks) * Math.max(0, frames.length - 1));
          const f = frames[idx];
          if (!f) continue;
          const x = xOf(idx);
          ctx.fillText(fmtTs(f[1]).slice(0, 8), x, PAD.top + plotH + 8);
        }

        // Curseur de survol
        if (hoverIdx >= 0 && hoverIdx < frames.length) {
          const hx = xOf(hoverIdx);
          ctx.strokeStyle = "rgba(148, 163, 184, 0.55)";
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(hx, PAD.top);
          ctx.lineTo(hx, PAD.top + plotH);
          ctx.stroke();
        }

        // Curseur de lecture synchronisé
        if (frames.length > 0) {
          const px = xOf(currentIdx);
          const py = yOf(frames[currentIdx][4]);
          ctx.strokeStyle = "#f8fafc";
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(px, PAD.top);
          ctx.lineTo(px, PAD.top + plotH);
          ctx.stroke();

          ctx.fillStyle = frames[currentIdx][4] < thresholdPct ? "#ef4444" : "#38bdf8";
          ctx.beginPath();
          ctx.arc(px, py, 4.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = "#0c0f16";
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }
      }

      function indexFromClientX(clientX) {
        const rect = canvas.getBoundingClientRect();
        const plotW = Math.max(1, rect.width - PAD.left - PAD.right);
        const ratio = Math.max(0, Math.min(1, (clientX - rect.left - PAD.left) / plotW));
        return Math.round(ratio * Math.max(0, frames.length - 1));
      }

      function showTooltip(clientX, idx) {
        const f = frames[idx];
        if (!f) { tooltip.style.display = "none"; return; }
        const rect = canvas.getBoundingClientRect();
        tooltip.innerHTML =
          "<strong>Frame #" + f[0] + "</strong> · " + f[4].toFixed(2) + "% (" +
          (f[5] !== null ? f[5].toFixed(2) + " dB" : "∞ dB") + ")<br>" +
          "Vidéo " + fmtTs(f[1]) + " · Réf " + fmtTs(f[2]);
        tooltip.style.display = "block";
        const left = Math.min(rect.width - tooltip.offsetWidth - 8, Math.max(8, clientX - rect.left + 12));
        tooltip.style.left = left + "px";
        tooltip.style.top = "12px";
      }

      canvas.addEventListener("pointerdown", (e) => {
        dragging = true;
        canvas.setPointerCapture(e.pointerId);
        const idx = indexFromClientX(e.clientX);
        hoverIdx = idx;
        seekToFrameIndex(idx, true);
        showTooltip(e.clientX, idx);
      });
      canvas.addEventListener("pointermove", (e) => {
        const idx = indexFromClientX(e.clientX);
        hoverIdx = idx;
        if (dragging) seekToFrameIndex(idx, true);
        else drawChart();
        showTooltip(e.clientX, idx);
      });
      canvas.addEventListener("pointerup", () => { dragging = false; });
      canvas.addEventListener("pointerleave", () => {
        dragging = false;
        hoverIdx = -1;
        tooltip.style.display = "none";
        drawChart();
      });

      function syncFromVideo() {
        if (!video) return;
        const idx = idxFromTime((video.currentTime || 0) + (hasFullVideo ? 0 : activeClipStartSec));
        if (idx !== currentIdx) {
          currentIdx = idx;
          updateHud(idx);
          drawChart();
        }
      }

      let rafId = 0;
      function tick() {
        if (!video) return;
        syncFromVideo();
        if (!video.paused && !video.ended) {
          rafId = requestAnimationFrame(tick);
        }
      }

      if (video && btnPlay) {
        video.addEventListener("play", () => {
          btnPlay.textContent = "⏸ Pause";
          cancelAnimationFrame(rafId);
          rafId = requestAnimationFrame(tick);
        });
        video.addEventListener("pause", () => {
          btnPlay.textContent = "▶ Lecture";
          cancelAnimationFrame(rafId);
          syncFromVideo();
        });
        video.addEventListener("ended", () => {
          btnPlay.textContent = "▶ Lecture";
          cancelAnimationFrame(rafId);
          syncFromVideo();
        });
        video.addEventListener("timeupdate", syncFromVideo);
        video.addEventListener("seeked", syncFromVideo);

        btnPlay.addEventListener("click", () => {
          if (video.paused) void video.play();
          else video.pause();
        });
      }
      document.getElementById("btn-back-1f").addEventListener("click", () => seekToFrameIndex(currentIdx - 1, true));
      document.getElementById("btn-fwd-1f").addEventListener("click", () => seekToFrameIndex(currentIdx + 1, true));
      document.getElementById("btn-back-1s").addEventListener("click", () => seekToFrameIndex(currentIdx - Math.round(fps), true));
      document.getElementById("btn-fwd-1s").addEventListener("click", () => seekToFrameIndex(currentIdx + Math.round(fps), true));

      document.querySelectorAll("#speed-group button[data-speed]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const speed = Number(btn.dataset.speed) || 1;
          if (video) video.playbackRate = speed;
          document.querySelectorAll("#speed-group button[data-speed]").forEach((b) => b.classList.toggle("active", b === btn));
        });
      });

      btnZoomY.addEventListener("click", () => {
        zoomAutoY = !zoomAutoY;
        btnZoomY.textContent = zoomAutoY ? "Zoom Y : Auto (min–100%)" : "Zoom Y : 0–100%";
        btnZoomY.classList.toggle("active", zoomAutoY);
        drawChart();
      });

      document.getElementById("clusters-body").addEventListener("click", (e) => {
        const target = e.target;
        if (target instanceof HTMLElement) {
          const row = target.closest("tr.cluster-row");
          const seekBtn = target.closest("[data-seek-frame]");
          const frameNum = seekBtn instanceof HTMLElement
            ? Number(seekBtn.dataset.seekFrame)
            : row instanceof HTMLElement
              ? Number(row.dataset.startFrame)
              : NaN;
          if (!Number.isFinite(frameNum)) return;
          const clipFile = (seekBtn instanceof HTMLElement && seekBtn.dataset.clipFile) || (row instanceof HTMLElement && row.dataset.clipFile) || "";
          if (!hasFullVideo && clipFile && row instanceof HTMLElement) {
            loadClusterClip(clipFile, Number(row.dataset.jumpSec) || 0, "Mini-clip " + (row.cells[0]?.textContent || ""), frameNum - 1);
          } else {
            seekToFrameIndex(frameNum - 1, true);
          }
          if (video) video.scrollIntoView({ behavior: "smooth", block: "center" });
        }
      });

      document.getElementById("worst-frames-body").addEventListener("click", (e) => {
        const target = e.target;
        if (target instanceof HTMLElement) {
          const row = target.closest("tr.frame-row");
          if (row instanceof HTMLElement) {
            seekToFrameIndex(Number(row.dataset.jumpFrame) - 1, true);
            if (video) video.scrollIntoView({ behavior: "smooth", block: "center" });
          }
        }
      });

      window.addEventListener("keydown", (e) => {
        if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
        if (e.code === "Space" && video) {
          e.preventDefault();
          if (video.paused) void video.play();
          else video.pause();
        } else if (e.key === "ArrowLeft") {
          e.preventDefault();
          seekToFrameIndex(currentIdx - (e.shiftKey ? Math.round(fps) : 1), true);
        } else if (e.key === "ArrowRight") {
          e.preventDefault();
          seekToFrameIndex(currentIdx + (e.shiftKey ? Math.round(fps) : 1), true);
        }
      });

      window.addEventListener("resize", drawChart);
      updateHud(0);
      drawChart();
    })();
  </script>
</body>
</html>
`;
}
