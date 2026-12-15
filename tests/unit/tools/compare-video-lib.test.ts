import { describe, it, expect } from "vitest";
import {
  buildFrameMetrics,
  buildVideoCompareHtml,
  computeComparisonStats,
  detectDivergenceClusters,
  escapeFfmpegFilterPath,
  findBestOffset,
  formatCliSummary,
  formatSignedOffset,
  formatTimestamp,
  frameRgbSimilarity,
  makeRunId,
  mergeChunkFrameMetrics,
  parseCompareVideoArgs,
  parsePsnrStats,
  parseSsimStats,
  parseTimestamp,
  percentile,
  planChunks,
  resolveEffectiveStarts,
  summarizeV2Samples,
  type V2SampleMetric,
  type VideoCompareReport,
} from "../../../tools/compare-video-lib.js";

describe("compare-video-lib — timestamps", () => {
  it("parse les secondes brutes, MM:SS, MM:SS.ms et HH:MM:SS.ms", () => {
    expect(parseTimestamp("0")).toBe(0);
    expect(parseTimestamp("42.5")).toBe(42.5);
    expect(parseTimestamp("38:47")).toBe(38 * 60 + 47);
    expect(parseTimestamp("38:47.250")).toBeCloseTo(2327.25, 6);
    expect(parseTimestamp("1:02:03.5")).toBeCloseTo(3723.5, 6);
    expect(parseTimestamp("00:00:12")).toBe(12);
  });

  it("rejette les timestamps invalides ou négatifs", () => {
    expect(() => parseTimestamp("")).toThrow();
    expect(() => parseTimestamp("-5")).toThrow();
    expect(() => parseTimestamp("12:60")).toThrow();
    expect(() => parseTimestamp("1:65:00")).toThrow();
    expect(() => parseTimestamp("1:2:3:4")).toThrow();
    expect(() => parseTimestamp("abc")).toThrow();
  });

  it("formate les durées en MM:SS.mmm et HH:MM:SS.mmm", () => {
    expect(formatTimestamp(0)).toBe("00:00.000");
    expect(formatTimestamp(2327.25)).toBe("38:47.250");
    expect(formatTimestamp(3723.5)).toBe("01:02:03.500");
    expect(formatTimestamp(65, false)).toBe("01:05");
    expect(formatSignedOffset(0)).toBe("0.000s");
    expect(formatSignedOffset(0.35)).toBe("+0.350s");
    expect(formatSignedOffset(-1.2)).toBe("-1.200s");
  });
});

describe("compare-video-lib — parseCompareVideoArgs", () => {
  it("parse le mode 2 vidéos manuelles avec défauts cohérents", () => {
    const cli = parseCompareVideoArgs([
      "--ref-video",
      "/tmp/ref.webm",
      "--web-video",
      "/tmp/web.mp4",
      "--ref-start",
      "37:50",
      "--ref-end",
      "39:10",
    ]);
    expect(cli.mode).toBe("manual");
    expect(cli.refVideo).toBe("/tmp/ref.webm");
    expect(cli.webVideo).toBe("/tmp/web.mp4");
    expect(cli.refStartSec).toBe(2270);
    expect(cli.refEndSec).toBe(2350);
    expect(cli.fps).toBe(30);
    expect(cli.thresholdPct).toBe(90);
    expect(cli.autoOffset).toBe(false);
  });

  it("parse le mode Playwright et active auto-offset par défaut", () => {
    const cli = parseCompareVideoArgs([
      "--script",
      "demo-scene.ks",
      "--from-page",
      "69",
      "--to-page",
      "71",
      "--duration",
      "20",
      "--ref-video",
      "/tmp/ref.webm",
      "--ref-start",
      "38:47",
      "--ref-end",
      "39:03",
      "--lang",
      "en",
      "--url",
      "http://localhost:5173",
    ]);
    expect(cli.mode).toBe("playwright");
    expect(cli.script).toBe("demo-scene.ks");
    expect(cli.fromPage).toBe(69);
    expect(cli.toPage).toBe(71);
    expect(cli.durationSec).toBe(20);
    expect(cli.lang).toBe("en");
    expect(cli.url).toBe("http://localhost:5173");
    expect(cli.autoOffset).toBe(true);
  });

  it("désactive auto-offset si --offset explicite ou --no-auto-offset", () => {
    const explicit = parseCompareVideoArgs([
      "--script",
      "demo.ks",
      "--ref-video",
      "/tmp/ref.webm",
      "--offset",
      "-0.4",
    ]);
    expect(explicit.offsetSec).toBe(-0.4);
    expect(explicit.offsetExplicit).toBe(true);
    expect(explicit.autoOffset).toBe(false);

    const both = parseCompareVideoArgs([
      "--script",
      "demo.ks",
      "--ref-video",
      "/tmp/ref.webm",
      "--offset",
      "0.5",
      "--auto-offset",
    ]);
    expect(both.autoOffset).toBe(true);
    expect(both.offsetSec).toBe(0.5);

    const manualAuto = parseCompareVideoArgs([
      "--ref-video",
      "/tmp/ref.webm",
      "--web-video",
      "/tmp/web.webm",
      "--auto-offset",
    ]);
    expect(manualAuto.autoOffset).toBe(true);
  });

  it("valide les combinaisons invalides et gère --help", () => {
    expect(parseCompareVideoArgs(["--help"]).help).toBe(true);
    expect(() => parseCompareVideoArgs([])).toThrow(/--ref-video/);
    expect(() => parseCompareVideoArgs(["--ref-video", "a.mp4"])).toThrow(/--web-video/);
    expect(() =>
      parseCompareVideoArgs(["--ref-video", "a.mp4", "--web-video", "b.mp4", "--script", "s.ks"]),
    ).toThrow(/pas les deux/);
    expect(() =>
      parseCompareVideoArgs([
        "--ref-video",
        "a.mp4",
        "--web-video",
        "b.mp4",
        "--ref-start",
        "10:00",
        "--ref-end",
        "09:00",
      ]),
    ).toThrow(/--ref-end/);
    expect(() =>
      parseCompareVideoArgs(["--ref-video", "a.mp4", "--script", "s.ks", "--from-page", "10", "--to-page", "5"]),
    ).toThrow(/--to-page/);
  });
});

describe("compare-video-lib — parsing ffmpeg SSIM / PSNR", () => {
  it("parse les logs SSIM RGB et YUV y compris inf", () => {
    const ssimLog = [
      "n:1 R:1.000000 G:1.000000 B:1.000000 All:1.000000 (inf)",
      "n:2 R:0.912000 G:0.920000 B:0.905000 All:0.912333 (10.571590)",
      "n:3 Y:0.850000 U:0.910000 V:0.920000 All:0.871200 (8.901200)",
      "",
    ].join("\n");

    const parsed = parseSsimStats(ssimLog);
    expect(parsed).toHaveLength(3);
    expect(parsed[0]).toEqual({ frame: 1, all: 1, r: 1, g: 1, b: 1, db: null });
    expect(parsed[1]?.all).toBeCloseTo(0.912333, 6);
    expect(parsed[1]?.db).toBeCloseTo(10.57159, 5);
    expect(parsed[2]?.y).toBeCloseTo(0.85, 6);
    expect(parsed[2]?.all).toBeCloseTo(0.8712, 6);
  });

  it("parse les logs PSNR avec inf et valeurs finies", () => {
    const psnrLog = [
      "n:1 mse_avg:0.00 mse_r:0.00 mse_g:0.00 mse_b:0.00 psnr_avg:inf psnr_r:inf psnr_g:inf psnr_b:inf ",
      "n:2 mse_avg:14.25 mse_r:15.00 mse_g:13.00 mse_b:14.75 psnr_avg:36.59 psnr_r:36.37 psnr_g:36.99 psnr_b:36.44",
    ].join("\n");

    const parsed = parsePsnrStats(psnrLog);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toEqual({ frame: 1, mseAvg: 0, psnrAvg: null });
    expect(parsed[1]).toEqual({ frame: 2, mseAvg: 14.25, psnrAvg: 36.59 });
  });

  it("échappe correctement les chemins de filtres ffmpeg", () => {
    expect(escapeFfmpegFilterPath("/tmp/a:b'c\\d.log")).toBe("/tmp/a\\:b\\'c\\\\d.log");
  });
});

describe("compare-video-lib — métriques, stats et clusters de divergence", () => {
  it("calcule les percentiles, statistiques agrégées et clusters triés du pire au moins pire", () => {
    expect(percentile([10, 20, 30, 40, 50], 50)).toBe(30);
    expect(percentile([10, 20, 30, 40, 50], 0)).toBe(10);
    expect(percentile([10, 20, 30, 40, 50], 100)).toBe(50);

    const ssimEntries = [
      { frame: 1, all: 0.98, db: 17 },
      { frame: 2, all: 0.88, db: 9.2 }, // cluster A (min 85%)
      { frame: 3, all: 0.85, db: 8.2 },
      { frame: 4, all: 0.95, db: 13 },
      { frame: 5, all: 0.72, db: 5.5 }, // cluster B (pire : min 64%)
      { frame: 6, all: 0.64, db: 4.4 },
      { frame: 7, all: 0.78, db: 6.6 },
      { frame: 8, all: 1.0, db: null },
    ];
    const psnrEntries = [
      { frame: 1, mseAvg: 1, psnrAvg: 48 },
      { frame: 2, mseAvg: 10, psnrAvg: 38 },
      { frame: 3, mseAvg: 12, psnrAvg: 37 },
      { frame: 4, mseAvg: 2, psnrAvg: 45 },
      { frame: 5, mseAvg: 40, psnrAvg: 32 },
      { frame: 6, mseAvg: 60, psnrAvg: 30 },
      { frame: 7, mseAvg: 25, psnrAvg: 34 },
      { frame: 8, mseAvg: 0, psnrAvg: null },
    ];

    const frames = buildFrameMetrics(ssimEntries, psnrEntries, {
      fps: 10,
      refStartSec: 100,
      webStartSec: 2,
    });
    expect(frames).toHaveLength(8);
    expect(frames[0]?.refTimeSec).toBe(100);
    expect(frames[1]?.timeSec).toBe(0.1);
    expect(frames[1]?.refTimeSec).toBe(100.1);
    expect(frames[1]?.webTimeSec).toBe(2.1);
    expect(frames[7]?.psnrDb).toBeNull();

    const stats = computeComparisonStats(frames, 90, 10);
    expect(stats.frameCount).toBe(8);
    expect(stats.minPct).toBe(64);
    expect(stats.maxPct).toBe(100);
    expect(stats.belowThresholdCount).toBe(5);
    expect(stats.belowThresholdPct).toBe(62.5);
    expect(stats.psnrInfCount).toBe(1);
    expect(stats.minPsnrDb).toBe(30);
    expect(stats.meanPsnrDb).toBeCloseTo((48 + 38 + 37 + 45 + 32 + 30 + 34) / 7, 1);

    const clusters = detectDivergenceClusters(frames, 90, 10);
    expect(clusters).toHaveLength(2);
    // Le pire cluster (min 64%) est en premier
    expect(clusters[0]?.id).toBe(1);
    expect(clusters[0]?.startFrame).toBe(5);
    expect(clusters[0]?.endFrame).toBe(7);
    expect(clusters[0]?.worstFrame).toBe(6);
    expect(clusters[0]?.minPct).toBe(64);
    expect(clusters[0]?.frameCount).toBe(3);
    expect(clusters[0]?.durationSec).toBe(0.3);
    // Second cluster (min 85%)
    expect(clusters[1]?.id).toBe(2);
    expect(clusters[1]?.startFrame).toBe(2);
    expect(clusters[1]?.endFrame).toBe(3);
    expect(clusters[1]?.worstFrame).toBe(3);
    expect(clusters[1]?.minPct).toBe(85);
  });
});

describe("compare-video-lib — recherche d'offset RGB", () => {
  function solidFrame(r: number, g: number, b: number, pixels = 16): Uint8Array {
    const buf = new Uint8Array(pixels * 3);
    for (let i = 0; i < pixels; i++) {
      buf[i * 3] = r;
      buf[i * 3 + 1] = g;
      buf[i * 3 + 2] = b;
    }
    return buf;
  }

  it("calcule la similarité RGB normalisée", () => {
    const black = solidFrame(0, 0, 0);
    const white = solidFrame(255, 255, 255);
    expect(frameRgbSimilarity(black, black)).toBe(1);
    expect(frameRgbSimilarity(black, white)).toBe(0);
  });

  it("trouve le décalage temporel exact d'une séquence animée décalée de +0.5s", () => {
    // Séquence synthétique à 10 fps (0.1s par frame) : palette distincte par instant
    const sampleFps = 10;
    const refBaseOffsetSec = -2.0; // refFrames[0] = refStart - 2.0s (k=20 correspond à offset=0)
    // Vérité terrain : web(t) = ref(refStart + 0.5s + t), soit décalage +0.5s (k=25)
    const refFrames: Uint8Array[] = [];
    for (let i = 0; i < 60; i++) {
      const val = (i * 19) % 255;
      refFrames.push(solidFrame(val, (val * 3) % 255, (255 - val) % 255));
    }
    const webFrames = refFrames.slice(25, 45);

    const res = findBestOffset(refFrames, webFrames, {
      sampleFps,
      refBaseOffsetSec,
      minOffsetSec: -2.0,
      maxOffsetSec: 2.0,
    });
    expect(res.offsetSec).toBeCloseTo(0.5, 4);
    expect(res.bestScore).toBe(1);
    expect(res.improvement).toBeGreaterThan(0);
    expect(res.testedLags).toBeGreaterThan(20);
  });

  it("gère proprement les décalages négatifs qui passeraient sous 0s", () => {
    expect(resolveEffectiveStarts(10, 0, -1.5)).toEqual({
      refStartSec: 8.5,
      webStartSec: 0,
      appliedOffsetSec: -1.5,
    });
    expect(resolveEffectiveStarts(0.5, 1.0, -1.5)).toEqual({
      refStartSec: 0,
      webStartSec: 2.0,
      appliedOffsetSec: -1.5,
    });
  });
});

describe("compare-video-lib — génération rapport HTML et résumé CLI", () => {
  it("produit un rapport HTML autonome et un résumé CLI complet", () => {
    const frames = buildFrameMetrics(
      [
        { frame: 1, all: 0.96, db: 14 },
        { frame: 2, all: 0.82, db: 7.4 },
        { frame: 3, all: 0.94, db: 12 },
      ],
      [
        { frame: 1, mseAvg: 2, psnrAvg: 45 },
        { frame: 2, mseAvg: 30, psnrAvg: 33.4 },
        { frame: 3, mseAvg: 3, psnrAvg: 43.3 },
      ],
      { fps: 30, refStartSec: 2327, webStartSec: 0 },
    );
    const stats = computeComparisonStats(frames, 90, 30);
    const clusters = detectDivergenceClusters(frames, 90, 30);

    const report: VideoCompareReport = {
      version: 1,
      generatedAt: "2026-12-15T08:00:00.000Z",
      runId: makeRunId("demo-clip", new Date(2026, 11, 15, 8, 5, 9)),
      mode: "manual",
      inputs: {
        refVideo: "/tmp/ref.webm",
        webVideo: "/tmp/web.mp4",
        script: null,
        fromPage: null,
        toPage: null,
        lang: null,
        requestedRefStartSec: 2327,
        requestedRefEndSec: 2343,
        requestedWebStartSec: 0,
        requestedWebEndSec: null,
        effectiveRefStartSec: 2327,
        effectiveWebStartSec: 0,
        compareDurationSec: 0.1,
      },
      alignment: {
        autoOffset: false,
        requestedOffsetSec: 0,
        appliedOffsetSec: 0,
        searchResult: null,
      },
      stats,
      clusters,
      frames,
    };

    expect(report.runId).toBe("2026-12-15_08-05-09_demo-clip");

    const html = buildVideoCompareHtml(report);
    expect(html).toContain("<!doctype html>");
    expect(html).toContain('src="comparison.mp4"');
    expect(html).toContain('id="ssim-chart"');
    expect(html).toContain('data-speed="0.25"');
    expect(html).toContain('data-speed="0.5"');
    expect(html).toContain('id="btn-fwd-1f"');
    expect(html).toContain('id="btn-back-1f"');
    expect(html).toContain("82.00%");
    expect(html).not.toMatch(/https?:\/\/cdn/i);

    const summary = formatCliSummary(report, {
      outDir: "/tmp/out",
      htmlPath: "/tmp/out/report.html",
      jsonPath: "/tmp/out/summary.json",
      videoPath: "/tmp/out/comparison.mp4",
    });
    expect(summary).toContain("Similarité");
    expect(summary).toContain("Top 5 des pires plages");
    expect(summary).toContain("/tmp/out/report.html");
  });

  it("planifie les tronçons parallèles et fusionne les métriques multi-workers", () => {
    expect(planChunks(15, 4, { fps: 30, minChunkSec: 10 })).toEqual([
      { index: 0, startOffsetSec: 0, durationSec: 15 },
    ]);

    const chunks = planChunks(60, 4, { fps: 30, minChunkSec: 10 });
    expect(chunks).toHaveLength(4);
    expect(chunks.map((c) => c.startOffsetSec)).toEqual([0, 15, 30, 45]);
    expect(chunks.reduce((sum, c) => sum + c.durationSec, 0)).toBeCloseTo(60, 4);

    const c0 = buildFrameMetrics(
      [{ frame: 1, all: 0.95, db: 13 }, { frame: 2, all: 0.9, db: 10 }],
      [{ frame: 1, mseAvg: 2, psnrAvg: 45 }, { frame: 2, mseAvg: 5, psnrAvg: 41 }],
      { fps: 10, refStartSec: 10, webStartSec: 0 },
    );
    const c1 = buildFrameMetrics(
      [{ frame: 1, all: 0.8, db: 7 }],
      [{ frame: 1, mseAvg: 15, psnrAvg: 36 }],
      { fps: 10, refStartSec: 10.2, webStartSec: 0.2 },
    );
    const merged = mergeChunkFrameMetrics([c0, c1], { fps: 10, refStartSec: 10, webStartSec: 0 });
    expect(merged.map((f) => f.frame)).toEqual([1, 2, 3]);
    expect(merged[2]?.timeSec).toBe(0.2);
    expect(merged[2]?.refTimeSec).toBe(10.2);
    expect(merged[2]?.similarityPct).toBe(80);
  });

  it("parse les options d'optimisation (--workers, --metrics-only, --pixel-format, --encoder, --max-clips)", () => {
    const cli = parseCompareVideoArgs([
      "--ref-video", "/tmp/ref.webm",
      "--web-video", "/tmp/web.mp4",
      "--workers", "6",
      "--metrics-only",
      "--max-clips", "3",
      "--encoder", "videotoolbox",
    ]);
    expect(cli.workers).toBe(6);
    expect(cli.metricsOnly).toBe(true);
    expect(cli.maxClips).toBe(3);
    expect(cli.pixelFormat).toBe("yuv");
    expect(cli.encoder).toBe("videotoolbox");

    const full = parseCompareVideoArgs(["--ref-video", "/tmp/ref.webm", "--web-video", "/tmp/web.mp4", "--no-clips"]);
    expect(full.metricsOnly).toBe(false);
    expect(full.pixelFormat).toBe("rgb");
    expect(full.maxClips).toBe(0);
    expect(full.encoder).toBe("auto");
  });

  it("génère un rapport HTML valide en mode --metrics-only (avec ou sans mini-clips)", () => {
    const frames = buildFrameMetrics(
      [{ frame: 1, all: 0.82, db: 7.4 }, { frame: 2, all: 0.96, db: 14 }],
      [{ frame: 1, mseAvg: 20, psnrAvg: 35 }, { frame: 2, mseAvg: 2, psnrAvg: 45 }],
      { fps: 30, refStartSec: 100, webStartSec: 0 },
    );
    const stats = computeComparisonStats(frames, 90, 30);
    const clusters = detectDivergenceClusters(frames, 90, 30);
    const baseReport: VideoCompareReport = {
      version: 1,
      generatedAt: "2026-12-15T09:00:00.000Z",
      runId: "demo-metrics-only",
      mode: "manual",
      inputs: {
        refVideo: "/tmp/ref.webm",
        webVideo: "/tmp/web.mp4",
        script: null,
        fromPage: null,
        toPage: null,
        lang: null,
        requestedRefStartSec: 100,
        requestedRefEndSec: 101,
        requestedWebStartSec: 0,
        requestedWebEndSec: null,
        effectiveRefStartSec: 100,
        effectiveWebStartSec: 0,
        compareDurationSec: 1,
      },
      alignment: { autoOffset: false, requestedOffsetSec: 0, appliedOffsetSec: 0, searchResult: null },
      performance: { workers: 4, chunkCount: 4, metricsOnly: true, pixelFormat: "yuv", encoder: null },
      stats,
      clusters,
      frames,
    };

    const htmlNoVideo = buildVideoCompareHtml(baseReport, null);
    expect(htmlNoVideo).not.toContain("<video ");
    expect(htmlNoVideo).toContain("--metrics-only");

    clusters[0]!.clipFile = "clips/cluster-01.mp4";
    const htmlWithClips = buildVideoCompareHtml(baseReport, null);
    expect(htmlWithClips).toContain('src="clips/cluster-01.mp4"');
    expect(htmlWithClips).toContain('data-clip-file="clips/cluster-01.mp4"');
  });

  it("parse les options algo v2 (--metrics, --zero-text, --v2-fps, --edge-ssim) en restant rétrocompatible", () => {
    const defManual = parseCompareVideoArgs(["--ref-video", "/tmp/ref.webm", "--web-video", "/tmp/web.mp4"]);
    expect(defManual.metricsMode).toBe("v2");
    expect(defManual.zeroText).toBe(false);
    expect(defManual.v2Fps).toBe(1);
    expect(defManual.edgeSsim).toBe(false);

    const defPlaywright = parseCompareVideoArgs(["--ref-video", "/tmp/ref.webm", "--script", "demo.ks"]);
    expect(defPlaywright.metricsMode).toBe("v2");
    expect(defPlaywright.zeroText).toBe(true);

    const custom = parseCompareVideoArgs([
      "--ref-video", "/tmp/ref.webm",
      "--script", "demo.ks",
      "--metrics", "legacy",
      "--no-zero-text",
      "--v2-fps", "2",
      "--edge-ssim",
    ]);
    expect(custom.metricsMode).toBe("legacy");
    expect(custom.zeroText).toBe(false);
    expect(custom.v2Fps).toBe(2);
    expect(custom.edgeSsim).toBe(true);

    expect(() =>
      parseCompareVideoArgs(["--ref-video", "/tmp/ref.webm", "--web-video", "/tmp/web.mp4", "--metrics", "bad"]),
    ).toThrow(/--metrics invalide/);
  });

  it("agrège les échantillons v2 et les restitue dans le résumé CLI et le rapport HTML", () => {
    const samples: V2SampleMetric[] = [
      {
        index: 1,
        timeSec: 0,
        refTimeSec: 100,
        webTimeSec: 0,
        page: 12,
        analysis: {
          width: 640,
          height: 360,
          maskedPct: 14,
          affineA: 1.08,
          affineB: -11,
          ssimMaskedPct: 86,
          tileP10SsimPct: 75,
          tileWorst3SsimPct: 72,
          gmsMeanPct: 91,
          gmsdPct: 16,
          edgeCosPct: 78,
          tileWorst2EdgeCosPct: 68,
          shift: { region: "none", dx1080: 0, dy1080: 0, mag1080: 0, peakScore: 0, alignedScore: 0, gain: 0, isotropy: 0, shifted: false },
          spriteDiagnostics: [],
          hybridScorePct: 73.5,
          flagged: false,
          reasons: [],
          diagnosticSummary: "aligné (Hybride 73.5%, GMS 91.0%, EdgeCos 78.0%)",
        },
      },
      {
        index: 2,
        timeSec: 1,
        refTimeSec: 101,
        webTimeSec: 1,
        page: 13,
        analysis: {
          width: 640,
          height: 360,
          maskedPct: 16,
          affineA: 1.06,
          affineB: -10,
          ssimMaskedPct: 62,
          tileP10SsimPct: 30,
          tileWorst3SsimPct: 24,
          gmsMeanPct: 76,
          gmsdPct: 29,
          edgeCosPct: 28,
          tileWorst2EdgeCosPct: 9,
          shift: { region: "hero_right", dx1080: 12, dy1080: 148, mag1080: 148, peakScore: 0.89, alignedScore: 0.14, gain: 0.75, isotropy: 0.35, shifted: true },
          spriteDiagnostics: [
            {
              index: 2,
              id: "sp2",
              storage: "hero_right",
              bbox: { x0: 0.55, y0: 0.1, x1: 0.95, y1: 0.9 },
              dx1080: 12,
              dy1080: 148,
              mag1080: 148,
              peakScore: 0.89,
              alignedScore: 0.14,
              gain: 0.75,
              isotropy: 0.35,
              edgeCosPct: 22,
              shifted: true,
              summary: "sprite #2 (hero_right) décalé de +148 px en Y, +12 px en X",
            },
          ],
          hybridScorePct: 0,
          flagged: true,
          reasons: ["sprite #2 (hero_right) décalé de +148 px en Y, +12 px en X"],
          diagnosticSummary: "sprite #2 (hero_right) décalé de +148 px en Y, +12 px en X",
        },
      },
    ];

    const v2 = summarizeV2Samples(samples, { v2Fps: 1, zeroTextWeb: true });
    expect(v2.sampleCount).toBe(2);
    expect(v2.flaggedCount).toBe(1);
    expect(v2.shiftedCount).toBe(1);
    expect(v2.minHybridPct).toBe(0);
    expect(v2.topAnomalies).toHaveLength(1);
    expect(v2.topAnomalies[0]?.diagnosticSummary).toContain("+148 px en Y");

    const frames = buildFrameMetrics(
      [{ frame: 1, all: 0.92, db: 11 }],
      [{ frame: 1, mseAvg: 10, psnrAvg: 38 }],
      { fps: 30, refStartSec: 100, webStartSec: 0 },
    );
    const report: VideoCompareReport = {
      version: 1,
      generatedAt: "2026-12-15T10:00:00.000Z",
      runId: "demo-v2",
      mode: "playwright",
      inputs: {
        refVideo: "/tmp/ref.webm",
        webVideo: "/tmp/web.webm",
        script: "demo.ks",
        fromPage: 12,
        toPage: 13,
        lang: "fr",
        requestedRefStartSec: 100,
        requestedRefEndSec: 102,
        requestedWebStartSec: 0,
        requestedWebEndSec: null,
        effectiveRefStartSec: 100,
        effectiveWebStartSec: 0,
        compareDurationSec: 2,
      },
      alignment: { autoOffset: true, requestedOffsetSec: 0, appliedOffsetSec: 0, searchResult: null },
      stats: computeComparisonStats(frames, 90, 30),
      v2,
      clusters: [],
      frames,
    };

    const cliSummary = formatCliSummary(report, {
      outDir: "/tmp/out",
      htmlPath: "/tmp/out/report.html",
      jsonPath: "/tmp/out/summary.json",
      videoPath: null,
    });
    expect(cliSummary).toContain("Algo v2");
    expect(cliSummary).toContain("+148 px en Y");

    const html = buildVideoCompareHtml(report, null);
    expect(html).toContain("Analyse visuelle v2");
    expect(html).toContain("sprite #2 (hero_right) décalé de +148 px en Y");
  });
});
