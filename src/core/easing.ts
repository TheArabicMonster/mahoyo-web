/**
 * Accélération des interpolations d'une timeline (3e indicateur des keyframes, `accel`).
 *
 * Le jeu d'origine anime ses panoramiques, mouvements et fondus par interpolation
 * linéaire, sauf quand une ligne porte une accélération non nulle (valeurs observées :
 * 2, 3, 7 et 20). La formule exacte du jeu n'est pas connue ; on retient la convention de
 * KiriKiri pour `accel` (0 = vitesse constante, positif = accélération, négatif =
 * décélération) avec une loi de puissance :
 *
 *   k = 1 + ln(1 + |accel|)
 *   accel > 0 (départ lent)    : p(t) = t^k
 *   accel < 0 (arrivée douce)  : p(t) = 1 - (1 - t)^k
 *   accel = 0                  : p(t) = t
 *
 * `k` croît doucement avec |accel| (accel 3 -> 2,4 ; 7 -> 3,1 ; 20 -> 4,0) : un `accel` de 20
 * ne fige pas l'image pendant des secondes, et la courbe est continue en 0.
 * Ce module est pur : le runtime et le renderer l'utilisent avec les mêmes fonctions.
 */

/** Exposant de la loi de puissance pour une accélération donnée (1 si nulle). */
export function easeExponent(accel: number): number {
  return 1 + Math.log(1 + Math.abs(accel));
}

/** Progression eased dans [0, 1] pour une progression linéaire `t` dans [0, 1]. */
export function easeProgress(accel: number, t: number): number {
  const x = t <= 0 ? 0 : t >= 1 ? 1 : t;
  if (!accel || !Number.isFinite(accel)) return x;
  const k = easeExponent(accel);
  return accel > 0 ? Math.pow(x, k) : 1 - Math.pow(1 - x, k);
}

/** Nombre d'échantillons d'une fonction CSS `linear()`. */
const CSS_SAMPLES = 24;

let linearSupported: boolean | undefined;

/** Le navigateur comprend-il `linear(…)` comme fonction d'accélération CSS ? */
function supportsCssLinear(): boolean {
  if (linearSupported === undefined) {
    linearSupported =
      typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("transition-timing-function", "linear(0, 1)");
  }
  return linearSupported;
}

/**
 * Fonction d'accélération CSS d'une transition. `from` est la fraction (0..1) déjà
 * parcourue : la fonction décrit alors la queue de la courbe, ramenée à [0, 1] (un fond
 * qui poursuit son panoramique en s'effaçant).
 * Sans `linear()` (vieux navigateur), retombe sur `ease-in` / `ease-out` ; accélération
 * nulle : `linear`.
 */
export function cssEasing(accel: number, from = 0): string {
  if (!accel || !Number.isFinite(accel)) return "linear";
  if (!supportsCssLinear()) return accel > 0 ? "ease-in" : "ease-out";
  const p0 = easeProgress(accel, from);
  const span = 1 - p0;
  const points: string[] = [];
  for (let i = 0; i <= CSS_SAMPLES; i++) {
    const t = from + ((1 - from) * i) / CSS_SAMPLES;
    const y = span > 1e-9 ? (easeProgress(accel, t) - p0) / span : i / CSS_SAMPLES;
    points.push(String(Math.round(y * 10000) / 10000));
  }
  return `linear(${points.join(", ")})`;
}

/**
 * Courbes CSS des modes d'easing TLA utilisés dans `keys=(time, mode, interp, ...)`
 * des commandes `@fgact` / `@bgact` / `@partbgact` de Mahoyo (corpus 224 scripts : uniquement
 * des entiers positifs par groupes de 4 = In / Out / InOut) :
 * - 0 : linéaire
 * - 2 / 3 / 4 : Quad In / Out / InOut (3 = 2 068 occurrences, courbe dominante)
 * - 6 / 7 / 8 : Cubic In / Out / InOut (8 = tirage de rideau `1-1.ks:104`)
 * - 10 / 11 / 12 : Quart In / Out / InOut
 * - 14 / 15 / 16 : Quint In / Out / InOut
 * - 18 / 19 / 20 : Sine In / Out / InOut (20 : derniers panoramiques de l'ouverture)
 *
 * Le moteur passe ce numéro à `Equations.dll` (courbes Caurina, `keyframeactionhandler.tjs` :
 * `USE_EQUATIONS=1`). `dashmoveroutine.tjs` confirme 2, 3, 6 et 7 ; la suite est déduite de l'ordre
 * Caurina (In, Out, InOut, OutIn par famille), la DLL n'ayant pas été lue.
 */
const TLA_EASING_BEZIER: Record<number, string> = {
  2: "cubic-bezier(0.55, 0.085, 0.68, 0.53)", // Quad In
  3: "cubic-bezier(0.25, 0.46, 0.45, 0.94)", // Quad Out
  4: "cubic-bezier(0.455, 0.03, 0.515, 0.955)", // Quad InOut
  6: "cubic-bezier(0.55, 0.055, 0.675, 0.19)", // Cubic In
  7: "cubic-bezier(0.215, 0.61, 0.355, 1)", // Cubic Out
  8: "cubic-bezier(0.645, 0.045, 0.355, 1)", // Cubic InOut
  10: "cubic-bezier(0.895, 0.03, 0.685, 0.22)", // Quart In
  11: "cubic-bezier(0.165, 0.84, 0.44, 1)", // Quart Out
  12: "cubic-bezier(0.77, 0, 0.175, 1)", // Quart InOut
  14: "cubic-bezier(0.755, 0.05, 0.855, 0.06)", // Quint In
  15: "cubic-bezier(0.23, 1, 0.32, 1)", // Quint Out
  16: "cubic-bezier(0.86, 0, 0.07, 1)", // Quint InOut
  18: "cubic-bezier(0.47, 0, 0.745, 0.715)", // Sine In
  19: "cubic-bezier(0.39, 0.575, 0.565, 1)", // Sine Out
  20: "cubic-bezier(0.445, 0.05, 0.55, 0.95)", // Sine InOut
};

/** Progression [0, 1] d'un mode d'easing TLA (`keys=` colonne 1) au temps normalisé `t`. */
export function tlaProgress(mode: number, t: number): number {
  const x = t <= 0 ? 0 : t >= 1 ? 1 : t;
  if (!mode || !Number.isFinite(mode)) return x;
  if (mode < 0) return easeProgress(mode, x);
  switch (mode) {
    case 2:
      return x * x; // Quad In
    case 3:
      return 1 - (1 - x) ** 2; // Quad Out
    case 4:
      return x < 0.5 ? 2 * x * x : 1 - ((-2 * x + 2) ** 2) / 2; // Quad InOut
    case 6:
      return x ** 3; // Cubic In
    case 7:
      return 1 - (1 - x) ** 3; // Cubic Out
    case 8:
      return x < 0.5 ? 4 * x ** 3 : 1 - ((-2 * x + 2) ** 3) / 2; // Cubic InOut
    case 10:
      return x ** 4; // Quart In
    case 11:
      return 1 - (1 - x) ** 4; // Quart Out
    case 12:
      return x < 0.5 ? 8 * x ** 4 : 1 - ((-2 * x + 2) ** 4) / 2; // Quart InOut
    case 14:
      return x ** 5; // Quint In
    case 15:
      return 1 - (1 - x) ** 5; // Quint Out
    case 16:
      return x < 0.5 ? 16 * x ** 5 : 1 - ((-2 * x + 2) ** 5) / 2; // Quint InOut
    case 18:
      return 1 - Math.cos((x * Math.PI) / 2); // Sine In
    case 19:
      return Math.sin((x * Math.PI) / 2); // Sine Out
    case 20:
      return (1 - Math.cos(x * Math.PI)) / 2; // Sine InOut
    default:
      return 1 - (1 - x) ** 2; // Repli ease-out
  }
}

/**
 * Convertit un identifiant d'easing TLA (`keys=` colonne 1) en fonction d'easing CSS/WAAPI.
 * Si `from > 0`, échantillonne la queue de la courbe sur `[from, 1]` (poursuite de panoramique
 * pendant un fondu croisé).
 */
export function tlaEasingCss(mode: number, from = 0): string {
  if (!mode || !Number.isFinite(mode)) return "linear";
  if (mode < 0) return cssEasing(mode, from);
  if (from <= 0) return TLA_EASING_BEZIER[mode] ?? "ease-out";
  if (!supportsCssLinear()) return TLA_EASING_BEZIER[mode] ?? "ease-out";
  const p0 = tlaProgress(mode, from);
  const span = 1 - p0;
  const points: string[] = [];
  for (let i = 0; i <= CSS_SAMPLES; i++) {
    const t = from + ((1 - from) * i) / CSS_SAMPLES;
    const y = span > 1e-9 ? (tlaProgress(mode, t) - p0) / span : i / CSS_SAMPLES;
    points.push(String(Math.round(y * 10000) / 10000));
  }
  return `linear(${points.join(", ")})`;
}
