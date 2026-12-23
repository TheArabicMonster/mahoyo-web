/**
 * Timelines d'animation (format « TLA » du jeu d'origine), version simplifiée.
 *
 * Certains scripts (`opening.ks`, les menus système) embarquent une timeline : un
 * projet d'animation avec des pistes audio et des objets visuels. Le pipeline en
 * extrait `timelines.json` ; ce module décrit et valide ces données. Le runtime les
 * rejoue sous forme d'un calendrier d'événements (voir `@playtimeline`).
 *
 * Sont repris : le fond visible (dans l'ordre où les pages de la timeline le
 * montrent), ses panoramiques (`left`/`top` animés), les calques posés sur les pages
 * (position, opacité et ordre, avec leurs fondus), la pluie animée d'un calque, l'accélération
 * des interpolations, le zoom et la rotation (avec point d'ancrage pour les calques) et les
 * pistes audio. Les effets brume, tremblement et balancement ne le sont pas : aucun script
 * ne les active (voir `docs/TIMELINES.md`).
 *
 * Tous les champs ajoutés après la phase 1 sont optionnels : un ancien `timelines.json`
 * reste lisible (accélération nulle, zoom 100 %, rotation 0, ancrage au centre).
 */

/** Une action audio de la timeline. */
export type TimelineAudio = {
  /** Instant (ms depuis le début de la timeline). */
  at: number;
  channel: "bgm" | "se";
  /** Piste concernée ; absent pour un simple changement de volume. */
  storage?: string;
  loop: boolean;
  /** Volume 0..1. */
  volume: number;
  /** `volume` seul : durée de la rampe linéaire depuis `at` jusqu'à `volume` (absent = saut). */
  ramp?: number;
  /** `play` lance la piste ; `volume` ajuste la piste en cours. */
  action: "play" | "volume";
};

/** Transformation d'un fond ou d'un calque : zoom en %, rotation en degrés. */
export type TimelineTransform = {
  /** Zoom horizontal en % (100 = taille d'origine ; négatif = miroir). */
  zoomx?: number;
  /** Zoom vertical en %. */
  zoomy?: number;
  /** Rotation en degrés (sens horaire à l'écran). */
  rotate?: number;
};

/** Un changement d'image de fond (un « plan » de la séquence). */
export type TimelineBg = TimelineTransform & {
  at: number;
  storage: string;
  /** Position du fond (px, repère 1024×576) ; absentes = centré. */
  left?: number;
  top?: number;
  /**
   * Durée du fondu enchaîné vers ce fond (ms) ; 0 = coupe franche. Absente (données
   * extraites avant #135) : le runtime applique son fondu par défaut.
   */
  fade?: number;
};

/** Panoramique : le fond affiché glisse jusqu'à une position, en ligne droite. */
export type TimelineMove = TimelineTransform & {
  at: number;
  /** Position atteinte (px, repère 1024×576). */
  left: number;
  top: number;
  /** Durée du déplacement (ms) ; 0 = saut immédiat. */
  time: number;
  /** Accélération (3e indicateur) ; absente ou 0 = vitesse constante. Voir `easing.ts`. */
  accel?: number;
};

/**
 * Changement d'état d'un calque de la timeline (carton de générique, personnage,
 * image en surimpression). Avec `time` = 0, l'état est posé tout de suite ; sinon le
 * calque glisse en ligne droite (position et opacité) jusqu'à cet état en `time` ms.
 */
export type TimelineLayerKey = TimelineTransform & {
  at: number;
  /** Identifiant stable du calque dans la scène. */
  id: string;
  storage: string;
  /** Centre de l'image (px, repère 1024×576). */
  x: number;
  y: number;
  /** Opacité 0..1, déjà multipliée par la visibilité de la page qui porte le calque. */
  opacity: number;
  /** Ordre d'empilement (plus grand = devant). */
  z: number;
  /** Durée du mouvement (ms) ; 0 = immédiat. */
  time: number;
  /** Pluie animée par-dessus l'image (traitement « rain1 » du jeu d'origine). */
  rain?: boolean;
  /** Accélération du mouvement (position, opacité, zoom, rotation) ; absente ou 0 = constante. */
  accel?: number;
  /**
   * Point d'ancrage du zoom et de la rotation, en px dans l'image depuis son coin haut gauche
   * (`afx`/`afy`) ; absent = centre de l'image.
   */
  afx?: number;
  afy?: number;
  /** Effet actif du calque (autre que `none`/`void`) : haze, quake, shake ou swing (non rendus). */
  effect?: string;
  /** Composition par pages (#425) : page du calque ; `x`/`y` = coin haut gauche si `corner` (fond). */
  page?: number;
  corner?: boolean;
};

/** Stockage factice d'une clé qui règle l'opacité d'une page entière. */
export const PAGE_STORAGE = "@page";

export type TimelineScene = {
  name: string;
  /** Durée totale (ms). */
  duration: number;
  bg: TimelineBg[];
  /** Panoramiques du fond affiché (absents des données extraites avant #135). */
  moves?: TimelineMove[];
  /** Calques, triés par instant (absents des données extraites avant #125). */
  layers?: TimelineLayerKey[];
  /** Variante composée page par page (fonds compris), utilisée par défaut (#425). */
  pages?: TimelineLayerKey[];
  audio: TimelineAudio[];
};

export type TimelineData = {
  version: 1;
  /** Scènes par nom de script puis par identifiant de scène. */
  scripts: Record<string, Record<string, TimelineScene>>;
};

function isNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function isBg(v: unknown): v is TimelineBg {
  if (typeof v !== "object" || v === null) return false;
  const b = v as Record<string, unknown>;
  return (
    isNum(b.at) &&
    typeof b.storage === "string" &&
    b.storage.length > 0 &&
    (b.left === undefined || isNum(b.left)) &&
    (b.top === undefined || isNum(b.top)) &&
    (b.fade === undefined || (isNum(b.fade) && b.fade >= 0)) &&
    isTransform(b)
  );
}

function optNum(v: unknown): boolean {
  return v === undefined || isNum(v);
}

function isTransform(t: Record<string, unknown>): boolean {
  return optNum(t.zoomx) && optNum(t.zoomy) && optNum(t.rotate);
}

function isMove(v: unknown): v is TimelineMove {
  if (typeof v !== "object" || v === null) return false;
  const m = v as Record<string, unknown>;
  return isNum(m.at) && isNum(m.left) && isNum(m.top) && isNum(m.time) && m.time >= 0 && optNum(m.accel) && isTransform(m);
}

function isLayerKey(v: unknown): v is TimelineLayerKey {
  if (typeof v !== "object" || v === null) return false;
  const l = v as Record<string, unknown>;
  return (
    isNum(l.at) &&
    typeof l.id === "string" &&
    typeof l.storage === "string" &&
    l.storage.length > 0 &&
    isNum(l.x) &&
    isNum(l.y) &&
    isNum(l.opacity) &&
    isNum(l.z) &&
    isNum(l.time) &&
    l.time >= 0 &&
    (l.rain === undefined || typeof l.rain === "boolean") &&
    optNum(l.accel) &&
    optNum(l.page) &&
    (l.corner === undefined || typeof l.corner === "boolean") &&
    optNum(l.afx) &&
    optNum(l.afy) &&
    (l.effect === undefined || typeof l.effect === "string") &&
    isTransform(l)
  );
}

function isAudio(v: unknown): v is TimelineAudio {
  if (typeof v !== "object" || v === null) return false;
  const a = v as Record<string, unknown>;
  return (
    isNum(a.at) &&
    (a.channel === "bgm" || a.channel === "se") &&
    (a.storage === undefined || typeof a.storage === "string") &&
    typeof a.loop === "boolean" &&
    isNum(a.volume) &&
    (a.ramp === undefined || isNum(a.ramp)) &&
    (a.action === "play" || a.action === "volume")
  );
}

function isScene(v: unknown): v is TimelineScene {
  if (typeof v !== "object" || v === null) return false;
  const s = v as Record<string, unknown>;
  return (
    typeof s.name === "string" &&
    isNum(s.duration) &&
    Array.isArray(s.bg) &&
    s.bg.every(isBg) &&
    (s.moves === undefined || (Array.isArray(s.moves) && s.moves.every(isMove))) &&
    (s.layers === undefined || (Array.isArray(s.layers) && s.layers.every(isLayerKey))) &&
    (s.pages === undefined || (Array.isArray(s.pages) && s.pages.every(isLayerKey))) &&
    Array.isArray(s.audio) &&
    s.audio.every(isAudio)
  );
}

/** Valide des données désérialisées ; null si elles n'ont pas la forme attendue. */
export function parseTimelineData(data: unknown): TimelineData | null {
  if (typeof data !== "object" || data === null) return null;
  const d = data as Record<string, unknown>;
  if (d.version !== 1 || typeof d.scripts !== "object" || d.scripts === null) return null;
  const scripts: TimelineData["scripts"] = {};
  for (const [script, scenes] of Object.entries(d.scripts as Record<string, unknown>)) {
    if (typeof scenes !== "object" || scenes === null) return null;
    const out: Record<string, TimelineScene> = {};
    for (const [id, scene] of Object.entries(scenes as Record<string, unknown>)) {
      if (!isScene(scene)) return null;
      out[id] = scene;
    }
    scripts[script] = out;
  }
  return { version: 1, scripts };
}

/** Retrouve une scène (nom de script insensible à la casse, comme KiriKiri). */
export function lookupTimeline(data: TimelineData | null | undefined, script: string, scene: number): TimelineScene | null {
  if (!data) return null;
  const lower = script.toLowerCase();
  for (const [name, scenes] of Object.entries(data.scripts)) {
    if (name.toLowerCase() === lower) return scenes[String(scene)] ?? null;
  }
  return null;
}

/**
 * Remplace fond et calques par la composition page par page (#425). Le fond principal ne garde que
 * son premier plan et le dernier, posé à la fin avec la position atteinte.
 */
export function usePageComposite(data: TimelineData): TimelineData {
  const scripts: TimelineData["scripts"] = {};
  for (const [script, scenes] of Object.entries(data.scripts)) {
    scripts[script] = Object.fromEntries(
      Object.entries(scenes).map(([id, scene]) => {
        const first = scene.bg[0];
        const last = scene.bg[scene.bg.length - 1];
        if (!scene.pages || !first || !last) return [id, scene];
        const end = scene.moves?.[scene.moves.length - 1];
        const final: TimelineBg = { ...last, at: scene.duration, fade: 0, ...(end && end.at >= last.at ? { left: end.left, top: end.top } : {}) };
        return [id, { ...scene, bg: [first, final], moves: [], layers: scene.pages }];
      }),
    );
  }
  return { version: 1, scripts };
}
