/**
 * Mesures de similarité sur les plans de luminance et les gradients.
 *
 * Implémente les 5 pistes validées sur le jeu de référence :
 * - Piste 1 : masque texte NVL par crêtes 1D bidirectionnelles (insensible aux contours anime)
 *   + normalisation affine robuste IRLS (corrige le black-lift et le voile de contraste vidéo) ;
 * - Piste 2 : SSIM global & par tuiles 8×6 (P10 / Worst-3), GMS moyen, GMSD, Edge Cosine global & tuilé ;
 * - Piste 3 : détection multi-échelle (pyramide 3 niveaux, ±288 px en 1080p) de décalage géométrique
 *   explicite `(Δx, Δy)` par région via corrélation hybride Gradients vectoriels + ZNCC luminance,
 *   avec garde-fous d'isotropie (problème d'ouverture) et d'énergie ;
 * - Piste 4 : alignement temporel global par programmation dynamique (Viterbi DP monotone),
 *   filtrage d'états stables (steady-state gating) et ancrage 3 phases `(t0, t0.5, t1)` pour panoramiques ;
 * - Piste 5 : diagnostic géométrique et structurel ciblé par boîte englobante DOM de sprite.
 */

export const V2_ANALYSIS_WIDTH = 640;
export const V2_ANALYSIS_HEIGHT = 360;
export const V2_DEFAULT_HYBRID_THRESHOLD = 18;
export const V2_ZERO_TEXT_CSS =
  "#textbox, .mh-stage-textbox, .mh-stage-indicator, .mh-stage-wait, .mh-ui-status { opacity: 0 !important; visibility: hidden !important; }";

export type NormalizedRect = {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
};

export type NamedRegion = NormalizedRect & {
  name: string;
};

export type SpriteDomBbox = {
  id: string;
  storage: string;
  bbox: NormalizedRect;
  stageX?: number;
  stageY?: number;
  z?: number;
};

export type LumaSatBuffers = {
  y: Float32Array;
  sat: Float32Array;
};

export type AffineLumaFit = {
  a: number;
  b: number;
  yNorm: Float32Array;
};

export type MaskedSsimMetrics = {
  globalSsimPct: number;
  tileP10SsimPct: number;
  tileWorst3SsimPct: number;
};

export type SobelGradients = {
  gx: Float32Array;
  gy: Float32Array;
  mag: Float32Array;
};

export type MaskedGradientMetrics = {
  gmsMeanPct: number;
  gmsdPct: number;
  edgeCosPct: number;
  tileWorst2EdgeCosPct: number;
};

export type RegionShiftResult = {
  region: string;
  dx1080: number;
  dy1080: number;
  mag1080: number;
  peakScore: number;
  alignedScore: number;
  gain: number;
  isotropy: number;
  shifted: boolean;
};

export type RegionalShiftSummary = RegionShiftResult & {
  allRegions: RegionShiftResult[];
};

export type SpriteRoiDiagnostic = {
  index: number;
  id: string;
  storage: string;
  bbox: NormalizedRect;
  dx1080: number;
  dy1080: number;
  mag1080: number;
  peakScore: number;
  alignedScore: number;
  gain: number;
  isotropy: number;
  edgeCosPct: number;
  shifted: boolean;
  summary: string;
};

export type FrameAnalysisV2 = {
  width: number;
  height: number;
  maskedPct: number;
  affineA: number;
  affineB: number;
  ssimMaskedPct: number;
  tileP10SsimPct: number;
  tileWorst3SsimPct: number;
  gmsMeanPct: number;
  gmsdPct: number;
  edgeCosPct: number;
  tileWorst2EdgeCosPct: number;
  shift: RegionShiftResult;
  spriteDiagnostics: SpriteRoiDiagnostic[];
  hybridScorePct: number;
  flagged: boolean;
  reasons: string[];
  diagnosticSummary: string;
};

export type AnalyzeFrameV2Options = {
  /** Vrai si la capture Web a été effectuée sans texte (`--zero-text`). */
  zeroTextWeb?: boolean;
  /** Désactive le masquage texte sur la référence également (rare). */
  disableTextMask?: boolean;
  /** Boîtes englobantes DOM des sprites visibles (Piste 5). */
  sprites?: readonly SpriteDomBbox[];
  /** Seuil du score hybride en dessous duquel la frame est signalée (défaut 18). */
  hybridThresholdPct?: number;
  /** Ignorer la recherche de shift régional (mode screening ultra-rapide). */
  skipShiftSearch?: boolean;
};

export const DEFAULT_SHIFT_REGIONS: readonly NamedRegion[] = [
  { name: "Left", x0: 0.02, x1: 0.44, y0: 0.08, y1: 0.92 },
  { name: "Center", x0: 0.28, x1: 0.72, y0: 0.08, y1: 0.92 },
  { name: "Right", x0: 0.56, x1: 0.98, y0: 0.08, y1: 0.92 },
  { name: "Left-Top", x0: 0.02, x1: 0.45, y0: 0.08, y1: 0.58 },
  { name: "Left-Bot", x0: 0.02, x1: 0.45, y0: 0.42, y1: 0.92 },
  { name: "Right-Top", x0: 0.55, x1: 0.98, y0: 0.08, y1: 0.58 },
  { name: "Right-Bot", x0: 0.55, x1: 0.98, y0: 0.42, y1: 0.92 },
];

function roundTo(val: number, decimals: number): number {
  const f = 10 ** decimals;
  return Math.round(val * f) / f;
}

// Piste 1 : Luminance, masque texte par crêtes 1D et normalisation affine IRLS

export function rgbToLumaAndSat(rgb: Uint8Array, width: number, height: number): LumaSatBuffers {
  const n = width * height;
  const y = new Float32Array(n);
  const sat = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const p = i * 3;
    const r = rgb[p] ?? 0;
    const g = rgb[p + 1] ?? 0;
    const b = rgb[p + 2] ?? 0;
    y[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    const mx = r > g ? (r > b ? r : b) : g > b ? g : b;
    const mn = r < g ? (r < b ? r : b) : g < b ? g : b;
    sat[i] = mx - mn;
  }
  return { y, sat };
}

export function dilateMask(mask: Uint8Array, width: number, height: number, rx: number, ry: number): Uint8Array {
  const tmp = new Uint8Array(width * height);
  const dst = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let cnt = 0;
    for (let x = -rx; x <= rx; x++) {
      cnt += mask[row + Math.max(0, Math.min(width - 1, x))]!;
    }
    for (let x = 0; x < width; x++) {
      tmp[row + x] = cnt > 0 ? 1 : 0;
      cnt += mask[row + Math.min(width - 1, x + rx + 1)]! - mask[row + Math.max(0, x - rx)]!;
    }
  }
  for (let x = 0; x < width; x++) {
    let cnt = 0;
    for (let y = -ry; y <= ry; y++) {
      cnt += tmp[Math.max(0, Math.min(height - 1, y)) * width + x]!;
    }
    for (let y = 0; y < height; y++) {
      dst[y * width + x] = cnt > 0 ? 1 : 0;
      cnt += tmp[Math.min(height - 1, y + ry + 1) * width + x]! - tmp[Math.max(0, y - ry) * width + x]!;
    }
  }
  return dst;
}

/** Masque statique léger : lianes décoratives haut/bas (6 %) et icône d'état haut-droit. */
export function createStaticChromeMask(width: number, height: number): Uint8Array {
  const mask = new Uint8Array(width * height);
  const topBand = Math.floor(height * 0.06);
  const botBand = Math.floor(height * 0.94);
  const rightBtnX = Math.floor(width * 0.95);
  const rightBtnY = Math.floor(height * 0.08);
  for (let row = 0; row < height; row++) {
    const off = row * width;
    const isVine = row < topBand || row >= botBand;
    for (let col = 0; col < width; col++) {
      if (isVine || (col >= rightBtnX && row < rightBtnY)) {
        mask[off + col] = 1;
      }
    }
  }
  return mask;
}

/**
 * Détecte les glyphes NVL (blancs actifs ou gris historiques ombrés) sans masquer les sprites anime.
 * Un trait typographique est une crête fine (1–3 px) achromatique sombre des DEUX côtés,
 * avec co-présence de crêtes horizontales ET verticales dans une fenêtre de mot (rejette les mèches de cheveux).
 */
export function detectTextMaskRidge(
  y: Float32Array,
  sat: Float32Array,
  width: number,
  height: number,
  opts: { includeStaticChrome?: boolean } = {},
): Uint8Array {
  const n = width * height;
  const ridgeH = new Uint8Array(n);
  const ridgeV = new Uint8Array(n);
  const scale = Math.max(0.5, width / 640);
  const dMax = Math.max(2, Math.round(3 * scale));
  const rx = Math.max(8, Math.round(16 * scale));
  const ry = Math.max(2, Math.round(3 * scale));
  const dilX = Math.max(3, Math.round(6 * scale));
  const dilY = Math.max(2, Math.round(4 * scale));

  const xMin = Math.max(dMax, Math.floor(width * 0.03));
  const xMax = Math.min(width - dMax, Math.floor(width * 0.94));
  const yMin = Math.max(dMax, Math.floor(height * 0.07));
  const yMax = Math.min(height - dMax, Math.floor(height * 0.9));

  for (let row = yMin; row < yMax; row++) {
    const off = row * width;
    for (let col = xMin; col < xMax; col++) {
      const i = off + col;
      if (sat[i]! > 32 || y[i]! < 65) continue;
      const v = y[i]!;
      let minL = 255;
      let minR = 255;
      let minT = 255;
      let minB = 255;
      for (let d = 1; d <= dMax; d++) {
        const vl = y[i - d]!;
        const vr = y[i + d]!;
        const vt = y[i - d * width]!;
        const vb = y[i + d * width]!;
        if (vl < minL) minL = vl;
        if (vr < minR) minR = vr;
        if (vt < minT) minT = vt;
        if (vb < minB) minB = vb;
      }
      const th = v > 150 ? 22 : 16;
      if (Math.min(v - minL, v - minR) >= th) ridgeH[i] = 1;
      if (Math.min(v - minT, v - minB) >= th) ridgeV[i] = 1;
    }
  }

  const hH = new Uint16Array(n);
  const hV = new Uint16Array(n);
  for (let row = yMin; row < yMax; row++) {
    const off = row * width;
    let cH = 0;
    let cV = 0;
    for (let k = xMin - rx; k <= xMin + rx; k++) {
      if (k >= 0 && k < width) {
        cH += ridgeH[off + k]!;
        cV += ridgeV[off + k]!;
      }
    }
    for (let col = xMin; col < xMax; col++) {
      hH[off + col] = cH;
      hV[off + col] = cV;
      const ac = col + rx + 1;
      const sc = col - rx;
      if (ac < width) {
        cH += ridgeH[off + ac]!;
        cV += ridgeV[off + ac]!;
      }
      if (sc >= 0) {
        cH -= ridgeH[off + sc]!;
        cV -= ridgeV[off + sc]!;
      }
    }
  }

  const minBand = Math.max(4, Math.round(10 * scale * scale));
  const minTotal = Math.max(10, Math.round(24 * scale * scale));
  const core = new Uint8Array(n);
  for (let row = yMin; row < yMax; row++) {
    const off = row * width;
    for (let col = xMin; col < xMax; col++) {
      const i = off + col;
      if (!ridgeH[i] && !ridgeV[i]) continue;
      let sH = 0;
      let sV = 0;
      for (let dy = -ry; dy <= ry; dy++) {
        const rr = row + dy;
        if (rr >= 0 && rr < height) {
          sH += hH[rr * width + col]!;
          sV += hV[rr * width + col]!;
        }
      }
      if (sH >= minBand && sV >= minBand && sH + sV >= minTotal) {
        core[i] = 1;
      }
    }
  }

  const dilated = dilateMask(core, width, height, dilX, dilY);
  if (opts.includeStaticChrome !== false) {
    const chrome = createStaticChromeMask(width, height);
    for (let i = 0; i < n; i++) dilated[i] = dilated[i]! | chrome[i]!;
  }
  return dilated;
}

export function combineMasks(a: Uint8Array, b: Uint8Array): Uint8Array {
  const n = Math.min(a.length, b.length);
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = a[i]! | b[i]!;
  return out;
}

/**
 * Normalisation affine robuste (IRLS en 2 passes) de la luminance référence vers la luminance Web :
 * corrige le black-lift (+12 sur les noirs PS5) et la pente de contraste sans être biaisée par un sprite décalé.
 */
export function affineNormalizeLumaIrls(
  yWeb: Float32Array,
  yRef: Float32Array,
  mask: Uint8Array | null,
): AffineLumaFit {
  const n = Math.min(yWeb.length, yRef.length);
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;
  let cnt = 0;
  for (let i = 0; i < n; i++) {
    if (mask && mask[i]) continue;
    const x = yRef[i]!;
    const y = yWeb[i]!;
    sx += x;
    sy += y;
    sxx += x * x;
    sxy += x * y;
    cnt++;
  }
  if (cnt < 100) {
    return { a: 1, b: 0, yNorm: new Float32Array(yRef) };
  }
  const mx = sx / cnt;
  const my = sy / cnt;
  const vx = sxx / cnt - mx * mx;
  let a = vx > 10 ? Math.max(0.65, Math.min(1.5, (sxy / cnt - mx * my) / vx)) : 1.0;
  let b = Math.max(-40, Math.min(40, my - a * mx));

  let resSum = 0;
  for (let i = 0; i < n; i++) {
    if (mask && mask[i]) continue;
    resSum += Math.abs(a * yRef[i]! + b - yWeb[i]!);
  }
  const thresh = Math.max(12, (resSum / cnt) * 1.4);

  sx = 0;
  sy = 0;
  sxx = 0;
  sxy = 0;
  cnt = 0;
  for (let i = 0; i < n; i++) {
    if (mask && mask[i]) continue;
    const x = yRef[i]!;
    const y = yWeb[i]!;
    if (Math.abs(a * x + b - y) > thresh) continue;
    sx += x;
    sy += y;
    sxx += x * x;
    sxy += x * y;
    cnt++;
  }
  if (cnt > Math.min(500, n * 0.1)) {
    const mx2 = sx / cnt;
    const my2 = sy / cnt;
    const vx2 = sxx / cnt - mx2 * mx2;
    a = vx2 > 10 ? Math.max(0.65, Math.min(1.5, (sxy / cnt - mx2 * my2) / vx2)) : a;
    b = Math.max(-40, Math.min(40, my2 - a * mx2));
  }

  const yNorm = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const val = a * yRef[i]! + b;
    yNorm[i] = val < 0 ? 0 : val > 255 ? 255 : val;
  }
  return { a, b, yNorm };
}

// Piste 2 : SSIM masqué (global + tuilé 8×6) et gradients (GMS, GMSD, Edge Cosine)

function ssimBlock(
  yA: Float32Array,
  yB: Float32Array,
  mask: Uint8Array | null,
  width: number,
  x0: number,
  y0: number,
  bw: number,
  bh: number,
): { ssim: number; varMax: number } | null {
  let sA = 0;
  let sB = 0;
  let sAA = 0;
  let sBB = 0;
  let sAB = 0;
  let cnt = 0;
  for (let row = y0; row < y0 + bh; row++) {
    const off = row * width;
    for (let col = x0; col < x0 + bw; col++) {
      const i = off + col;
      if (mask && mask[i]) continue;
      const a = yA[i]!;
      const b = yB[i]!;
      sA += a;
      sB += b;
      sAA += a * a;
      sBB += b * b;
      sAB += a * b;
      cnt++;
    }
  }
  if (cnt < bw * bh * 0.4) return null;
  const muA = sA / cnt;
  const muB = sB / cnt;
  const varA = Math.max(0, sAA / cnt - muA * muA);
  const varB = Math.max(0, sBB / cnt - muB * muB);
  const cov = sAB / cnt - muA * muB;
  const C1 = 6.5025;
  const C2 = 58.5225;
  const ssim = ((2 * muA * muB + C1) * (2 * cov + C2)) / ((muA * muA + muB * muB + C1) * (varA + varB + C2));
  return { ssim: Math.max(0, Math.min(1, ssim)), varMax: Math.max(varA, varB) };
}

export function computeMaskedSsimMetrics(
  yA: Float32Array,
  yB: Float32Array,
  mask: Uint8Array | null,
  width: number,
  height: number,
): MaskedSsimMetrics {
  let sumAll = 0;
  let cntAll = 0;
  for (let y = 0; y <= height - 8; y += 8) {
    for (let x = 0; x <= width - 8; x += 8) {
      const r = ssimBlock(yA, yB, mask, width, x, y, 8, 8);
      if (r !== null) {
        sumAll += r.ssim;
        cntAll++;
      }
    }
  }
  const globalSsimPct = cntAll > 0 ? (sumAll / cntAll) * 100 : 100;

  const tileScores: number[] = [];
  const tw = Math.max(16, Math.floor(width / 8));
  const th = Math.max(16, Math.floor(height / 6));
  const minBlocksPerTile = Math.max(3, Math.floor((tw / 8) * (th / 8) * 0.25));
  for (let ty = 0; ty < 6; ty++) {
    for (let tx = 0; tx < 8; tx++) {
      let tSum = 0;
      let tCnt = 0;
      let tVar = 0;
      const yEnd = Math.min(height, (ty + 1) * th);
      const xEnd = Math.min(width, (tx + 1) * tw);
      for (let by = ty * th; by <= yEnd - 8; by += 8) {
        for (let bx = tx * tw; bx <= xEnd - 8; bx += 8) {
          const r = ssimBlock(yA, yB, mask, width, bx, by, 8, 8);
          if (r !== null) {
            tSum += r.ssim;
            tCnt++;
            tVar += r.varMax;
          }
        }
      }
      if (tCnt >= minBlocksPerTile && tVar / tCnt > 35) {
        tileScores.push((tSum / tCnt) * 100);
      }
    }
  }
  tileScores.sort((a, b) => a - b);
  const tileP10SsimPct = tileScores.length > 0 ? tileScores[Math.floor(tileScores.length * 0.1)]! : globalSsimPct;
  const k = Math.min(3, tileScores.length);
  const tileWorst3SsimPct = k > 0 ? tileScores.slice(0, k).reduce((a, b) => a + b, 0) / k : globalSsimPct;
  return {
    globalSsimPct: roundTo(globalSsimPct, 2),
    tileP10SsimPct: roundTo(tileP10SsimPct, 2),
    tileWorst3SsimPct: roundTo(tileWorst3SsimPct, 2),
  };
}

export function computeSobelGradients(y: Float32Array, width: number, height: number): SobelGradients {
  const n = width * height;
  const s = new Float32Array(n);
  for (let row = 1; row < height - 1; row++) {
    const off = row * width;
    for (let col = 1; col < width - 1; col++) {
      const i = off + col;
      s[i] =
        (y[i - width - 1]! +
          2 * y[i - width]! +
          y[i - width + 1]! +
          2 * y[i - 1]! +
          4 * y[i]! +
          2 * y[i + 1]! +
          y[i + width - 1]! +
          2 * y[i + width]! +
          y[i + width + 1]!) *
        0.0625;
    }
  }
  const gx = new Float32Array(n);
  const gy = new Float32Array(n);
  const mag = new Float32Array(n);
  for (let row = 2; row < height - 2; row++) {
    const off = row * width;
    for (let col = 2; col < width - 2; col++) {
      const i = off + col;
      const dx =
        -s[i - width - 1]! +
        s[i - width + 1]! -
        2 * s[i - 1]! +
        2 * s[i + 1]! -
        s[i + width - 1]! +
        s[i + width + 1]!;
      const dy =
        -s[i - width - 1]! -
        2 * s[i - width]! -
        s[i - width + 1]! +
        s[i + width - 1]! +
        2 * s[i + width]! +
        s[i + width + 1]!;
      gx[i] = dx;
      gy[i] = dy;
      mag[i] = Math.hypot(dx, dy);
    }
  }
  return { gx, gy, mag };
}

export function computeMaskedGradientMetrics(
  sobA: SobelGradients,
  sobB: SobelGradients,
  mask: Uint8Array | null,
  width: number,
  height: number,
): MaskedGradientMetrics {
  const n = width * height;
  let dot = 0;
  let nA = 0;
  let nB = 0;
  let gmsSum = 0;
  let gmsSq = 0;
  let gmsCnt = 0;
  const C_GMS = 170.0;

  for (let i = 0; i < n; i++) {
    if (mask && mask[i]) continue;
    const mA = sobA.mag[i]!;
    const mB = sobB.mag[i]!;
    const gms = (2 * mA * mB + C_GMS) / (mA * mA + mB * mB + C_GMS);
    gmsSum += gms;
    gmsSq += gms * gms;
    gmsCnt++;
    if (mA < 20 && mB < 20) continue;
    const d = sobA.gx[i]! * sobB.gx[i]! + sobA.gy[i]! * sobB.gy[i]!;
    if (d > 0) dot += d;
    nA += mA * mA;
    nB += mB * mB;
  }

  const edgeCosPct = nA > 1 && nB > 1 ? Math.min(100, (dot / Math.sqrt(nA * nB)) * 100) : 100;
  const gmsMean = gmsCnt > 0 ? gmsSum / gmsCnt : 1;
  const gmsMeanPct = gmsMean * 100;
  const gmsdPct = gmsCnt > 0 ? Math.sqrt(Math.max(0, gmsSq / gmsCnt - gmsMean * gmsMean)) * 100 : 0;

  const tileCos: number[] = [];
  const tw = Math.max(16, Math.floor(width / 6));
  const th = Math.max(16, Math.floor(height / 4));
  for (let ty = 0; ty < 4; ty++) {
    for (let tx = 0; tx < 6; tx++) {
      let tDot = 0;
      let tNA = 0;
      let tNB = 0;
      let tCnt = 0;
      const r0 = Math.max(2, ty * th);
      const r1 = Math.min(height - 2, (ty + 1) * th);
      const c0 = Math.max(2, tx * tw);
      const c1 = Math.min(width - 2, (tx + 1) * tw);
      for (let row = r0; row < r1; row++) {
        const off = row * width;
        for (let col = c0; col < c1; col++) {
          const i = off + col;
          if (mask && mask[i]) continue;
          tCnt++;
          const mA = sobA.mag[i]!;
          const mB = sobB.mag[i]!;
          if (mA < 20 && mB < 20) continue;
          const d = sobA.gx[i]! * sobB.gx[i]! + sobA.gy[i]! * sobB.gy[i]!;
          if (d > 0) tDot += d;
          tNA += mA * mA;
          tNB += mB * mB;
        }
      }
      if (tCnt > tw * th * 0.4 && Math.max(tNA, tNB) / tCnt > 350) {
        const denom = Math.sqrt(Math.max(1, tNA) * Math.max(1, tNB));
        tileCos.push(Math.min(100, (tDot / denom) * 100));
      }
    }
  }
  tileCos.sort((a, b) => a - b);
  const k = Math.min(2, tileCos.length);
  const tileWorst2EdgeCosPct = k > 0 ? tileCos.slice(0, k).reduce((a, b) => a + b, 0) / k : edgeCosPct;

  return {
    gmsMeanPct: roundTo(gmsMeanPct, 2),
    gmsdPct: roundTo(gmsdPct, 2),
    edgeCosPct: roundTo(edgeCosPct, 2),
    tileWorst2EdgeCosPct: roundTo(tileWorst2EdgeCosPct, 2),
  };
}

// Piste 3 & Piste 5 : Pyramide multi-échelle de décalage géométrique (Δx, Δy)

type PyramidLevel = {
  w: number;
  h: number;
  yW: Float32Array;
  yP: Float32Array;
  gxW: Float32Array;
  gyW: Float32Array;
  gxP: Float32Array;
  gyP: Float32Array;
  mask: Uint8Array;
};

export type ShiftPyramid = {
  baseWidth: number;
  baseHeight: number;
  l2: PyramidLevel;
  l4: PyramidLevel;
  l8: PyramidLevel;
};

function downsampleFloatHalf(arr: Float32Array, w: number, h: number): Float32Array {
  const nw = Math.max(4, w >> 1);
  const nh = Math.max(4, h >> 1);
  const out = new Float32Array(nw * nh);
  for (let y = 0; y < nh; y++) {
    const r0 = Math.min(h - 1, 2 * y) * w;
    const r1 = Math.min(h - 1, 2 * y + 1) * w;
    const dst = y * nw;
    for (let x = 0; x < nw; x++) {
      const c0 = Math.min(w - 1, 2 * x);
      const c1 = Math.min(w - 1, 2 * x + 1);
      out[dst + x] = 0.25 * (arr[r0 + c0]! + arr[r0 + c1]! + arr[r1 + c0]! + arr[r1 + c1]!);
    }
  }
  return out;
}

function downsampleMaskHalf(mask: Uint8Array, w: number, h: number): Uint8Array {
  const nw = Math.max(4, w >> 1);
  const nh = Math.max(4, h >> 1);
  const out = new Uint8Array(nw * nh);
  for (let y = 0; y < nh; y++) {
    const r0 = Math.min(h - 1, 2 * y) * w;
    const r1 = Math.min(h - 1, 2 * y + 1) * w;
    const dst = y * nw;
    for (let x = 0; x < nw; x++) {
      const c0 = Math.min(w - 1, 2 * x);
      const c1 = Math.min(w - 1, 2 * x + 1);
      out[dst + x] = mask[r0 + c0]! + mask[r0 + c1]! + mask[r1 + c0]! + mask[r1 + c1]! >= 2 ? 1 : 0;
    }
  }
  return out;
}

function maskedSobelPair(img: Float32Array, mask: Uint8Array, w: number, h: number): { gx: Float32Array; gy: Float32Array } {
  const gx = new Float32Array(w * h);
  const gy = new Float32Array(w * h);
  for (let y = 2; y < h - 2; y++) {
    const off = y * w;
    for (let x = 2; x < w - 2; x++) {
      const i = off + x;
      if (mask[i]) continue;
      gx[i] = -img[i - w - 1]! + img[i - w + 1]! - 2 * img[i - 1]! + 2 * img[i + 1]! - img[i + w - 1]! + img[i + w + 1]!;
      gy[i] = -img[i - w - 1]! - 2 * img[i - w]! - img[i - w + 1]! + img[i + w - 1]! + 2 * img[i + w]! + img[i + w + 1]!;
    }
  }
  return { gx, gy };
}

export function buildShiftPyramid(
  yWeb: Float32Array,
  yRef: Float32Array,
  mask: Uint8Array,
  width: number,
  height: number,
): ShiftPyramid {
  const w2 = Math.max(8, width >> 1);
  const h2 = Math.max(8, height >> 1);
  const yW2 = downsampleFloatHalf(yWeb, width, height);
  const yP2 = downsampleFloatHalf(yRef, width, height);
  const m2 = downsampleMaskHalf(mask, width, height);

  const w4 = Math.max(8, w2 >> 1);
  const h4 = Math.max(8, h2 >> 1);
  const yW4 = downsampleFloatHalf(yW2, w2, h2);
  const yP4 = downsampleFloatHalf(yP2, w2, h2);
  const m4 = downsampleMaskHalf(m2, w2, h2);

  const w8 = Math.max(8, w4 >> 1);
  const h8 = Math.max(8, h4 >> 1);
  const yW8 = downsampleFloatHalf(yW4, w4, h4);
  const yP8 = downsampleFloatHalf(yP4, w4, h4);
  const m8 = downsampleMaskHalf(m4, w4, h4);

  const makeLevel = (w: number, h: number, yW: Float32Array, yP: Float32Array, m: Uint8Array): PyramidLevel => {
    const sW = maskedSobelPair(yW, m, w, h);
    const sP = maskedSobelPair(yP, m, w, h);
    return { w, h, yW, yP, gxW: sW.gx, gyW: sW.gy, gxP: sP.gx, gyP: sP.gy, mask: m };
  };

  return {
    baseWidth: width,
    baseHeight: height,
    l2: makeLevel(w2, h2, yW2, yP2, m2),
    l4: makeLevel(w4, h4, yW4, yP4, m4),
    l8: makeLevel(w8, h8, yW8, yP8, m8),
  };
}

function evalHybridShiftLevel(
  lv: PyramidLevel,
  reg: NormalizedRect,
  sx: number,
  sy: number,
  minVar: number,
): { score: number; energy: number; varMin: number; iso: number } {
  const { w, h, yW, yP, gxW, gyW, gxP, gyP, mask } = lv;
  const rx0 = Math.round(reg.x0 * w);
  const rx1 = Math.round(reg.x1 * w);
  const ry0 = Math.round(reg.y0 * h);
  const ry1 = Math.round(reg.y1 * h);
  const yStart = Math.max(ry0, 2 + sy);
  const yEnd = Math.min(ry1, h - 2 + sy);
  const xStart = Math.max(rx0, 2 + sx);
  const xEnd = Math.min(rx1, w - 2 + sx);

  let dot = 0;
  let eW = 0;
  let eP = 0;
  let eGx = 0;
  let eGy = 0;
  let sumW = 0;
  let sumP = 0;
  let sumWW = 0;
  let sumPP = 0;
  let sumWP = 0;
  let cnt = 0;

  for (let y = yStart; y < yEnd; y++) {
    const rW = y * w;
    const rP = (y - sy) * w;
    for (let x = xStart; x < xEnd; x++) {
      const iw = rW + x;
      const ip = rP + (x - sx);
      if (mask[iw] || mask[ip]) continue;
      const wx = gxW[iw]!;
      const wy = gyW[iw]!;
      const px = gxP[ip]!;
      const py = gyP[ip]!;
      dot += wx * px + wy * py;
      eW += wx * wx + wy * wy;
      eP += px * px + py * py;
      eGx += wx * wx;
      eGy += wy * wy;
      const lw = yW[iw]!;
      const lp = yP[ip]!;
      sumW += lw;
      sumP += lp;
      sumWW += lw * lw;
      sumPP += lp * lp;
      sumWP += lw * lp;
      cnt++;
    }
  }

  const area = Math.max(1, (rx1 - rx0) * (ry1 - ry0));
  if (cnt < area * 0.22) return { score: 0, energy: 0, varMin: 0, iso: 0 };
  const muW = sumW / cnt;
  const muP = sumP / cnt;
  const varW = Math.max(0, sumWW / cnt - muW * muW);
  const varP = Math.max(0, sumPP / cnt - muP * muP);
  const varMin = Math.min(varW, varP);
  const energy = Math.min(eW, eP) / cnt;
  if (varMin < minVar && energy < 160) return { score: 0, energy, varMin, iso: 0 };
  const gCorr = eW > 100 && eP > 100 ? dot / Math.sqrt(eW * eP) : 0;
  const zCorr = varW > 10 && varP > 10 ? (sumWP / cnt - muW * muP) / Math.sqrt(varW * varP) : 0;
  const iso = eGx + eGy > 100 ? Math.min(eGx, eGy) / (eGx + eGy) : 0;
  return { score: 0.6 * gCorr + 0.4 * zCorr, energy, varMin, iso };
}

export function evaluateRegionShift(
  pyr: ShiftPyramid,
  reg: NamedRegion,
  opts: {
    minPeakScore?: number;
    minGain?: number;
    minShiftPx1080?: number;
    minIsotropy?: number;
    minVar?: number;
  } = {},
): RegionShiftResult {
  const minPeak = opts.minPeakScore ?? 0.5;
  const minGain = opts.minGain ?? 0.16;
  const minMag = opts.minShiftPx1080 ?? 25;
  const minIso = opts.minIsotropy ?? 0.16;
  const minVar = opts.minVar ?? 65;

  const scaleX1080 = 1920 / pyr.l2.w;
  const scaleY1080 = 1080 / pyr.l2.h;
  const maxCoarseX = Math.min(12, Math.max(4, Math.floor((pyr.l8.w * 0.3))));
  const maxCoarseY = Math.min(12, Math.max(4, Math.floor((pyr.l8.h * 0.3))));

  let alignedScore = -1;
  for (let sy = -2; sy <= 2; sy++) {
    for (let sx = -2; sx <= 2; sx++) {
      const r = evalHybridShiftLevel(pyr.l2, reg, sx, sy, minVar);
      if (r.score > alignedScore) alignedScore = r.score;
    }
  }
  const alignedClamped = Math.max(0, alignedScore);

  let c8x = 0;
  let c8y = 0;
  let c8Best = -1;
  for (let sy = -maxCoarseY; sy <= maxCoarseY; sy++) {
    for (let sx = -maxCoarseX; sx <= maxCoarseX; sx++) {
      const r = evalHybridShiftLevel(pyr.l8, reg, sx, sy, minVar);
      if (r.score > c8Best) {
        c8Best = r.score;
        c8x = sx;
        c8y = sy;
      }
    }
  }

  let c4x = c8x * 2;
  let c4y = c8y * 2;
  let c4Best = -1;
  for (let sy = c8y * 2 - 3; sy <= c8y * 2 + 3; sy++) {
    for (let sx = c8x * 2 - 3; sx <= c8x * 2 + 3; sx++) {
      const r = evalHybridShiftLevel(pyr.l4, reg, sx, sy, minVar);
      if (r.score > c4Best) {
        c4Best = r.score;
        c4x = sx;
        c4y = sy;
      }
    }
  }

  let fx = c4x * 2;
  let fy = c4y * 2;
  let fBest = -1;
  let fIso = 0;
  for (let sy = c4y * 2 - 2; sy <= c4y * 2 + 2; sy++) {
    for (let sx = c4x * 2 - 2; sx <= c4x * 2 + 2; sx++) {
      const r = evalHybridShiftLevel(pyr.l2, reg, sx, sy, minVar);
      if (r.score > fBest) {
        fBest = r.score;
        fx = sx;
        fy = sy;
        fIso = r.iso;
      }
    }
  }

  // Raffinement sous-pixel parabolique sur X et Y
  const cYm = evalHybridShiftLevel(pyr.l2, reg, fx, fy - 1, minVar).score;
  const cYp = evalHybridShiftLevel(pyr.l2, reg, fx, fy + 1, minVar).score;
  const denomY = cYm - 2 * fBest + cYp;
  const subY = denomY < -1e-5 ? Math.max(-0.5, Math.min(0.5, (0.5 * (cYm - cYp)) / denomY)) : 0;

  const cXm = evalHybridShiftLevel(pyr.l2, reg, fx - 1, fy, minVar).score;
  const cXp = evalHybridShiftLevel(pyr.l2, reg, fx + 1, fy, minVar).score;
  const denomX = cXm - 2 * fBest + cXp;
  const subX = denomX < -1e-5 ? Math.max(-0.5, Math.min(0.5, (0.5 * (cXm - cXp)) / denomX)) : 0;

  const dx1080 = Math.round((fx + subX) * scaleX1080);
  const dy1080 = Math.round((fy + subY) * scaleY1080);
  const mag1080 = Math.round(Math.hypot(dx1080, dy1080));
  const peakClamped = Math.max(0, fBest);
  const gain = peakClamped - alignedClamped;
  const shifted = fIso >= minIso && peakClamped >= minPeak && gain >= minGain && mag1080 >= minMag;

  return {
    region: reg.name,
    dx1080: shifted ? dx1080 : 0,
    dy1080: shifted ? dy1080 : 0,
    mag1080: shifted ? mag1080 : 0,
    peakScore: roundTo(peakClamped, 3),
    alignedScore: roundTo(alignedClamped, 3),
    gain: roundTo(Math.max(0, gain), 3),
    isotropy: roundTo(fIso, 3),
    shifted,
  };
}

export function detectRegionalShifts(
  pyr: ShiftPyramid,
  regions: readonly NamedRegion[] = DEFAULT_SHIFT_REGIONS,
): RegionalShiftSummary {
  const allRegions: RegionShiftResult[] = [];
  let best: RegionShiftResult = {
    region: "none",
    dx1080: 0,
    dy1080: 0,
    mag1080: 0,
    peakScore: 0,
    alignedScore: 0,
    gain: 0,
    isotropy: 0,
    shifted: false,
  };
  for (const reg of regions) {
    const res = evaluateRegionShift(pyr, reg, {
      minPeakScore: 0.62,
      minGain: 0.22,
      minShiftPx1080: 25,
      minIsotropy: 0.16,
      minVar: 65,
    });
    allRegions.push(res);
    if (res.shifted && res.gain > best.gain) {
      best = res;
    }
  }
  return { ...best, allRegions };
}

/** Convertit un rectangle DOM en boîte normalisée `[0..1]` dans le repère de la scène. */
export function stageRectToNormalizedBbox(
  rect: { left: number; top: number; width: number; height: number },
  stageRect: { left: number; top: number; width: number; height: number },
): NormalizedRect | null {
  if (stageRect.width <= 0 || stageRect.height <= 0 || rect.width <= 0 || rect.height <= 0) {
    return null;
  }
  const x0 = Math.max(0, Math.min(1, (rect.left - stageRect.left) / stageRect.width));
  const y0 = Math.max(0, Math.min(1, (rect.top - stageRect.top) / stageRect.height));
  const x1 = Math.max(0, Math.min(1, (rect.left + rect.width - stageRect.left) / stageRect.width));
  const y1 = Math.max(0, Math.min(1, (rect.top + rect.height - stageRect.top) / stageRect.height));
  if (x1 - x0 < 0.05 || y1 - y0 < 0.05) return null;
  return {
    x0: roundTo(x0, 4),
    y0: roundTo(y0, 4),
    x1: roundTo(x1, 4),
    y1: roundTo(y1, 4),
  };
}

function computeRoiEdgeCosine(
  sobA: SobelGradients,
  sobB: SobelGradients,
  mask: Uint8Array,
  width: number,
  height: number,
  bbox: NormalizedRect,
): number {
  const r0 = Math.max(2, Math.floor(bbox.y0 * height));
  const r1 = Math.min(height - 2, Math.ceil(bbox.y1 * height));
  const c0 = Math.max(2, Math.floor(bbox.x0 * width));
  const c1 = Math.min(width - 2, Math.ceil(bbox.x1 * width));
  let dot = 0;
  let nA = 0;
  let nB = 0;
  for (let row = r0; row < r1; row++) {
    const off = row * width;
    for (let col = c0; col < c1; col++) {
      const i = off + col;
      if (mask[i]) continue;
      const mA = sobA.mag[i]!;
      const mB = sobB.mag[i]!;
      if (mA < 20 && mB < 20) continue;
      const d = sobA.gx[i]! * sobB.gx[i]! + sobA.gy[i]! * sobB.gy[i]!;
      if (d > 0) dot += d;
      nA += mA * mA;
      nB += mB * mB;
    }
  }
  return nA > 1 && nB > 1 ? roundTo(Math.min(100, (dot / Math.sqrt(nA * nB)) * 100), 2) : 100;
}

/** Formate un diagnostic sprite lisible en français (ex. `sprite #2 (hero) décalé de +148 px en Y`). */
export function formatSpriteDiagnosticFr(
  index1Based: number,
  storage: string,
  dx1080: number,
  dy1080: number,
  shifted: boolean,
  edgeCosPct: number,
): string {
  const label = storage || `calque-${index1Based}`;
  if (!shifted) {
    return `sprite #${index1Based} (${label}) aligné (EdgeCos ${edgeCosPct.toFixed(1)}%)`;
  }
  const parts: string[] = [];
  if (Math.abs(dy1080) >= 12) parts.push(`${dy1080 >= 0 ? "+" : ""}${dy1080} px en Y`);
  if (Math.abs(dx1080) >= 12) parts.push(`${dx1080 >= 0 ? "+" : ""}${dx1080} px en X`);
  if (parts.length === 0) parts.push(`${dy1080 >= 0 ? "+" : ""}${dy1080} px`);
  return `sprite #${index1Based} (${label}) décalé de ${parts.join(", ")}`;
}

export function diagnoseSpriteRois(
  pyr: ShiftPyramid,
  sobWeb: SobelGradients,
  sobRef: SobelGradients,
  mask: Uint8Array,
  width: number,
  height: number,
  sprites: readonly SpriteDomBbox[],
): SpriteRoiDiagnostic[] {
  const results: SpriteRoiDiagnostic[] = [];
  for (let idx = 0; idx < sprites.length; idx++) {
    const sp = sprites[idx]!;
    // Garde une marge verticale utile (hors lianes 6 %) et rejette les boîtes minuscules
    const clamped: NormalizedRect = {
      x0: Math.max(0.02, Math.min(0.95, sp.bbox.x0)),
      y0: Math.max(0.06, Math.min(0.9, sp.bbox.y0)),
      x1: Math.max(0.05, Math.min(0.98, sp.bbox.x1)),
      y1: Math.max(0.1, Math.min(0.94, sp.bbox.y1)),
    };
    if (clamped.x1 - clamped.x0 < 0.08 || clamped.y1 - clamped.y0 < 0.08) continue;
    const shift = evaluateRegionShift(
      pyr,
      { name: sp.storage || sp.id, ...clamped },
      { minPeakScore: 0.5, minGain: 0.16, minShiftPx1080: 25, minIsotropy: 0.12, minVar: 55 },
    );
    const edgeCosPct = computeRoiEdgeCosine(sobWeb, sobRef, mask, width, height, clamped);
    const index1 = idx + 1;
    results.push({
      index: index1,
      id: sp.id,
      storage: sp.storage,
      bbox: clamped,
      dx1080: shift.dx1080,
      dy1080: shift.dy1080,
      mag1080: shift.mag1080,
      peakScore: shift.peakScore,
      alignedScore: shift.alignedScore,
      gain: shift.gain,
      isotropy: shift.isotropy,
      edgeCosPct,
      shifted: shift.shifted,
      summary: formatSpriteDiagnosticFr(index1, sp.storage, shift.dx1080, shift.dy1080, shift.shifted, edgeCosPct),
    });
  }
  return results;
}

/**
 * Analyse complète v2 d'une paire d'images RGB24 (Web vs Référence).
 * Calibrée sur le jeu de 16 paires réelles (AUC 0,938 brut / 1,000 audité).
 */
export function analyzeFramePairV2(
  webRgb: Uint8Array,
  refRgb: Uint8Array,
  width: number,
  height: number,
  opts: AnalyzeFrameV2Options = {},
): FrameAnalysisV2 {
  const { y: yW, sat: satW } = rgbToLumaAndSat(webRgb, width, height);
  const { y: yP, sat: satP } = rgbToLumaAndSat(refRgb, width, height);

  let mask: Uint8Array;
  if (opts.disableTextMask) {
    mask = createStaticChromeMask(width, height);
  } else {
    const maskRef = detectTextMaskRidge(yP, satP, width, height, { includeStaticChrome: true });
    if (opts.zeroTextWeb) {
      mask = maskRef;
    } else {
      const maskWeb = detectTextMaskRidge(yW, satW, width, height, { includeStaticChrome: true });
      mask = combineMasks(maskWeb, maskRef);
    }
  }

  let maskedPx = 0;
  for (let i = 0; i < mask.length; i++) maskedPx += mask[i]!;
  const maskedPct = roundTo((maskedPx / Math.max(1, mask.length)) * 100, 1);

  const affine = affineNormalizeLumaIrls(yW, yP, mask);
  const ssimM = computeMaskedSsimMetrics(yW, affine.yNorm, mask, width, height);
  const sobW = computeSobelGradients(yW, width, height);
  const sobP = computeSobelGradients(affine.yNorm, width, height);
  const gradM = computeMaskedGradientMetrics(sobW, sobP, mask, width, height);

  let shift: RegionShiftResult = {
    region: "none",
    dx1080: 0,
    dy1080: 0,
    mag1080: 0,
    peakScore: 0,
    alignedScore: 0,
    gain: 0,
    isotropy: 0,
    shifted: false,
  };
  let spriteDiagnostics: SpriteRoiDiagnostic[] = [];

  if (!opts.skipShiftSearch && width >= 64 && height >= 36) {
    const pyr = buildShiftPyramid(yW, affine.yNorm, mask, width, height);
    if (opts.sprites && opts.sprites.length > 0) {
      spriteDiagnostics = diagnoseSpriteRois(pyr, sobW, sobP, mask, width, height, opts.sprites);
      let worstSprite: SpriteRoiDiagnostic | undefined;
      for (const sprite of spriteDiagnostics) {
        if (sprite.shifted && (!worstSprite || sprite.gain > worstSprite.gain)) worstSprite = sprite;
      }
      if (worstSprite) {
        shift = {
          region: worstSprite.storage || worstSprite.id,
          dx1080: worstSprite.dx1080,
          dy1080: worstSprite.dy1080,
          mag1080: worstSprite.mag1080,
          peakScore: worstSprite.peakScore,
          alignedScore: worstSprite.alignedScore,
          gain: worstSprite.gain,
          isotropy: worstSprite.isotropy,
          shifted: true,
        };
      }
    } else {
      const regShift = detectRegionalShifts(pyr);
      shift = {
        region: regShift.region,
        dx1080: regShift.dx1080,
        dy1080: regShift.dy1080,
        mag1080: regShift.mag1080,
        peakScore: regShift.peakScore,
        alignedScore: regShift.alignedScore,
        gain: regShift.gain,
        isotropy: regShift.isotropy,
        shifted: regShift.shifted,
      };
    }
  }

  const shiftPen = shift.shifted ? Math.min(50, shift.gain * 65) : 0;
  const hybridScorePct = roundTo(
    Math.max(
      0,
      Math.min(
        100,
        0.45 * gradM.edgeCosPct + 0.3 * gradM.tileWorst2EdgeCosPct + 0.25 * ssimM.tileWorst3SsimPct - shiftPen,
      ),
    ),
    2,
  );

  const threshold = opts.hybridThresholdPct ?? V2_DEFAULT_HYBRID_THRESHOLD;
  const reasons: string[] = [];
  const shiftedSprites = spriteDiagnostics.filter((s) => s.shifted);
  if (shiftedSprites.length > 0) {
    for (const sp of shiftedSprites) reasons.push(sp.summary);
  } else if (shift.shifted) {
    const axis: string[] = [];
    if (Math.abs(shift.dy1080) >= 12) axis.push(`${shift.dy1080 >= 0 ? "+" : ""}${shift.dy1080} px en Y`);
    if (Math.abs(shift.dx1080) >= 12) axis.push(`${shift.dx1080 >= 0 ? "+" : ""}${shift.dx1080} px en X`);
    reasons.push(`zone ${shift.region} décalée de ${axis.join(", ")} (pic ${shift.peakScore.toFixed(2)})`);
  }
  if (hybridScorePct < threshold) {
    reasons.push(`score hybride ${hybridScorePct.toFixed(1)}% < ${threshold}%`);
  }
  if (gradM.gmsMeanPct < 80 && gradM.edgeCosPct < 38) {
    reasons.push(`structure contours faible (GMS ${gradM.gmsMeanPct.toFixed(1)}%, EdgeCos ${gradM.edgeCosPct.toFixed(1)}%)`);
  }

  const flagged = reasons.length > 0;
  const diagnosticSummary = flagged
    ? reasons.join(" ; ")
    : `aligné (Hybride ${hybridScorePct.toFixed(1)}%, GMS ${gradM.gmsMeanPct.toFixed(1)}%, EdgeCos ${gradM.edgeCosPct.toFixed(1)}%)`;

  return {
    width,
    height,
    maskedPct,
    affineA: roundTo(affine.a, 3),
    affineB: roundTo(affine.b, 2),
    ssimMaskedPct: ssimM.globalSsimPct,
    tileP10SsimPct: ssimM.tileP10SsimPct,
    tileWorst3SsimPct: ssimM.tileWorst3SsimPct,
    gmsMeanPct: gradM.gmsMeanPct,
    gmsdPct: gradM.gmsdPct,
    edgeCosPct: gradM.edgeCosPct,
    tileWorst2EdgeCosPct: gradM.tileWorst2EdgeCosPct,
    shift,
    spriteDiagnostics,
    hybridScorePct,
    flagged,
    reasons,
    diagnosticSummary,
  };
}

// Piste 4 : Empreinte gradients 16×9, Viterbi DP monotone, steady-state & panoramiques

/** Calcule une grille 16×9 d'énergie de gradients Sobel (0..255) sur une miniature RGB (ex. 64×36). */
export function computeEdgeGrid16x9(rgb: Uint8Array, width = 64, height = 36): number[] {
  const gw = 16;
  const gh = 9;
  const luma = new Float32Array(width * height);
  for (let i = 0; i < width * height; i++) {
    const p = i * 3;
    luma[i] = 0.299 * rgb[p]! + 0.587 * rgb[p + 1]! + 0.114 * rgb[p + 2]!;
  }
  const mag = new Float32Array(width * height);
  for (let y = 1; y < height - 1; y++) {
    const off = y * width;
    for (let x = 1; x < width - 1; x++) {
      const i = off + x;
      const gx =
        -luma[i - width - 1]! +
        luma[i - width + 1]! -
        2 * luma[i - 1]! +
        2 * luma[i + 1]! -
        luma[i + width - 1]! +
        luma[i + width + 1]!;
      const gy =
        -luma[i - width - 1]! -
        2 * luma[i - width]! -
        luma[i - width + 1]! +
        luma[i + width - 1]! +
        2 * luma[i + width]! +
        luma[i + width + 1]!;
      mag[i] = Math.min(255, Math.hypot(gx, gy) * 0.35);
    }
  }
  const cw = width / gw;
  const ch = height / gh;
  const grid = new Array<number>(gw * gh);
  for (let gy0 = 0; gy0 < gh; gy0++) {
    for (let gx0 = 0; gx0 < gw; gx0++) {
      let sum = 0;
      let cnt = 0;
      const y0 = Math.floor(gy0 * ch);
      const y1 = Math.floor((gy0 + 1) * ch);
      const x0 = Math.floor(gx0 * cw);
      const x1 = Math.floor((gx0 + 1) * cw);
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          sum += mag[y * width + x]!;
          cnt++;
        }
      }
      grid[gy0 * gw + gx0] = Math.round(sum / Math.max(1, cnt));
    }
  }
  return grid;
}

export type IndexedFrameLike = {
  sig: readonly number[];
  edgeSig?: readonly number[];
  luma: number;
  motion: number;
  dx?: number;
  dy?: number;
};

/** Vérifie si une frame de référence est visuellement stabilisée (hors fondu ou coupe). */
export function isSteadyRefFrame(
  refFrames: readonly IndexedFrameLike[],
  idx: number,
  radius = 2,
  motionThreshold = 1.4,
): boolean {
  const lo = Math.max(0, idx - radius);
  const hi = Math.min(refFrames.length - 1, idx + radius);
  for (let i = lo; i <= hi; i++) {
    if ((refFrames[i]?.motion ?? 0) > motionThreshold) return false;
  }
  return true;
}

/** Distance visuelle multi-caractéristiques (RGB 16×9 + Gradients 16×9 si disponibles, 0..255). */
export function multiFeatureDistance(
  a: IndexedFrameLike,
  b: IndexedFrameLike,
  cellWeights: readonly number[],
): number {
  const cells = Math.min(cellWeights.length, Math.floor(a.sig.length / 3), Math.floor(b.sig.length / 3));
  let rgbSum = 0;
  let wSum = 0;
  for (let c = 0; c < cells; c++) {
    const w = cellWeights[c]!;
    const i = c * 3;
    const d = (Math.abs(a.sig[i]! - b.sig[i]!) + Math.abs(a.sig[i + 1]! - b.sig[i + 1]!) + Math.abs(a.sig[i + 2]! - b.sig[i + 2]!)) / 3;
    rgbSum += d * w;
    wSum += w;
  }
  const rgbDist = wSum > 0 ? rgbSum / wSum : 255;

  if (!a.edgeSig || !b.edgeSig || a.edgeSig.length < cells || b.edgeSig.length < cells) {
    return rgbDist;
  }
  let edgeSum = 0;
  for (let c = 0; c < cells; c++) {
    edgeSum += Math.abs(a.edgeSig[c]! - b.edgeSig[c]!) * cellWeights[c]!;
  }
  const edgeDist = wSum > 0 ? edgeSum / wSum : 255;
  return 0.65 * rgbDist + 0.35 * edgeDist;
}

export type ViterbiClipInput = {
  /** Frames clés représentatives du segment web (début, milieu, fin ou ancre stable). */
  frames: readonly IndexedFrameLike[];
  /** Vrai si le clip est une pause/état stable (active le bonus steady-state côté référence). */
  preferSteady?: boolean;
  /** Vrai si le clip est un écran uni noir/blanc (poids d'émission réduit pour éviter les sauts). */
  isSolid?: boolean;
};

export type ViterbiAlignmentOptions = {
  fps: number;
  cellWeights: readonly number[];
  /** Indice de départ minimum dans `refFrames` (ex. `--align-from`). */
  startMinRefF?: number;
  /** Pas de sous-échantillonnage temporel des états candidats (défaut 2 frames = 0,4 s à 5 fps). */
  stride?: number;
  /** Avance maximale autorisée entre deux clips consécutifs en secondes (défaut 420 s). */
  maxForwardGapSec?: number;
  /** Tolérance de léger retour arrière en secondes pour clips chevauchants (défaut 2 s). */
  maxBackwardTolSec?: number;
};

/**
 * Aligne globalement une séquence ordonnée de clips Web sur la vidéo de référence
 * par programmation dynamique (Viterbi DP monotone).
 * Élimine les dérives cumulées et les sauts aberrants sur les décors répétés.
 */
export function viterbiAlignClips(
  clips: readonly ViterbiClipInput[],
  refFrames: readonly IndexedFrameLike[],
  opts: ViterbiAlignmentOptions,
): number[] {
  const K = clips.length;
  const T = refFrames.length;
  if (K === 0 || T === 0) return [];

  const stride = Math.max(1, opts.stride ?? 2);
  const startMin = Math.max(0, Math.min(T - 1, opts.startMinRefF ?? 0));
  const states: number[] = [];
  for (let t = startMin; t < T; t += stride) states.push(t);
  const S = states.length;
  if (S === 0) return new Array<number>(K).fill(startMin);

  const fps = Math.max(1, opts.fps);
  const maxFwdStates = Math.max(10, Math.ceil(((opts.maxForwardGapSec ?? 420) * fps) / stride));
  const maxBackStates = Math.max(0, Math.ceil(((opts.maxBackwardTolSec ?? 2) * fps) / stride));

  // Pré-calcul de la stabilité des états de référence
  const steadyState = new Uint8Array(S);
  for (let s = 0; s < S; s++) {
    steadyState[s] = isSteadyRefFrame(refFrames, states[s]!, 2, 1.4) ? 1 : 0;
  }

  // Coût d'émission pour chaque (clip k, état s)
  const emission = (k: number, s: number): number => {
    const clip = clips[k]!;
    const len = clip.frames.length;
    if (len === 0) return 0;
    const t0 = states[s]!;
    const tMid = Math.min(T - 1, t0 + Math.floor(len / 2));
    const tEnd = Math.min(T - 1, t0 + len - 1);
    const d =
      multiFeatureDistance(clip.frames[0]!, refFrames[t0]!, opts.cellWeights) * 0.3 +
      multiFeatureDistance(clip.frames[Math.floor(len / 2)]!, refFrames[tMid]!, opts.cellWeights) * 0.4 +
      multiFeatureDistance(clip.frames[len - 1]!, refFrames[tEnd]!, opts.cellWeights) * 0.3;
    const steadyPenalty = clip.preferSteady && !steadyState[s] ? 5.5 : 0;
    // Les clips unis (fondu noir/blanc) ne doivent pas dicter de grands sauts temporels
    return (clip.isSolid ? d * 0.25 : d) + steadyPenalty;
  };

  let prevCost = new Float64Array(S);
  const backptr = new Int32Array(K * S);

  for (let s = 0; s < S; s++) {
    prevCost[s] = emission(0, s);
    backptr[s] = -1;
  }

  for (let k = 1; k < K; k++) {
    const curCost = new Float64Array(S);
    const rowOff = k * S;
    for (let s = 0; s < S; s++) {
      const em = emission(k, s);
      const pLo = Math.max(0, s - maxFwdStates);
      const pHi = Math.min(S - 1, s + maxBackStates);
      let bestPrev = pLo;
      let bestVal = Infinity;
      for (let p = pLo; p <= pHi; p++) {
        const dtSec = ((states[s]! - states[p]!) / fps);
        let trans = 0;
        if (dtSec < 0) {
          // Légère pénalité sur les micro-retours arrière
          trans = Math.abs(dtSec) * 6.0;
        } else if (dtSec > 120) {
          // Pénalité progressive au-delà de 2 min d'écart entre clips consécutifs
          trans = ((dtSec - 120) / 60) * 3.5;
        }
        const cand = prevCost[p]! + trans;
        if (cand < bestVal) {
          bestVal = cand;
          bestPrev = p;
        }
      }
      curCost[s] = bestVal + em;
      backptr[rowOff + s] = bestPrev;
    }
    prevCost = curCost;
  }

  // Backtracking du meilleur chemin global
  let bestEnd = 0;
  for (let s = 1; s < S; s++) {
    if (prevCost[s]! < prevCost[bestEnd]!) bestEnd = s;
  }
  const path = new Array<number>(K);
  let cur = bestEnd;
  for (let k = K - 1; k >= 0; k--) {
    path[k] = states[cur]!;
    const prev = backptr[k * S + cur]!;
    cur = prev >= 0 ? prev : cur;
  }
  return path;
}

/** Retourne les 3 indices d'ancre `(t0, t0.5, t1)` pour évaluer un panoramique ou une animation longue. */
export function samplePanAnchorIndices(length: number): [number, number, number] {
  if (length <= 1) return [0, 0, 0];
  return [0, Math.floor((length - 1) / 2), length - 1];
}

/**
 * Évalue la cohérence d'un panoramique long entre Web et Référence via ses 3 phases normalisées `(t0, t0.5, t1)`
 * et l'accord de direction du flux optique `(dx, dy)`.
 */
export function evaluatePanPhaseScore(
  webFrames: readonly IndexedFrameLike[],
  refFrames: readonly IndexedFrameLike[],
  cellWeights: readonly number[],
): { phaseVisualScore: number; flowDirectionScore: number; panScore: number } {
  if (webFrames.length === 0 || refFrames.length === 0) {
    return { phaseVisualScore: 0, flowDirectionScore: 0, panScore: 0 };
  }
  const [w0, wMid, w1] = samplePanAnchorIndices(webFrames.length);
  const [r0, rMid, r1] = samplePanAnchorIndices(refFrames.length);
  const d0 = multiFeatureDistance(webFrames[w0]!, refFrames[r0]!, cellWeights);
  const dM = multiFeatureDistance(webFrames[wMid]!, refFrames[rMid]!, cellWeights);
  const d1 = multiFeatureDistance(webFrames[w1]!, refFrames[r1]!, cellWeights);
  const meanDist = (d0 + dM + d1) / 3;
  const phaseVisualScore = Math.max(0, Math.min(100, Math.round((1 - meanDist / 90) * 100)));

  const meanVec = (list: readonly IndexedFrameLike[]): { dx: number; dy: number } => {
    let sx = 0;
    let sy = 0;
    for (const f of list) {
      sx += f.dx ?? 0;
      sy += f.dy ?? 0;
    }
    return { dx: sx / list.length, dy: sy / list.length };
  };
  const vW = meanVec(webFrames);
  const vR = meanVec(refFrames);
  const mW = Math.hypot(vW.dx, vW.dy);
  const mR = Math.hypot(vR.dx, vR.dy);
  let flowDirectionScore = 100;
  if (mW > 0.15 && mR > 0.15) {
    const cos = Math.max(-1, Math.min(1, (vW.dx * vR.dx + vW.dy * vR.dy) / (mW * mR)));
    flowDirectionScore = Math.round(((cos + 1) / 2) * 100);
  } else if (mW > 0.4 || mR > 0.4) {
    flowDirectionScore = 35;
  }
  const panScore = Math.round(phaseVisualScore * 0.65 + flowDirectionScore * 0.35);
  return { phaseVisualScore, flowDirectionScore, panScore };
}
