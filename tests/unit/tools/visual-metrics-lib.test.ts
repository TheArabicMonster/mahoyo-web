import { describe, it, expect } from "vitest";
import {
  V2_ANALYSIS_HEIGHT,
  V2_ANALYSIS_WIDTH,
  affineNormalizeLumaIrls,
  analyzeFramePairV2,
  computeEdgeGrid16x9,
  computeMaskedSsimMetrics,
  detectTextMaskRidge,
  evaluatePanPhaseScore,
  formatSpriteDiagnosticFr,
  isSteadyRefFrame,
  multiFeatureDistance,
  rgbToLumaAndSat,
  samplePanAnchorIndices,
  stageRectToNormalizedBbox,
  viterbiAlignClips,
  type IndexedFrameLike,
  type SpriteDomBbox,
} from "../../../tools/visual-metrics-lib.js";

/** Dessine un motif synthétique riche en contours 2D (arrière-plan + 2 sprites géométriques). */
function renderSyntheticScene(opts: {
  width?: number;
  height?: number;
  leftShiftX?: number;
  leftShiftY?: number;
  rightShiftX?: number;
  rightShiftY?: number;
  blackLift?: number;
  contrast?: number;
  halfBlackLeft?: boolean;
  drawTextAtY?: number;
  localDefect?: boolean;
}): Uint8Array {
  const w = opts.width ?? V2_ANALYSIS_WIDTH;
  const h = opts.height ?? V2_ANALYSIS_HEIGHT;
  const buf = new Uint8Array(w * h * 3);
  const lift = opts.blackLift ?? 0;
  const contrast = opts.contrast ?? 1;

  const setPx = (x: number, y: number, r: number, g: number, b: number) => {
    const xi = Math.round(x);
    const yi = Math.round(y);
    if (xi < 0 || xi >= w || yi < 0 || yi >= h) return;
    const p = (yi * w + xi) * 3;
    buf[p] = Math.max(0, Math.min(255, Math.round(r)));
    buf[p + 1] = Math.max(0, Math.min(255, Math.round(g)));
    buf[p + 2] = Math.max(0, Math.min(255, Math.round(b)));
  };

  // 1. Fond synthétique (dégradé doux + fenêtre centrale fixe)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (opts.halfBlackLeft && x < w * 0.45) {
        setPx(x, y, 0, 0, 0);
      } else {
        const base = 45 + Math.floor((y / h) * 35);
        setPx(x, y, base, base + 6, base + 14);
      }
    }
  }
  // Cadre de fond au centre (statique)
  for (let y = Math.floor(h * 0.25); y < Math.floor(h * 0.65); y++) {
    for (let x = Math.floor(w * 0.42); x < Math.floor(w * 0.58); x++) {
      const border =
        y < Math.floor(h * 0.25) + 4 ||
        y >= Math.floor(h * 0.65) - 4 ||
        x < Math.floor(w * 0.42) + 4 ||
        x >= Math.floor(w * 0.58) - 4;
      setPx(x, y, border ? 20 : 120, border ? 25 : 135, border ? 35 : 155);
    }
  }

  // 2. Helper dessin d'un sprite 2D structuré (visage + épaules + col + diagonales)
  const drawSprite = (cx: number, cy: number, tintR: number, tintG: number, tintB: number) => {
    const rw = Math.floor(w * 0.13);
    const rh = Math.floor(h * 0.28);
    // Torse arrondi + bordure noire nette
    for (let dy = -rh; dy <= rh; dy++) {
      for (let dx = -rw; dx <= rw; dx++) {
        const nx = dx / rw;
        const ny = dy / rh;
        const dist = nx * nx + ny * ny;
        if (dist <= 1.0) {
          const isOutline = dist > 0.86;
          const isCollar = Math.abs(dy + Math.floor(rh * 0.15)) < 8 && Math.abs(dx) < Math.floor(rw * 0.55);
          const isEye = Math.abs(dy + Math.floor(rh * 0.45)) < 8 && Math.abs(Math.abs(dx) - Math.floor(rw * 0.35)) < 10;
          const isDiagonal = Math.abs(dx - dy) < 5 && dy > 0;
          if (isOutline || isDiagonal) {
            setPx(cx + dx, cy + dy, 18, 18, 22);
          } else if (isEye) {
            setPx(cx + dx, cy + dy, 35, 95, 185);
          } else if (isCollar) {
            setPx(cx + dx, cy + dy, 215, 210, 200);
          } else {
            setPx(cx + dx, cy + dy, tintR, tintG, tintB);
          }
        }
      }
    }
  };

  if (!opts.halfBlackLeft) {
    drawSprite(w * 0.22 + (opts.leftShiftX ?? 0), h * 0.52 + (opts.leftShiftY ?? 0), 145, 110, 85);
  }
  drawSprite(w * 0.78 + (opts.rightShiftX ?? 0), h * 0.52 + (opts.rightShiftY ?? 0), 175, 130, 105);

  // Défaut local optionnel (bloc manquant / clipping dans un coin du sprite droit)
  if (opts.localDefect) {
    for (let y = Math.floor(h * 0.35); y < Math.floor(h * 0.55); y++) {
      for (let x = Math.floor(w * 0.68); x < Math.floor(w * 0.88); x++) {
        setPx(x, y, 240, 240, 240);
      }
    }
  }

  // 3. Texte NVL synthétique (traits blancs fins 2 px avec ombre portée noire, H + V)
  if (opts.drawTextAtY !== undefined) {
    const y0 = Math.floor(opts.drawTextAtY);
    for (let glyph = 0; glyph < 22; glyph++) {
      const gx = Math.floor(w * 0.08) + glyph * 18;
      // Ombre portée noire
      for (let dy = -1; dy <= 13; dy++) {
        for (let dx = -1; dx <= 11; dx++) {
          setPx(gx + dx, y0 + dy, 12, 12, 12);
        }
      }
      // Glyphe blanc fin (barres H + tiges V -> crêtes bidirectionnelles)
      for (let dy = 0; dy < 12; dy++) {
        setPx(gx + 1, y0 + dy, 245, 245, 245);
        setPx(gx + 2, y0 + dy, 245, 245, 245);
        if (dy === 1 || dy === 6 || dy === 10) {
          for (let dx = 1; dx <= 9; dx++) {
            setPx(gx + dx, y0 + dy, 245, 245, 245);
            setPx(gx + dx, y0 + dy + 1, 245, 245, 245);
          }
        }
      }
    }
  }

  // 4. Simulation black-lift + contraste vidéo PS5
  if (lift !== 0 || contrast !== 1) {
    for (let i = 0; i < buf.length; i++) {
      buf[i] = Math.max(0, Math.min(255, Math.round(buf[i]! * contrast + lift)));
    }
  }
  return buf;
}

describe("visual-metrics-lib — Piste 1 (normalisation affine IRLS & masque texte crêtes 1D)", () => {
  it("corrige le black-lift (+14) et la pente de contraste sur une scène à moitié noire (@partbg)", () => {
    const web = renderSyntheticScene({ halfBlackLeft: true });
    const ref = renderSyntheticScene({ halfBlackLeft: true, blackLift: 14, contrast: 0.88 });

    const { y: yW } = rgbToLumaAndSat(web, V2_ANALYSIS_WIDTH, V2_ANALYSIS_HEIGHT);
    const { y: yP } = rgbToLumaAndSat(ref, V2_ANALYSIS_WIDTH, V2_ANALYSIS_HEIGHT);

    const rawSsim = computeMaskedSsimMetrics(yW, yP, null, V2_ANALYSIS_WIDTH, V2_ANALYSIS_HEIGHT);
    const fit = affineNormalizeLumaIrls(yW, yP, null);
    const normSsim = computeMaskedSsimMetrics(yW, fit.yNorm, null, V2_ANALYSIS_WIDTH, V2_ANALYSIS_HEIGHT);

    expect(fit.a).toBeCloseTo(1 / 0.88, 1);
    expect(fit.b).toBeLessThan(-10);
    // Sans normalisation, les zones noires font chuter le SSIM ; après IRLS, on remonte > 99 %
    expect(rawSsim.globalSsimPct).toBeLessThan(70);
    expect(normSsim.globalSsimPct).toBeGreaterThan(98);
  });

  it("masque les lignes de texte NVL sans effacer les sprites et profite du mode zeroTextWeb", () => {
    const webWithText = renderSyntheticScene({ drawTextAtY: 90 });
    const webNoText = renderSyntheticScene({});
    const refWithDiffText = renderSyntheticScene({ drawTextAtY: 140, blackLift: 12, contrast: 0.9 });

    const { y, sat } = rgbToLumaAndSat(webWithText, V2_ANALYSIS_WIDTH, V2_ANALYSIS_HEIGHT);
    const mask = detectTextMaskRidge(y, sat, V2_ANALYSIS_WIDTH, V2_ANALYSIS_HEIGHT);
    let maskedOnLine = 0;
    for (let x = 60; x < 420; x++) maskedOnLine += mask[94 * V2_ANALYSIS_WIDTH + x]!;
    expect(maskedOnLine / 360).toBeGreaterThan(0.75);

    const resDualText = analyzeFramePairV2(webWithText, refWithDiffText, V2_ANALYSIS_WIDTH, V2_ANALYSIS_HEIGHT);
    const resZeroText = analyzeFramePairV2(webNoText, refWithDiffText, V2_ANALYSIS_WIDTH, V2_ANALYSIS_HEIGHT, {
      zeroTextWeb: true,
    });

    expect(resDualText.flagged).toBe(false);
    expect(resZeroText.flagged).toBe(false);
    expect(resZeroText.maskedPct).toBeLessThan(resDualText.maskedPct);
    expect(resZeroText.gmsMeanPct).toBeGreaterThan(95);
    expect(resZeroText.edgeCosPct).toBeGreaterThan(90);
  });
});

describe("visual-metrics-lib — Piste 2 & Piste 3 (défauts locaux & décalage géométrique Δx, Δy)", () => {
  it("détecte un décalage vertical +96 px et horizontal +36 px (échelle 1080p) sur le sprite droit", () => {
    // 640×360 → 1 px = 3 px en 1080p : +12 px X = +36 px, +32 px Y = +96 px
    const web = renderSyntheticScene({ rightShiftX: 12, rightShiftY: 32 });
    const ref = renderSyntheticScene({ blackLift: 10, contrast: 0.92 });

    const res = analyzeFramePairV2(web, ref, V2_ANALYSIS_WIDTH, V2_ANALYSIS_HEIGHT, { zeroTextWeb: true });
    expect(res.flagged).toBe(true);
    expect(res.shift.shifted).toBe(true);
    expect(res.shift.region).toMatch(/^Right/);
    expect(Math.abs(res.shift.dy1080 - 96)).toBeLessThanOrEqual(12);
    expect(Math.abs(res.shift.dx1080 - 36)).toBeLessThanOrEqual(12);
    expect(res.shift.peakScore).toBeGreaterThan(0.75);
    expect(res.hybridScorePct).toBeLessThan(20);
  });

  it("détecte un défaut local de rendu via Tiled Worst-3 SSIM même quand le fond reste identique", () => {
    const web = renderSyntheticScene({ localDefect: true });
    const ref = renderSyntheticScene({});
    const res = analyzeFramePairV2(web, ref, V2_ANALYSIS_WIDTH, V2_ANALYSIS_HEIGHT, {
      zeroTextWeb: true,
      skipShiftSearch: true,
    });
    expect(res.ssimMaskedPct).toBeGreaterThan(85);
    expect(res.tileWorst3SsimPct).toBeLessThan(res.ssimMaskedPct - 20);
    expect(res.tileWorst3SsimPct).toBeLessThan(72);
  });
});

describe("visual-metrics-lib — Piste 5 (diagnostic par ROI DOM de sprite)", () => {
  it("isole précisément quel sprite est décalé (+120 px Y) tout en confirmant l'autre aligné", () => {
    // Sprite droit décalé de +40 px à 360p = +120 px en 1080p ; sprite gauche aligné
    const web = renderSyntheticScene({ rightShiftY: 40 });
    const ref = renderSyntheticScene({ blackLift: 12, contrast: 0.9 });

    const stageRect = { left: 0, top: 0, width: 1024, height: 576 };
    const bLeft = stageRectToNormalizedBbox({ left: 60, top: 100, width: 320, height: 390 }, stageRect)!;
    const bRight = stageRectToNormalizedBbox({ left: 640, top: 100, width: 340, height: 420 }, stageRect)!;
    expect(bLeft.x0).toBeGreaterThan(0.05);
    expect(bRight.x1).toBeLessThan(0.97);

    const sprites: SpriteDomBbox[] = [
      { id: "sp-left", storage: "hero_left", bbox: bLeft },
      { id: "sp-right", storage: "hero_right", bbox: bRight },
    ];

    const res = analyzeFramePairV2(web, ref, V2_ANALYSIS_WIDTH, V2_ANALYSIS_HEIGHT, {
      zeroTextWeb: true,
      sprites,
    });

    expect(res.spriteDiagnostics).toHaveLength(2);
    expect(res.spriteDiagnostics[0]?.shifted).toBe(false);
    expect(res.spriteDiagnostics[0]?.summary).toContain("sprite #1 (hero_left) aligné");
    expect(res.spriteDiagnostics[1]?.shifted).toBe(true);
    expect(Math.abs(res.spriteDiagnostics[1]!.dy1080 - 120)).toBeLessThanOrEqual(12);
    expect(res.spriteDiagnostics[1]?.summary).toMatch(/sprite #2 \(hero_right\) décalé de \+1\d\d px en Y/);
    expect(res.flagged).toBe(true);
    expect(res.diagnosticSummary).toContain("hero_right");

    expect(formatSpriteDiagnosticFr(2, "actor_b", 0, 148, true, 22)).toBe("sprite #2 (actor_b) décalé de +148 px en Y");
  });
});

describe("visual-metrics-lib — Piste 4 (Viterbi DP monotone, steady-state & panoramiques)", () => {
  const weights = new Array<number>(144).fill(1);

  function makeIndexedFrame(color: number, motion = 0, dx = 0, dy = 0): IndexedFrameLike {
    const sig = new Array<number>(144 * 3).fill(color);
    const edgeSig = new Array<number>(144).fill((color * 3) % 200);
    return { sig, edgeSig, luma: color, motion, dx, dy };
  }

  it("calcule une grille de gradients 16×9 non nulle sur une image contrastée", () => {
    const img = new Uint8Array(64 * 36 * 3);
    for (let y = 0; y < 36; y++) {
      for (let x = 0; x < 64; x++) {
        const v = x < 32 ? 20 : 220;
        const p = (y * 64 + x) * 3;
        img[p] = v;
        img[p + 1] = v;
        img[p + 2] = v;
      }
    }
    const grid = computeEdgeGrid16x9(img, 64, 36);
    expect(grid).toHaveLength(144);
    expect(Math.max(...grid)).toBeGreaterThan(50);
  });

  it("évite les pièges de décors répétés et choisit la trajectoire monotone globale (Viterbi DP)", () => {
    // Vidéo de référence de 200 frames (40s @ 5fps) :
    // - Frames 0..39 : décor A (col=40)
    // - Frames 40..79 : décor B répété #1 (col=110)
    // - Frames 80..119 : décor C (col=180)
    // - Frames 120..159 : décor B répété #2 (col=110) — identique au décor B #1 !
    // - Frames 160..199 : décor D (col=230)
    const ref: IndexedFrameLike[] = [];
    for (let t = 0; t < 200; t++) {
      const col = t < 40 ? 40 : t < 80 ? 110 : t < 120 ? 180 : t < 160 ? 110 : 230;
      // Transition instable autour de t=80..83 (motion élevée)
      const motion = t >= 80 && t <= 83 ? 8.0 : 0.2;
      ref.push(makeIndexedFrame(col, motion));
    }

    expect(isSteadyRefFrame(ref, 81, 2, 1.4)).toBe(false);
    expect(isSteadyRefFrame(ref, 95, 2, 1.4)).toBe(true);

    const clips = [
      { frames: [makeIndexedFrame(40), makeIndexedFrame(40), makeIndexedFrame(40)], preferSteady: true },
      { frames: [makeIndexedFrame(180), makeIndexedFrame(180), makeIndexedFrame(180)], preferSteady: true },
      // Ce décor B DOIT s'aligner sur B #2 (120..159) et non sauter en arrière sur B #1 (40..79) !
      { frames: [makeIndexedFrame(110), makeIndexedFrame(110), makeIndexedFrame(110)], preferSteady: true },
      { frames: [makeIndexedFrame(230), makeIndexedFrame(230), makeIndexedFrame(230)], preferSteady: true },
    ];

    const path = viterbiAlignClips(clips, ref, { fps: 5, cellWeights: weights, stride: 2 });
    expect(path).toHaveLength(4);
    expect(path[0]).toBeLessThan(40);
    expect(path[1]).toBeGreaterThanOrEqual(84); // évite la zone instable 80..83 !
    expect(path[1]).toBeLessThan(120);
    expect(path[2]).toBeGreaterThanOrEqual(120); // verrouillé sur B #2, pas B #1 !
    expect(path[2]).toBeLessThan(160);
    expect(path[3]).toBeGreaterThanOrEqual(160);
    // Monotonicité stricte
    expect(path[0]!).toBeLessThan(path[1]!);
    expect(path[1]!).toBeLessThan(path[2]!);
    expect(path[2]!).toBeLessThan(path[3]!);
  });

  it("évalue un panoramique long sur 3 phases (t0, t0.5, t1) et direction de flux optique", () => {
    expect(samplePanAnchorIndices(11)).toEqual([0, 5, 10]);
    const webPan = [makeIndexedFrame(40, 2, 2, 0), makeIndexedFrame(100, 2, 2, 0), makeIndexedFrame(160, 2, 2, 0)];
    const refSame = [makeIndexedFrame(40, 2, 2, 0), makeIndexedFrame(100, 2, 2, 0), makeIndexedFrame(160, 2, 2, 0)];
    const refOpposite = [makeIndexedFrame(40, 2, -2, 0), makeIndexedFrame(100, 2, -2, 0), makeIndexedFrame(160, 2, -2, 0)];

    const good = evaluatePanPhaseScore(webPan, refSame, weights);
    const bad = evaluatePanPhaseScore(webPan, refOpposite, weights);
    expect(good.panScore).toBe(100);
    expect(bad.flowDirectionScore).toBe(0);
    expect(bad.panScore).toBeLessThan(good.panScore);
    expect(multiFeatureDistance(webPan[0]!, refSame[0]!, weights)).toBe(0);
  });
});
