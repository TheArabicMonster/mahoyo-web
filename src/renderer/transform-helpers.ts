/**
 * Helpers de construction des chaînes CSS `transform` pour le renderer.
 *
 * Tous les sprites (simples et partbg wrapper) sont centrés sur leur point
 * d'ancrage via `translate(-50%, -50%)`. L'image interne d'un partbg est
 * décalée selon le repère source avec un signe négatif, conformément au
 * document de sémantique §4.
 */

/**
 * Transform d'un sprite simple ou d'un wrapper partbg (centrage + rotation + zoom).
 *
 * Par défaut (`aorder=mr` de KiriKiri), la mise à l'échelle s'applique avant la rotation
 * (`rotate() scale()` en CSS, lu de droite à gauche). Avec `aorder="rm"`, la rotation s'applique
 * avant la mise à l'échelle (`scale() rotate()` en CSS) : critique dès que `zoomx < 0` ou
 * `zoomx !== zoomy` (ex. `2-2.ks:636-640`).
 */
export function spriteTransform(props: {
  zoomx?: number;
  zoomy?: number;
  rotate?: number;
  aorder?: "rm";
}): string {
  const { zoomx = 1, zoomy = 1, rotate = 0, aorder } = props;
  if (aorder === "rm") {
    return `translate(-50%, -50%) scale(${zoomx}, ${zoomy}) rotate(${rotate}deg)`;
  }
  return `translate(-50%, -50%) rotate(${rotate}deg) scale(${zoomx}, ${zoomy})`;
}

/**
 * Pivot de l'image interne d'un partbg. L'image est posée en (-srcleft, -srctop) puis zoomée et
 * tournée autour de ce pivot ; par défaut le centre de l'image (#169 : un pivot au coin haut gauche
 * repoussait les `srcleft`/`srctop` négatifs dans le coin de la fenêtre).
 * Valeurs (`srcafx`/`srcafy`, `partbgplugin.tjs` `calcSrcAfx`) dans le repère de
 * l'image native : nombre = px ; `left`/`top` = 0, `right`/`bottom` = bord opposé, `center`/`void`
 * ou valeur absente/invalide = centre.
 */
export function partbgOrigin(x?: number | string, y?: number | string): string {
  return [x, y].map(partbgOriginAxis).join(" ");
}

function partbgOriginAxis(v: number | string | undefined): string {
  if (typeof v === "number") return Number.isFinite(v) ? `${v}px` : "50%";
  if (v === "left" || v === "top") return "0%";
  if (v === "right" || v === "bottom") return "100%";
  return "50%";
}

/** Transform de l'image interne d'un partbg (offset source négatif + zoom source, pivot au centre). */
export function partbgInnerTransform(props: {
  srcrotate?: number;
  srcleft?: number;
  srctop?: number;
  srczoomx?: number;
  srczoomy?: number;
}): string {
  const x = -(props.srcleft ?? 0);
  const y = -(props.srctop ?? 0);
  const zx = (props.srczoomx ?? 100) / 100;
  const zy = (props.srczoomy ?? 100) / 100;
  const rotation = props.srcrotate ? ` rotate(${-props.srcrotate}deg)` : "";
  return `translate(${x}px, ${y}px)${rotation} scale(${zx}, ${zy})`;
}

/** Transform du wrapper partbg pour centrer l'élément sur son point d'ancrage. */
export function partbgWrapperTransform(): string {
  return "translate(-50%, -50%)";
}
