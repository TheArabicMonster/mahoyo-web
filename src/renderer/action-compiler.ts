/**
 * Compilateur d'animations KAG → Web Animations API (WAAPI).
 *
 * Prend un `AnimationDef` (issu de `@fgact`/`@movefg`, parsé par
 * `src/kag/action.ts`) et produit des keyframes WAAPI + une liste de
 * changements discrets programmés dans le temps.
 *
 * Sémantique (figée par docs/KAG_MAHOYO_SEMANTICS.md) :
 * - `time` (absolu ms) → `offset` WAAPI (0..1) relatif à la durée totale.
 * - `interp` : `l`=linear, `n`=steps(1, end) palier, `~`=warning (linear).
 * - `accel` d'une keyframe k : accélération du segment k → k+1 (même loi `easeProgress` que les
 *   timelines, rendue en `linear(...)` CSS) ; ignorée pour un palier `n`.
 * - `loop=1` → `iterations: Infinity`.
 * - Props continues (center/vcenter/opacity/zoomx/zoomy/rotate) interpolées.
 * - Props discrètes (storage/effect/contrast/visible/type) appliquées
 *   instantanément au bon moment via un scheduler (pas interpolables).
 * - `absolute` = z-index : appliqué discrètement (pas interpolé).
 */
import type { AnimKeyframe, AnimationDef } from "@/kag/types.js";
import { tlaEasingCss } from "@/core/easing.js";
import { partbgOrigin, partbgInnerTransform, spriteTransform } from "./transform-helpers.js";

/** Un changement discret à appliquer à un instant t (ms). */
export type DiscreteChange = {
  time: number;
  field: "storage" | "effect" | "contrast" | "visible" | "type" | "absolute" | "brightness" | "blurx" | "blury";
  value: string | number | boolean;
};

/** Keyframes WAAPI par cible. */
export type CompiledKeyframes = {
  /** Props du wrapper/sprite principal (center/vcenter/opacity/zoom/rotate). */
  wrapper: Keyframe[];
  /** Props de l'image interne d'un partbg (srcleft/srctop/srczoom). */
  inner: Keyframe[];
};

/** Résultat de la compilation. */
export type CompiledAction = {
  /** Keyframes WAAPI par cible. */
  keyframes: CompiledKeyframes;
  /** Durée totale en ms (temps absolu de la dernière keyframe). */
  duration: number;
  /** Nombre d'itérations : Infinity si loop, sinon 1. */
  iterations: number;
  /** Changements discrets programmés (storage/effect/etc). */
  discrete: DiscreteChange[];
};

/** Variable CSS du fondu de bordure d'un partbg (animable une fois enregistrée en `<length>`). */
export const FEATHER_VAR = "--mh-feather";

const DISCRETE_FIELDS = new Set([
  "storage",
  "effect",
  "contrast",
  "visible",
  "type",
  "absolute",
  "brightness",
  "blurx",
  "blury",
]);

/**
 * Complète chaque keyframe avec les props continues de la keyframe précédente.
 * Garantit que les listes de fonctions transform sont identiques d'une keyframe
 * à l'autre, pour une interpolation WAAPI stable.
 */
export function resolveKeyframes(kfs: readonly AnimKeyframe[]): AnimKeyframe[] {
  const resolved: AnimKeyframe[] = [];
  let prev: AnimKeyframe | null = null;
  for (const rawKf of kfs) {
    const kf = { ...rawKf };
    if (kf.zoomx === undefined && prev?.zoomx !== undefined) kf.zoomx = prev.zoomx;
    if (kf.zoomy === undefined && prev?.zoomy !== undefined) kf.zoomy = prev.zoomy;
    if (kf.rotate === undefined && prev?.rotate !== undefined) kf.rotate = prev.rotate;
    if (kf.afx === undefined && prev?.afx !== undefined) kf.afx = prev.afx;
    if (kf.afy === undefined && prev?.afy !== undefined) kf.afy = prev.afy;
    if (kf.width === undefined && prev?.width !== undefined) kf.width = prev.width;
    if (kf.height === undefined && prev?.height !== undefined) kf.height = prev.height;
    if (kf.bordersize === undefined && prev?.bordersize !== undefined) kf.bordersize = prev.bordersize;
    if (kf.srcafx === undefined && prev?.srcafx !== undefined) kf.srcafx = prev.srcafx;
    if (kf.srcafy === undefined && prev?.srcafy !== undefined) kf.srcafy = prev.srcafy;
    if (kf.srcrotate === undefined && prev?.srcrotate !== undefined) kf.srcrotate = prev.srcrotate;
    if (kf.srcleft === undefined && prev?.srcleft !== undefined) kf.srcleft = prev.srcleft;
    if (kf.srctop === undefined && prev?.srctop !== undefined) kf.srctop = prev.srctop;
    if (kf.srczoomx === undefined && prev?.srczoomx !== undefined) kf.srczoomx = prev.srczoomx;
    if (kf.srczoomy === undefined && prev?.srczoomy !== undefined) kf.srczoomy = prev.srczoomy;
    resolved.push(kf);
    prev = kf;
  }
  return resolved;
}

/**
 * Compile un `AnimationDef` en structure prête pour `Element.animate()`.
 *
 * Retourne `null` si l'animation est vide ou ne dure pas (duration <= 0).
 */
export function compileAction(
  def: AnimationDef,
  offset?: { x: number; y: number },
): CompiledAction | null {
  const kfs = def.keyframes;
  if (kfs.length === 0) return null;
  const total = kfs[kfs.length - 1].time;
  if (total <= 0) {
    // Animation instantanée : on applique juste l'état final, pas de WAAPI.
    return null;
  }

  const ox = offset?.x ?? 0;
  const oy = offset?.y ?? 0;
  const wrapperKeyframes: Keyframe[] = [];
  const innerKeyframes: Keyframe[] = [];
  const discrete: DiscreteChange[] = [];

  const resolved = resolveKeyframes(kfs);
  // Si une keyframe ultérieure anime le transform (zoom/rotate) ou l'opacité, les keyframes
  // initiales qui omettent ces colonnes doivent quand même émettre la valeur neutre : sinon WAAPI
  // hérite du style inline de l'élément, où le runtime a déjà pré-appliqué l'état FINAL.
  const animatesWrapperTransform = resolved.some(
    (kf) => kf.zoomx !== undefined || kf.zoomy !== undefined || kf.rotate !== undefined,
  );
  const animatesWrapperOpacity = resolved.some((kf) => kf.opacity !== undefined);
  const animatesInnerTransform = resolved.some(
    (kf) =>
      kf.srcrotate !== undefined ||
      kf.srcleft !== undefined ||
      kf.srctop !== undefined ||
      kf.srczoomx !== undefined ||
      kf.srczoomy !== undefined,
  );

  for (const kf of resolved) {
    const offset = total > 0 ? kf.time / total : 0;
    const easing = interpToEasing(kf.interp, kf.accel);
    const wrapperFrame: Keyframe = { offset, easing };
    const innerFrame: Keyframe = { offset, easing };

    // Props continues → keyframe WAAPI wrapper (décalées dans le repère du @partbg parent si présent).
    if (kf.center !== undefined) wrapperFrame.left = `${kf.center + ox}px`;
    if (kf.vcenter !== undefined) wrapperFrame.top = `${kf.vcenter + oy}px`;
    if (kf.width !== undefined) wrapperFrame.width = `${kf.width}px`;
    if (kf.height !== undefined) wrapperFrame.height = `${kf.height}px`;
    if (animatesWrapperOpacity) wrapperFrame.opacity = kf.opacity ?? 1;
    // `bordersize` animé : variable CSS enregistrée (`--mh-feather`) lue par le masque de fondu.
    if (kf.bordersize !== undefined) wrapperFrame[FEATHER_VAR] = `${Math.max(0, kf.bordersize)}px`;
    if (animatesWrapperTransform) {
      wrapperFrame.transform = spriteTransform({
        zoomx: kf.zoomx ?? 1,
        zoomy: kf.zoomy ?? 1,
        rotate: kf.rotate,
        aorder: def.aorder,
      });
    }
    if (kf.afx !== undefined && kf.afy !== undefined) {
      wrapperFrame.transformOrigin = `${kf.afx}px ${kf.afy}px`;
    }

    // Props continues spécifiques au crop interne d'un partbg.
    if (kf.srcafx !== undefined || kf.srcafy !== undefined) innerFrame.transformOrigin = partbgOrigin(kf.srcafx, kf.srcafy);
    if (animatesInnerTransform) {
      innerFrame.transform = partbgInnerTransform({
        srcrotate: kf.srcrotate,
        srcleft: kf.srcleft,
        srctop: kf.srctop,
        srczoomx: kf.srczoomx,
        srczoomy: kf.srczoomy,
      });
    }

    // Props discrètes → scheduler.
    for (const field of DISCRETE_FIELDS) {
      const value = (kf as unknown as Record<string, unknown>)[field];
      if (value !== undefined) {
        discrete.push({
          time: kf.time,
          field: field as DiscreteChange["field"],
          value: value as string | number | boolean,
        });
      }
    }

    // N'ajoute la keyframe WAAPI que si elle a au moins une prop continue.
    if (
      wrapperFrame.left !== undefined ||
      wrapperFrame.top !== undefined ||
      wrapperFrame.width !== undefined ||
      wrapperFrame.height !== undefined ||
      wrapperFrame.opacity !== undefined ||
      wrapperFrame[FEATHER_VAR] !== undefined ||
      wrapperFrame.transform !== undefined
    ) {
      wrapperKeyframes.push(wrapperFrame);
    }
    // Un pivot animé seul (srcafx/srcafy) reste une keyframe : il déplace le centre du zoom courant.
    if (innerFrame.transform !== undefined || innerFrame.transformOrigin !== undefined) {
      innerKeyframes.push(innerFrame);
    }
  }

  // WAAPI exige que la 1ʳᵉ keyframe ait offset 0 et la dernière offset 1.
  function normalize(kfs: Keyframe[]) {
    if (kfs.length === 0) return;
    if (kfs[0].offset !== 0) kfs.unshift({ offset: 0, easing: "linear" });
    if (kfs[kfs.length - 1].offset !== 1) kfs.push({ offset: 1, easing: "linear" });
  }
  normalize(wrapperKeyframes);
  normalize(innerKeyframes);

  return {
    keyframes: { wrapper: wrapperKeyframes, inner: innerKeyframes },
    duration: total,
    iterations: def.loop ? Infinity : 1,
    discrete,
  };
}

function interpToEasing(interp: AnimKeyframe["interp"], accel = 0): string {
  switch (interp) {
    case "n":
      return "steps(1, end)";
    case "~":
    case "l":
    default:
      // `~` = warning → linéaire ; mode TLA non nul → courbe Penner correspondante.
      return tlaEasingCss(accel);
  }
}

/** Extrait les changements discrets d'un def (utile pour tests/oracle). */
export function extractDiscrete(def: AnimationDef): DiscreteChange[] {
  const compiled = compileAction(def);
  return compiled?.discrete ?? [];
}
