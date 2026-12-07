/**
 * Écran « Flowchart » : rendu statique du graphe de scénario (FLOW-05, #197).
 *
 * Docs : `docs/ANALYSE_HUD_ORIGINAL.md` §7, `docs/DESIGN.md` (tokens, §9 repli sans assets) et
 * `docs/ENCHAINEMENT_SCRIPTS.md` (mise en page).
 *
 * - Les positions viennent de `layoutFlowchart` (pure, calculée une fois par graphe) ; ce module n'y
 *   ajoute que le rendu : groupes (DOM), arêtes (SVG), nœuds (DOM), libellés de choix (SVG au-dessus).
 * - Anti-spoiler (décision 5) : un nœud non visité est une silhouette **sans** identifiant, titre,
 *   vignette, libellé ni `aria-label` (il est `aria-hidden`), sauf si `revealAll`. Les identifiants des
 *   scripts cachés n'apparaissent nulle part dans le DOM (ni `data-*`, ni `title`).
 * - Un état n'est jamais codé par la seule couleur : forme (losange, hexagone, double bord), pastille
 *   à glyphe (○ ● ✓ ⚑) et `aria-label` en toutes lettres.
 * - Aucune image du jeu : les vignettes sont une surcouche (`<img>`, clé du manifeste de l'utilisateur) au-dessus
 *   d'un repli CSS ; sans graphe, un état vide s'affiche.
 *
 * Interactions (FLOW-06, #202) : pan et zoom (`flowchart-viewport.ts`), bouton « centrer », clic sur un nœud visité
 * (volet de détails et « Relire depuis ici », `flowchart-detail.ts`). Les silhouettes et les nœuds simplement révélés
 * ne sont ni cliquables ni relisables.
 *
 * Accessibilité (FLOW-07, #206) : navigation clavier par arêtes (flèches = voisin, `Entrée` = volet, `Home`/`End` =
 * premier/dernier nœud, `Échap` = retour), `aria-label` par nœud, équivalent liste `<ul>` imbriquée par chapitre
 * (`.mh-flow-a11y`) et région `aria-live` annonçant la position. Anti-spoiler (décision 5) appliqué aussi à l'arbre
 * d'accessibilité : un nœud masqué est annoncé « scène non découverte », sans identifiant, titre ni nombre d'options.
 * En portrait, un chapitre à la fois en défilement (voir `flowchart-view.css`) et zoom ajusté à la largeur.
 */
import { choiceLabelLines, endingProgress, groupTitle } from "@/core/flow-graph.js";
import type { FlowEdgeLayout, FlowGroupLayout, FlowLayout, FlowNodeLayout, GraphNode, StoryGraph } from "@/core/flow-graph.js";
import { layoutFlowchart } from "@/core/flow-layout.js";
import { describeNode, renderDetailPanel, type ReplayDeps } from "@/ui/flowchart-detail.js";
import {
  attachViewport,
  getRememberedScale,
  MAX_SCALE,
  MIN_SCALE,
  setRememberedScale,
  ZOOM_STEP,
} from "@/ui/flowchart-viewport.js";
import { decoKeyOf, t } from "@/ui/i18n.js";
import type { StoryProgress } from "@/ui/types.js";
import "./night.css";
import "./flowchart-view.css";

const SVG_NS = "http://www.w3.org/2000/svg";

/** Classe de l'écran (surchargée par `.mh-ui-flowchart > .mh-flow-screen` pour la position). */
export const FLOW_SCREEN_CLASS = "mh-flow-screen";

/**
 * État d'un nœud.
 *
 * - `hidden` : silhouette (non visité, anti-spoiler actif) ;
 * - `unvisited` : non visité mais révélé (`revealAll`) ;
 * - `visited` : ouvert au moins une fois ; `finished` : lu jusqu'au `@return` ;
 * - `current` : script en cours.
 */
export type FlowNodeState = "hidden" | "unvisited" | "visited" | "finished" | "current";

export type FlowchartData = {
  /** `null` ou absent : état vide. */
  graph: StoryGraph | null | undefined;
  /** Titres des chapitres (`story-chain.json.chapters`) : `id` et `label`. */
  chapters: readonly { id: string; label: string }[];
  currentScript: string | null;
  story: StoryProgress;
  revealAll: boolean;
  /** URL de la vignette d'une clé d'image du manifeste, ou `null`. Absent : repli CSS seul. */
  thumbnail?: (key: string) => string | null;
  /** « Relire depuis ici » : boîte de confirmation (`UIManager.confirm`, « Non » par défaut). Absente : aucune relecture. */
  confirm?: ReplayDeps["confirm"];
  /** « Relire depuis ici » : lance le script (`PlayerCommands.startScript`). Absent : pas de bouton de relecture. */
  replay?: ReplayDeps["replay"];
  /** Bascule de l'option `flowchartRevealAll` directement depuis l'écran Flowchart. */
  onToggleRevealAll?: (revealAll: boolean) => void;
  /** Préchargement opportuniste d'un nœud inspecté ou survolé dans le flowchart. */
  onPrefetch?: (node: { id: string; file: string }) => void;
};

// ---------------------------------------------------------------------------
// Calculs purs
// ---------------------------------------------------------------------------

/** État de chaque nœud du graphe (clé : `GraphNode.id`). */
export function computeNodeStates(
  graph: Pick<StoryGraph, "nodes">,
  story: StoryProgress,
  currentScript: string | null,
  revealAll: boolean,
): Map<string, FlowNodeState> {
  const visited = new Set(story.visited);
  const finished = new Set(story.finished);
  const states = new Map<string, FlowNodeState>();
  for (const n of graph.nodes) {
    let state: FlowNodeState;
    if (n.id === currentScript) state = "current";
    else if (finished.has(n.id)) state = "finished";
    else if (visited.has(n.id)) state = "visited";
    else state = revealAll ? "unvisited" : "hidden";
    states.set(n.id, state);
  }
  return states;
}

/** Vrai si le nœud a été ouvert (visité, terminé ou en cours). */
export function isDiscovered(state: FlowNodeState | undefined): boolean {
  return state === "visited" || state === "finished" || state === "current";
}

/** Vrai si le nœud peut ouvrir le volet de détails et être lu (découvert, ou révélé via `revealAll`). */
export function isInteractive(state: FlowNodeState | undefined): boolean {
  return state !== undefined && state !== "hidden";
}

/**
 * Arêtes parcourues (indices de `graph.edges`). Une option de choix l'est si l'arête `from -> to` figure dans
 * `story.choices` ; toute autre arête l'est quand ses deux extrémités ont été ouvertes. Approximation : la
 * progression ne garde que la cible d'un choix, pas son libellé.
 */
export function takenEdgeIndexes(graph: Pick<StoryGraph, "edges">, story: StoryProgress, states: ReadonlyMap<string, FlowNodeState>): Set<number> {
  const choices = new Set(story.choices.map((c) => `${c.from}\u0000${c.to}`));
  const taken = new Set<number>();
  graph.edges.forEach((e, i) => {
    if (e.kind === "choice") {
      if (choices.has(`${e.from}\u0000${e.to}`)) taken.add(i);
    } else if (isDiscovered(states.get(e.from)) && isDiscovered(states.get(e.to))) {
      taken.add(i);
    }
  });
  return taken;
}

/**
 * Libellés de choix à afficher, par indice d'arête (le premier de chaque paire `from -> to`).
 *
 * - `revealAll` : tous les libellés de la paire (on n'affiche que le premier, suivi du nombre d'autres) ;
 * - sinon : seulement une arête parcourue, et seulement si **aucune autre option** ne mène au même script
 *   (la progression n'enregistre que la cible : avec plusieurs options vers le même script, afficher l'une
 *   révélerait aussi les autres).
 */
export function visibleChoiceLabels(
  graph: Pick<StoryGraph, "edges">,
  taken: ReadonlySet<number>,
  revealAll: boolean,
): Map<number, { label: string; more: number }> {
  const byPair = new Map<string, number[]>();
  graph.edges.forEach((e, i) => {
    if (e.kind !== "choice" || !e.choice) return;
    const key = `${e.from}\u0000${e.to}`;
    byPair.set(key, [...(byPair.get(key) ?? []), i]);
  });
  const out = new Map<number, { label: string; more: number }>();
  for (const indexes of byPair.values()) {
    const first = indexes[0]!;
    if (revealAll) {
      out.set(first, { label: graph.edges[first]!.choice!, more: indexes.length - 1 });
    } else if (indexes.length === 1 && taken.has(first)) {
      out.set(first, { label: graph.edges[first]!.choice!, more: 0 });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Accessibilité : navigation par arêtes et équivalent liste (FLOW-07, #206)
// ---------------------------------------------------------------------------

/** Direction d'une flèche du clavier sur la carte. */
export type FlowDirection = "left" | "right" | "up" | "down";

/** Touches de direction et direction associée. */
export const ARROW_DIRECTIONS: Readonly<Record<string, FlowDirection>> = {
  ArrowLeft: "left",
  ArrowRight: "right",
  ArrowUp: "up",
  ArrowDown: "down",
};

/**
 * Voisin atteint par une flèche, en suivant une arête du graphe (dans un sens ou dans l'autre).
 *
 * Choix géométrique, déterministe : on ne garde que les voisins situés du côté demandé (composante
 * principale strictement positive), puis on minimise `distance principale + 2 × distance transversale`
 * (les égalités sont départagées par l'ordre du graphe). Renvoie `null` quand aucun voisin n'est de ce côté.
 * Le nœud voisin peut être masqué (il est alors annoncé « scène non découverte »).
 */
export function neighborNode(
  graph: Pick<StoryGraph, "edges">,
  layout: Pick<FlowLayout, "nodes">,
  fromId: string,
  direction: FlowDirection,
): string | null {
  const boxes = new Map(layout.nodes.map((n) => [n.id, n]));
  const order = new Map(layout.nodes.map((n, i) => [n.id, i]));
  const from = boxes.get(fromId);
  if (!from) return null;
  const candidates = new Set<string>();
  for (const e of graph.edges) {
    if (e.from === fromId && e.to !== fromId) candidates.add(e.to);
    else if (e.to === fromId && e.from !== fromId) candidates.add(e.from);
  }
  const cx = from.x + from.width / 2;
  const cy = from.y + from.height / 2;
  let bestId: string | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  let bestOrder = Number.POSITIVE_INFINITY;
  for (const id of candidates) {
    const box = boxes.get(id);
    if (!box) continue;
    const dx = box.x + box.width / 2 - cx;
    const dy = box.y + box.height / 2 - cy;
    let primary: number;
    let cross: number;
    switch (direction) {
      case "left":
        primary = -dx;
        cross = dy;
        break;
      case "right":
        primary = dx;
        cross = dy;
        break;
      case "up":
        primary = -dy;
        cross = dx;
        break;
      case "down":
        primary = dy;
        cross = dx;
        break;
    }
    if (primary <= 0) continue;
    const score = primary + 2 * Math.abs(cross);
    const rank = order.get(id) ?? Number.POSITIVE_INFINITY;
    if (score < bestScore || (score === bestScore && rank < bestOrder)) {
      bestId = id;
      bestScore = score;
      bestOrder = rank;
    }
  }
  return bestId;
}

/**
 * Chapitre de l'équivalent liste pour lecteurs d'écran : un par groupe de la mise en page, puis un
 * dernier pour les interludes partagés (qui n'appartiennent à aucun chapitre).
 *
 * Anti-spoiler (décision 5) : le titre d'un chapitre dont aucun nœud n'est découvert (et hors mode
 * « tout révéler ») est remplacé par « ??? » ; les nœuds masqués sont listés « scène non découverte ».
 */
export type FlowA11yChapter = {
  /** Identifiant interne de section (`g0`, `g1`… ou `hubs`), jamais un identifiant de script. */
  id: string;
  title: string;
  /** Vrai quand le chapitre est masqué (titre « ??? »). */
  locked: boolean;
  nodeIds: readonly string[];
};

export function accessibleChapters(
  layout: Pick<FlowLayout, "nodes" | "groups">,
  chapters: readonly { id: string; label: string }[],
  states: ReadonlyMap<string, FlowNodeState>,
  revealAll: boolean,
): FlowA11yChapter[] {
  const out: FlowA11yChapter[] = layout.groups.map((group, index) => {
    const discovered = group.nodeIds.some((id) => isDiscovered(states.get(id)));
    const shown = discovered || revealAll;
    return {
      id: `g${index}`,
      title: shown ? groupTitle(group, chapters) : t("flowchart.group.hidden"),
      locked: !shown,
      nodeIds: group.nodeIds,
    };
  });
  const hubs = layout.nodes.filter((node) => node.hub).map((node) => node.id);
  if (hubs.length > 0) {
    out.push({ id: "hubs", title: t("flowchart.a11y.interludes"), locked: false, nodeIds: hubs });
  }
  return out;
}

/** Ordre de parcours clavier (`Home`/`End`, liste) : chapitres dans l'ordre de lecture, puis nœuds du chapitre. */
export function focusOrder(chapters: readonly FlowA11yChapter[]): string[] {
  return chapters.flatMap((chapter) => [...chapter.nodeIds]);
}

/** Vrai si la fenêtre est en portrait (mode « un chapitre à la fois »). */
function isPortrait(): boolean {
  try {
    return typeof matchMedia === "function" && matchMedia("(orientation: portrait)").matches;
  } catch {
    return false;
  }
}

/** Largeur visuelle approchée d'un caractère (plein chasse = 2). */
function charWidth(c: string): number {
  return c.charCodeAt(0) >= 0x2e80 ? 2 : 1;
}

/** Libellé de choix découpé en au plus 2 lignes, chacune tronquée à `maxWidth` unités (plein chasse = 2). */
export function labelLines(label: string, maxWidth = 24): string[] {
  return choiceLabelLines(label)
    .slice(0, 2)
    .map((line) => {
      let width = 0;
      let out = "";
      for (const c of line) {
        width += charWidth(c);
        if (width > maxWidth) return `${out}…`;
        out += c;
      }
      return out;
    });
}

/** Dimensions cinématiques 16:9 des cartes dans l'écran Flowchart (colonne verticale, ponts d'interlude directs). */
const FLOW_VIEW_LAYOUT = {
  nodeWidth: 148,
  nodeHeight: 84,
  gapX: 48,
  gapY: 64,
  groupPadding: 24,
  groupHeaderHeight: 40,
  groupGap: 168,
  sectionGap: 84,
  sectionHeaderHeight: 44,
  hubGap: 64,
  groupDirection: "vertical",
} as const;

const layoutCache = new WeakMap<StoryGraph, FlowLayout>();

/** Mise en page d'un graphe, calculée une seule fois par objet graphe. */
export function layoutOf(graph: StoryGraph): FlowLayout {
  let layout = layoutCache.get(graph);
  if (!layout) {
    layout = layoutFlowchart(graph, FLOW_VIEW_LAYOUT);
    layoutCache.set(graph, layout);
  }
  return layout;
}

// ---------------------------------------------------------------------------
// DOM
// ---------------------------------------------------------------------------

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
}

function s<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}, cls?: string): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  if (cls) el.setAttribute("class", cls);
  return el;
}

function place(el: HTMLElement, x: number, y: number, width: number, height: number): void {
  el.style.left = `${x}px`;
  el.style.top = `${y}px`;
  el.style.width = `${width}px`;
  el.style.height = `${height}px`;
}

/** Glyphe de la pastille d'état (jamais la seule information : voir `aria-label`). */
const STATE_GLYPH: Record<Exclude<FlowNodeState, "hidden" | "current">, string> = { unvisited: "○", visited: "●", finished: "✓" };

function nodeLabel(node: GraphNode, state: FlowNodeState, choiceCount: number, endingReached: boolean): string {
  // Anti-spoiler (décision 5) : un nœud masqué n'est décrit que par son état, sans identifiant, titre
  // ni nombre d'options — y compris pour les lecteurs d'écran.
  if (state === "hidden") return t("flowchart.node.hidden");
  const id = node.id;
  const base =
    state === "current"
      ? t("flowchart.node.current", { id })
      : state === "finished"
        ? t("flowchart.node.finished", { id })
        : state === "visited"
          ? t("flowchart.node.visited", { id })
          : t("flowchart.node.unvisited", { id });
  const kind =
    node.kind === "choice"
      ? t("flowchart.kind.choice", { n: choiceCount })
      : node.kind === "interlude"
        ? t("flowchart.kind.interlude")
        : node.kind === "end"
          ? endingReached
            ? t("flowchart.kind.endReached")
            : t("flowchart.kind.end")
          : "";
  // Le nœud courant affiche le texte visible « Ici » (`.mh-flow-marker`) : `flowchart.node.current`
  // l'inclut donc dans le nom accessible (WCAG 2.1 SC 2.5.3, règle axe `label-content-name-mismatch`).
  return kind ? `${base}, ${kind}` : base;
}

type NodeContext = {
  data: FlowchartData;
  endings: ReadonlySet<string>;
  choiceCounts: ReadonlyMap<string, number>;
};

function renderNode(index: number, graphNode: GraphNode, box: FlowNodeLayout, state: FlowNodeState, ctx: NodeContext, roving: boolean): HTMLElement {
  const el = h("div", "mh-flow-node");
  place(el, box.x, box.y, box.width, box.height);
  el.dataset.n = String(index);
  el.dataset.state = state;
  el.tabIndex = roving ? 0 : -1;
  const shape = h("div", "mh-flow-shape");
  const fill = h("div", "mh-flow-fill");
  shape.appendChild(fill);
  el.appendChild(shape);

  const reached = graphNode.kind === "end" && ctx.endings.has(graphNode.id);
  // Tous les nœuds sont des boutons pour l'arbre d'accessibilité ; les silhouettes masquées restent inactives.
  el.setAttribute("role", "button");
  el.setAttribute("aria-label", nodeLabel(graphNode, state, ctx.choiceCounts.get(graphNode.id) ?? 0, reached));
  if (!isInteractive(state)) el.setAttribute("aria-disabled", "true");

  if (state === "hidden") {
    // Silhouette : aucun identifiant ni information du jeu, y compris pour les lecteurs d'écran :
    // le libellé reste « scène non découverte ». Le focus clavier peut l'annoncer sans rien révéler.
    return el;
  }

  el.dataset.id = graphNode.id;
  el.dataset.kind = graphNode.kind;
  if (isInteractive(state)) el.dataset.interactive = "true";
  if (graphNode.kind === "end") el.dataset.ending = reached ? "reached" : "pending";
  if (box.hub) el.dataset.hub = "true";
  if (state === "current") el.setAttribute("aria-current", "location");

  // Une silhouette est déjà sortie plus haut : ici le nœud est ouvert, ou révélé par `revealAll`.
  const url = graphNode.thumb ? ctx.data.thumbnail?.(graphNode.thumb) : null;
  if (url) {
    const img = h("img", "mh-flow-thumb");
    img.alt = "";
    img.loading = "lazy";
    img.decoding = "async";
    img.draggable = false;
    img.addEventListener("error", () => img.remove());
    img.src = url;
    fill.appendChild(img);
  }
  fill.appendChild(h("span", "mh-flow-id", graphNode.id));

  if (state !== "current") {
    const glyph = h("span", "mh-flow-glyph", STATE_GLYPH[state]);
    glyph.setAttribute("aria-hidden", "true");
    el.appendChild(glyph);
  } else {
    const marker = h("span", "mh-flow-marker");
    marker.setAttribute("aria-hidden", "true");
    // Le libellé « Ici » est décoratif (l'état est déjà dans le nom accessible « position actuelle »)
    // et rendu par CSS (`::before { content: attr(data-text) }`) : ce texte généré n'entre pas dans le
    // texte visible du bouton, donc pas de conflit avec son `aria-label` (axe SC 2.5.3).
    const markerText = h("span", "mh-flow-marker-text");
    markerText.dataset.text = t("flowchart.here");
    marker.append(h("span", "mh-flow-marker-arrow"), markerText);
    el.appendChild(marker);
  }
  if (graphNode.kind === "end") {
    const flag = h("span", "mh-flow-flag", "⚑");
    flag.setAttribute("aria-hidden", "true");
    el.appendChild(flag);
  }
  return el;
}

function pathData(points: FlowEdgeLayout["points"]): string {
  if (points.length <= 2) {
    return points.map((p, i) => `${i === 0 ? "M" : "L"}${round(p.x)} ${round(p.y)}`).join(" ");
  }
  const cmds: string[] = [`M${round(points[0]!.x)} ${round(points[0]!.y)}`];
  for (let i = 1; i < points.length - 1; i++) {
    const prev = points[i - 1]!;
    const curr = points[i]!;
    const next = points[i + 1]!;
    const dx1 = curr.x - prev.x;
    const dy1 = curr.y - prev.y;
    const dx2 = next.x - curr.x;
    const dy2 = next.y - curr.y;
    const len1 = Math.hypot(dx1, dy1);
    const len2 = Math.hypot(dx2, dy2);
    const r = Math.min(10, len1 / 2, len2 / 2);
    if (r < 1) {
      cmds.push(`L${round(curr.x)} ${round(curr.y)}`);
      continue;
    }
    const sx = curr.x - (dx1 / len1) * r;
    const sy = curr.y - (dy1 / len1) * r;
    const ex = curr.x + (dx2 / len2) * r;
    const ey = curr.y + (dy2 / len2) * r;
    cmds.push(`L${round(sx)} ${round(sy)} Q${round(curr.x)} ${round(curr.y)} ${round(ex)} ${round(ey)}`);
  }
  const last = points[points.length - 1]!;
  cmds.push(`L${round(last.x)} ${round(last.y)}`);
  return cmds.join(" ");
}

function round(n: number): number {
  return Math.round(n * 10) / 10;
}

function edgePathData(
  points: FlowEdgeLayout["points"],
  external: boolean,
  startDx = 0,
  endDx = 0,
): string {
  if (points.length < 2) return "";
  const shifted = points.map((p, idx) => {
    if (idx === 0) return { x: p.x + startDx, y: p.y };
    if (idx === points.length - 1) return { x: p.x + endDx, y: p.y };
    return p;
  });
  const first = shifted[0]!;
  const last = shifted[shifted.length - 1]!;
  // Connexion locale entre deux niveaux adjacents (façon Tsukihime) : courbe de Bézier fluide en S.
  if (!external && shifted.length <= 4 && last.y > first.y && last.y - first.y <= FLOW_VIEW_LAYOUT.gapY + 8) {
    const midY = (first.y + last.y) / 2;
    if (Math.abs(last.x - first.x) < 1) {
      return `M${round(first.x)} ${round(first.y)} L${round(last.x)} ${round(last.y)}`;
    }
    return `M${round(first.x)} ${round(first.y)} C${round(first.x)} ${round(midY)}, ${round(last.x)} ${round(midY)}, ${round(last.x)} ${round(last.y)}`;
  }
  return pathData(shifted);
}

type EdgeGraphIndex = {
  incoming: Map<number, SVGElement[]>;
  outgoing: Map<number, SVGElement[]>;
  neighbors: Map<number, Set<number>>;
};

type HubBridge = {
  hubId: string;
  fromId: string;
  toId: string;
  fromBox: FlowNodeLayout;
  toBox: FlowNodeLayout;
  pillX: number;
  pillY: number;
  taken: boolean;
  /** Éléments DOM associés (remplis au rendu pour le survol / spotlight). */
  pathEl?: SVGElement;
  pillEl?: HTMLElement;
};

/**
 * Apparie chaque sortie d'un interlude partagé (`hub`) avec son entrée précédente (même logique que
 * `flow-layout.ts`) afin de tracer une liaison verticale directe entre chapitres + une pastille
 * « Interlude » locale au lieu de 26 longs câbles verticaux sur le côté.
 */
function computeHubBridges(
  graph: StoryGraph,
  layout: FlowLayout,
  nodeIndex: ReadonlyMap<string, number>,
  layoutOfNode: ReadonlyMap<string, FlowNodeLayout>,
  taken: ReadonlySet<number>,
): HubBridge[] {
  const groupById = new Map(layout.groups.map((g) => [g.id, g]));
  const bridges: HubBridge[] = [];
  for (const h of layout.nodes) {
    if (!h.hub) continue;
    const ins: { nodeIdx: number; edgeIdx: number; id: string }[] = [];
    const outs: { nodeIdx: number; edgeIdx: number; id: string }[] = [];
    graph.edges.forEach((e, edgeIdx) => {
      if (e.to === h.id) {
        const idx = nodeIndex.get(e.from);
        if (idx !== undefined && layoutOfNode.get(e.from)?.groupId) ins.push({ nodeIdx: idx, edgeIdx, id: e.from });
      } else if (e.from === h.id) {
        const idx = nodeIndex.get(e.to);
        if (idx !== undefined && layoutOfNode.get(e.to)?.groupId) outs.push({ nodeIdx: idx, edgeIdx, id: e.to });
      }
    });
    ins.sort((a, b) => a.nodeIdx - b.nodeIdx);
    outs.sort((a, b) => a.nodeIdx - b.nodeIdx);
    for (const out of outs) {
      const pred = [...ins].reverse().find((c) => c.nodeIdx < out.nodeIdx);
      if (!pred) continue;
      const fromBox = layoutOfNode.get(pred.id);
      const toBox = layoutOfNode.get(out.id);
      if (!fromBox || !toBox || !fromBox.groupId || !toBox.groupId || fromBox.groupId === toBox.groupId) continue;
      if (fromBox.section !== toBox.section) continue;
      const fromGroup = groupById.get(fromBox.groupId);
      const toGroup = groupById.get(toBox.groupId);
      const x1 = fromBox.x + fromBox.width / 2;
      const x2 = toBox.x + toBox.width / 2;
      const gapTop = fromGroup ? fromGroup.y + fromGroup.height : fromBox.y + fromBox.height;
      const gapBottom = toGroup ? toGroup.y : toBox.y;
      bridges.push({
        hubId: h.id,
        fromId: pred.id,
        toId: out.id,
        fromBox,
        toBox,
        pillX: (x1 + x2) / 2,
        pillY: (gapTop + gapBottom) / 2,
        taken: taken.has(pred.edgeIdx) && taken.has(out.edgeIdx),
      });
    }
  }
  return bridges;
}

function renderEdges(
  layout: FlowLayout,
  graph: StoryGraph,
  hubIds: ReadonlySet<string>,
  taken: ReadonlySet<number>,
  nodeIndex: ReadonlyMap<string, number>,
  edgeIndex: EdgeGraphIndex,
  bridges: readonly HubBridge[],
): SVGSVGElement {
  const svg = s("svg", { width: layout.width, height: layout.height, viewBox: `0 0 ${layout.width} ${layout.height}` }, "mh-flow-edges");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const defs = s("defs");
  for (const [id, cls] of [
    ["mh-flow-arrow", "mh-flow-arrow"],
    ["mh-flow-arrow-taken", "mh-flow-arrow mh-flow-arrow-taken"],
    ["mh-flow-arrow-in", "mh-flow-arrow mh-flow-arrow-in"],
    ["mh-flow-arrow-out", "mh-flow-arrow mh-flow-arrow-out"],
  ] as const) {
    const marker = s("marker", { id, viewBox: "0 0 10 10", refX: 9, refY: 5, markerWidth: 8, markerHeight: 8, markerUnits: "userSpaceOnUse", orient: "auto" });
    marker.appendChild(s("path", { d: "M0 0 L10 5 L0 10 z" }, cls));
    defs.appendChild(marker);
  }
  svg.appendChild(defs);

  // Étalement des points d'attache sur les nœuds à plusieurs sorties/entrées locales (évite les flèches superposées).
  const outGroups = new Map<string, FlowEdgeLayout[]>();
  const inGroups = new Map<string, FlowEdgeLayout[]>();
  for (const e of layout.edges) {
    if (e.external || e.from === e.to) continue;
    outGroups.set(e.from, [...(outGroups.get(e.from) ?? []), e]);
    inGroups.set(e.to, [...(inGroups.get(e.to) ?? []), e]);
  }
  const startOffset = new Map<number, number>();
  const endOffset = new Map<number, number>();
  const spread = (group: FlowEdgeLayout[], otherX: (e: FlowEdgeLayout) => number, out: Map<number, number>): void => {
    if (group.length <= 1) return;
    const sorted = [...group].sort((a, b) => otherX(a) - otherX(b) || a.index - b.index);
    const maxSpan = FLOW_VIEW_LAYOUT.nodeWidth * 0.62;
    const step = Math.min(28, maxSpan / (sorted.length - 1));
    const half = ((sorted.length - 1) * step) / 2;
    sorted.forEach((e, idx) => out.set(e.index, idx * step - half));
  };
  for (const group of outGroups.values()) spread(group, (e) => e.points[e.points.length - 1]?.x ?? 0, startOffset);
  for (const group of inGroups.values()) spread(group, (e) => e.points[0]?.x ?? 0, endOffset);

  // Les arêtes parcourues sont tracées en dernier, donc au-dessus des autres.
  const ordered = [...layout.edges].sort((a, b) => Number(taken.has(a.index)) - Number(taken.has(b.index)));
  for (const e of ordered) {
    const isTaken = taken.has(e.index);
    const hub = hubIds.has(e.from) || hubIds.has(e.to);
    const path = s("path", { d: edgePathData(e.points, e.external, startOffset.get(e.index) ?? 0, endOffset.get(e.index) ?? 0) }, "mh-flow-edge");
    const defaultMarker = `url(#${isTaken ? "mh-flow-arrow-taken" : "mh-flow-arrow"})`;
    path.setAttribute("marker-end", defaultMarker);
    path.dataset.defaultMarker = defaultMarker;
    path.dataset.kind = graph.edges[e.index]?.kind ?? e.kind;
    if (isTaken) path.dataset.taken = "true";
    if (hub) path.dataset.hub = "true";
    if (e.reversed) path.dataset.reversed = "true";
    const a = nodeIndex.get(e.from);
    const b = nodeIndex.get(e.to);
    if (a !== undefined) {
      edgeIndex.outgoing.set(a, [...(edgeIndex.outgoing.get(a) ?? []), path]);
      if (b !== undefined && b !== a) {
        const set = edgeIndex.neighbors.get(a) ?? new Set<number>();
        set.add(b);
        edgeIndex.neighbors.set(a, set);
      }
    }
    if (b !== undefined) {
      edgeIndex.incoming.set(b, [...(edgeIndex.incoming.get(b) ?? []), path]);
      if (a !== undefined && a !== b) {
        const set = edgeIndex.neighbors.get(b) ?? new Set<number>();
        set.add(a);
        edgeIndex.neighbors.set(b, set);
      }
    }
    svg.appendChild(path);
  }

  // Ponts verticaux directs entre chapitres (remplacent visuellement les 26 câbles vers l'interlude partagé).
  for (const bridge of bridges) {
    const x1 = bridge.fromBox.x + bridge.fromBox.width / 2;
    const y1 = bridge.fromBox.y + bridge.fromBox.height;
    const x2 = bridge.toBox.x + bridge.toBox.width / 2;
    const y2 = bridge.toBox.y;
    const d =
      Math.abs(x2 - x1) < 1
        ? `M${round(x1)} ${round(y1)} L${round(x2)} ${round(y2)}`
        : `M${round(x1)} ${round(y1)} C${round(x1)} ${round((y1 + y2) / 2)}, ${round(x2)} ${round((y1 + y2) / 2)}, ${round(x2)} ${round(y2)}`;
    const path = s("path", { d }, "mh-flow-hub-bridge");
    bridge.pathEl = path;
    const defaultMarker = `url(#${bridge.taken ? "mh-flow-arrow-taken" : "mh-flow-arrow"})`;
    path.setAttribute("marker-end", defaultMarker);
    path.dataset.defaultMarker = defaultMarker;
    if (bridge.taken) path.dataset.taken = "true";
    const a = nodeIndex.get(bridge.fromId);
    const b = nodeIndex.get(bridge.toId);
    if (a !== undefined) {
      edgeIndex.outgoing.set(a, [...(edgeIndex.outgoing.get(a) ?? []), path]);
      if (b !== undefined && b !== a) {
        const set = edgeIndex.neighbors.get(a) ?? new Set<number>();
        set.add(b);
        edgeIndex.neighbors.set(a, set);
      }
    }
    if (b !== undefined) {
      edgeIndex.incoming.set(b, [...(edgeIndex.incoming.get(b) ?? []), path]);
      if (a !== undefined && a !== b) {
        const set = edgeIndex.neighbors.get(b) ?? new Set<number>();
        set.add(a);
        edgeIndex.neighbors.set(b, set);
      }
    }
    svg.appendChild(path);
  }
  return svg;
}

function renderLabels(layout: FlowLayout, labels: ReadonlyMap<number, { label: string; more: number }>): SVGSVGElement {
  const svg = s("svg", { width: layout.width, height: layout.height, viewBox: `0 0 ${layout.width} ${layout.height}` }, "mh-flow-labels");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  for (const e of layout.edges) {
    const info = labels.get(e.index);
    const p0 = e.points[0];
    if (!info || !p0) continue;
    const lines = labelLines(info.label);
    if (lines.length === 0) continue;
    if (info.more > 0) lines[lines.length - 1] += ` (+${info.more})`;
    const text = s("text", { x: round(p0.x + 6), y: round(p0.y + 13) }, "mh-flow-choice");
    lines.forEach((line, i) => {
      const span = s("tspan", { x: round(p0.x + 6), dy: i === 0 ? 0 : 13 });
      span.textContent = line;
      text.appendChild(span);
    });
    const title = s("title");
    title.textContent = choiceLabelLines(info.label).join(" ");
    text.appendChild(title);
    svg.appendChild(text);
  }
  return svg;
}

function renderGroup(
  group: FlowGroupLayout,
  discoveredCount: number,
  revealAll: boolean,
  data: FlowchartData,
  index: number,
): HTMLElement {
  const el = h("div", "mh-flow-group");
  place(el, group.x, group.y, group.width, group.height);
  el.dataset.section = group.section;
  el.dataset.g = String(index);
  const shown = discoveredCount > 0 || revealAll;
  const title = shown ? groupTitle(group, data.chapters) : t("flowchart.group.hidden");
  const header = h("div", "mh-flow-group-head");
  header.style.height = `${group.headerHeight}px`;
  const titleEl = h("div", "mh-flow-group-title", title);
  titleEl.style.lineHeight = `${group.headerHeight}px`;
  if (shown) {
    titleEl.title = title;
    header.appendChild(titleEl);
    const count = h("span", "mh-flow-group-count", `${discoveredCount}/${group.nodeIds.length}`);
    count.setAttribute("aria-hidden", "true");
    header.appendChild(count);
  } else {
    el.dataset.locked = "true";
    header.appendChild(titleEl);
  }
  el.appendChild(header);
  return el;
}

function renderLegend(): HTMLElement {
  const box = h("section", "mh-flow-legend");
  box.setAttribute("aria-label", t("flowchart.legend.title"));
  box.appendChild(h("h3", "mh-flow-legend-title", t("flowchart.legend.title")));
  const list = h("ul", "mh-flow-legend-list");
  const nodeItems: [string, string, FlowNodeState | null, string | null, string][] = [
    ["hidden", "flowchart.legend.hidden", "hidden", null, ""],
    ["unvisited", "flowchart.legend.unvisited", "unvisited", null, "○"],
    ["visited", "flowchart.legend.visited", "visited", null, "●"],
    ["finished", "flowchart.legend.finished", "finished", null, "✓"],
    ["current", "flowchart.legend.current", "current", null, ""],
    ["choice", "flowchart.legend.choice", "visited", "choice", ""],
    ["interlude", "flowchart.legend.interlude", "visited", "interlude", ""],
    ["end", "flowchart.legend.end", "visited", "end", ""],
  ];
  for (const [id, key, state, kind, glyph] of nodeItems) {
    const li = h("li", "mh-flow-legend-item");
    li.dataset.legend = id;
    const sample = h("span", "mh-flow-node mh-flow-legend-sample");
    sample.dataset.state = state ?? "visited";
    if (kind) sample.dataset.kind = kind;
    const shape = h("span", "mh-flow-shape");
    shape.appendChild(h("span", "mh-flow-fill"));
    sample.appendChild(shape);
    if (glyph) sample.appendChild(h("span", "mh-flow-glyph", glyph));
    sample.setAttribute("aria-hidden", "true");
    li.append(sample, h("span", "mh-flow-legend-text", t(key as "flowchart.legend.hidden")));
    list.appendChild(li);
  }
  for (const [id, key, kind, taken] of [
    ["taken", "flowchart.legend.taken", "normal", true],
    ["conditional", "flowchart.legend.conditional", "conditional", false],
  ] as const) {
    const li = h("li", "mh-flow-legend-item");
    li.dataset.legend = id;
    const svg = s("svg", { width: 36, height: 12, viewBox: "0 0 36 12" }, "mh-flow-legend-edge");
    svg.setAttribute("aria-hidden", "true");
    const line = s("path", { d: "M2 6 L34 6" }, "mh-flow-edge");
    line.dataset.kind = kind;
    if (taken) line.dataset.taken = "true";
    svg.appendChild(line);
    li.append(svg, h("span", "mh-flow-legend-text", t(key)));
    list.appendChild(li);
  }
  box.appendChild(list);
  return box;
}

function renderCounters(graph: StoryGraph | null | undefined, layout: FlowLayout | null, story: StoryProgress): HTMLElement {
  const box = h("section", "mh-flow-counters");
  if (graph && layout) {
    const ids = new Set(graph.nodes.map((n) => n.id));
    const read = new Set(story.visited.filter((id) => ids.has(id))).size;
    const total = graph.nodes.length;
    const scenes = h("p", "mh-flow-counter", t("flowchart.counter.scenes", { read, total }));
    scenes.dataset.counter = "scenes";
    box.appendChild(scenes);
    if (total > 0) {
      const pct = Math.min(100, Math.round((read / total) * 100));
      const bar = h("div", "mh-flow-progress");
      bar.setAttribute("aria-hidden", "true");
      const fill = h("div", "mh-flow-progress-fill");
      fill.style.width = `${pct}%`;
      bar.appendChild(fill);
      box.appendChild(bar);
    }
    const endings = endingProgress(layout, story.endings);
    if (endings.total > 0) {
      const el = h("p", "mh-flow-counter", t("flowchart.counter.endings", { reached: endings.reached, total: endings.total }));
      el.dataset.counter = "endings";
      box.appendChild(el);
    }
  }
  return box;
}

/**
 * Sommaire rapide des chapitres dans la barre latérale : un clic centre la carte sur le chapitre.
 * Anti-spoiler strict : un chapitre non découvert n'affiche que « ??? » sans identifiant et reste inerte.
 */
function renderChapterNav(
  layout: FlowLayout,
  states: ReadonlyMap<string, FlowNodeState>,
  data: FlowchartData,
  onSelect: (group: FlowGroupLayout) => void,
): HTMLElement {
  const box = h("nav", "mh-flow-chapters");
  box.setAttribute("aria-label", t("flowchart.chapters.title"));
  box.appendChild(h("h3", "mh-flow-chapters-title", t("flowchart.chapters.title")));
  const list = h("ul", "mh-flow-chapters-list");
  layout.groups.forEach((group, index) => {
    const discovered = group.nodeIds.filter((id) => isDiscovered(states.get(id))).length;
    const shown = discovered > 0 || data.revealAll;
    const li = h("li", "mh-flow-chapters-item");
    const btn = h("button", "mh-flow-chapter-btn");
    btn.type = "button";
    btn.dataset.g = String(index);
    const label = h("span", "mh-flow-chapter-label", shown ? groupTitle(group, data.chapters) : t("flowchart.group.hidden"));
    btn.appendChild(label);
    if (shown) {
      const count = h("span", "mh-flow-chapter-count", `${discovered}/${group.nodeIds.length}`);
      count.setAttribute("aria-hidden", "true");
      btn.appendChild(count);
      if (discovered === group.nodeIds.length && group.nodeIds.length > 0) btn.dataset.complete = "true";
      if (data.currentScript && group.nodeIds.includes(data.currentScript)) btn.dataset.current = "true";
      btn.addEventListener("click", () => onSelect(group));
    } else {
      btn.disabled = true;
      btn.dataset.locked = "true";
    }
    li.appendChild(btn);
    list.appendChild(li);
  });
  box.appendChild(list);
  return box;
}

/**
 * Région `aria-live` : annonce la position quand le focus clavier se déplace de nœud en nœud.
 * Visuellement masquée (`.mh-flow-sr`), jamais `display: none`.
 */
function renderLiveRegion(): HTMLParagraphElement {
  const live = h("p", "mh-flow-live mh-flow-sr");
  live.setAttribute("role", "status");
  live.setAttribute("aria-live", "polite");
  live.setAttribute("aria-atomic", "true");
  return live;
}

type A11yTreeConfig = {
  chapters: readonly FlowA11yChapter[];
  nodeIndex: ReadonlyMap<string, number>;
  labelOf: (id: string) => string;
  activatable: (id: string) => boolean;
  onActivate: (index: number) => void;
};

/**
 * Équivalent liste de la carte pour les lecteurs d'écran : `<ul>` imbriquée par chapitre, un bouton par
 * nœud (`aria-label`), dans le même ordre que le parcours clavier. Anti-spoiler (décision 5) : un nœud
 * masqué n'y apparaît que comme « scène non découverte », sans identifiant, titre ni nombre d'options.
 */
function renderA11yTree(config: A11yTreeConfig): HTMLElement {
  const box = h("div", "mh-flow-a11y");
  const title = h("h3", "mh-flow-a11y-title", t("flowchart.a11y.title"));
  title.id = "mh-flow-a11y-title";
  const help = h("p", "mh-flow-a11y-help", t("flowchart.region.help"));
  help.id = "mh-flow-keyboard-help";
  const nav = h("nav", "mh-flow-a11y-nav");
  nav.setAttribute("aria-labelledby", title.id);
  const list = h("ul", "mh-flow-a11y-list");
  for (const chapter of config.chapters) {
    const item = h("li", "mh-flow-a11y-chapter");
    item.dataset.a11ySection = chapter.id;
    if (chapter.locked) item.dataset.a11yLocked = "true";
    item.appendChild(h("h4", "mh-flow-a11y-chapter-title", chapter.title));
    const nodes = h("ul", "mh-flow-a11y-nodes");
    for (const id of chapter.nodeIds) {
      const index = config.nodeIndex.get(id);
      if (index === undefined) continue;
      const label = config.labelOf(id);
      const li = h("li");
      const button = h("button", "mh-flow-a11y-node", label);
      button.type = "button";
      // Pas de second arrêt de tabulation par nœud : le parcours clavier se fait sur la carte.
      button.tabIndex = -1;
      button.dataset.a11yNode = String(index);
      button.setAttribute("aria-label", label);
      if (!config.activatable(id)) button.setAttribute("aria-disabled", "true");
      button.addEventListener("click", () => config.onActivate(index));
      li.appendChild(button);
      nodes.appendChild(li);
    }
    item.appendChild(nodes);
    list.appendChild(item);
  }
  nav.appendChild(list);
  box.append(title, help, nav);
  return box;
}

/**
 * Construit l'écran complet (titre, compteurs, légende, carte, « Retour »). L'appelant l'ajoute au slot
 * `#ui-flowchart` et fournit `onBack`.
 */
export function renderFlowchartScreen(data: FlowchartData, onBack: () => void): HTMLElement {
  const screen = h("section", `${FLOW_SCREEN_CLASS} mh-ui-night`);
  screen.setAttribute("aria-labelledby", "mh-flow-title");

  const head = h("header", "mh-flow-head");
  const title = h("h2", "mh-flow-title", t("flowchart.title"));
  title.id = "mh-flow-title";
  const deco = h("span", "mh-flow-title-deco", t(decoKeyOf("flowchart.title")));
  deco.setAttribute("aria-hidden", "true");
  head.append(title, deco);
  if (data.onToggleRevealAll) {
    const toggle = h("label", "mh-flow-reveal");
    toggle.title = t("config.flowchart.revealAll");
    const input = h("input", "mh-flow-switch");
    input.type = "checkbox";
    input.name = "flowchartRevealAll";
    input.checked = data.revealAll;
    input.addEventListener("change", () => data.onToggleRevealAll?.(input.checked));
    toggle.append(h("span", "mh-flow-reveal-label", t("flowchart.revealAll")), input);
    head.appendChild(toggle);
  }

  const back = h("button", "mh-flow-back", t("common.back"));
  back.type = "button";
  back.addEventListener("click", onBack);
  const foot = h("footer", "mh-flow-foot");
  foot.appendChild(back);

  const graph = data.graph ?? null;
  if (!graph) {
    const empty = h("p", "mh-flow-empty", t("flowchart.empty"));
    empty.setAttribute("role", "status");
    screen.append(head, empty, foot);
    screen.dataset.empty = "true";
    return screen;
  }

  const layout = layoutOf(graph);
  const states = computeNodeStates(graph, data.story, data.currentScript, data.revealAll);
  const taken = takenEdgeIndexes(graph, data.story, states);
  const labels = visibleChoiceLabels(graph, taken, data.revealAll);

  const choiceCounts = new Map<string, number>();
  for (const e of graph.edges) if (e.kind === "choice") choiceCounts.set(e.from, (choiceCounts.get(e.from) ?? 0) + 1);
  const ctx: NodeContext = { data, endings: new Set(layout.endings), choiceCounts };

  const aside = h("aside", "mh-flow-aside");
  const countersEl = renderCounters(graph, layout, data.story);
  const legendEl = renderLegend();

  const map = h("div", "mh-flow-map");
  const scroller = h("div", "mh-flow-scroll");
  scroller.tabIndex = 0;
  scroller.setAttribute("role", "region");
  scroller.setAttribute("aria-label", t("flowchart.region"));
  scroller.setAttribute("aria-describedby", "mh-flow-keyboard-help");
  // sizer : taille `contenu x zoom`, centré ; stage : la scène à l'échelle 1 (unités de la mise en page).
  const sizer = h("div", "mh-flow-sizer");
  const stage = h("div", "mh-flow-stage");
  stage.style.width = `${layout.width}px`;
  stage.style.height = `${layout.height}px`;

  const nodeIndex = new Map<string, number>();
  graph.nodes.forEach((n, i) => nodeIndex.set(n.id, i));
  const layoutOfNode = new Map(layout.nodes.map((n) => [n.id, n]));

  // Équivalent liste et ordre de parcours clavier (FLOW-07, #206). Le nœud actif du roving tabindex est
  // la position courante si elle est découverte, sinon le premier nœud découvert, sinon le premier nœud.
  const a11yChapters = accessibleChapters(layout, data.chapters, states, data.revealAll);
  const order = focusOrder(a11yChapters);
  const currentDiscovered = data.currentScript !== null && isDiscovered(states.get(data.currentScript));
  const activeId =
    (currentDiscovered ? data.currentScript : undefined) ?? order.find((id) => isDiscovered(states.get(id))) ?? order[0];
  const activeIndex = activeId === undefined ? -1 : (nodeIndex.get(activeId) ?? -1);
  const nodeEls = new Map<string, HTMLElement>();

  // 1. Groupes et titre de la section Bonus (sous les arêtes).
  layout.groups.forEach((g, i) => {
    const discoveredCount = g.nodeIds.filter((id) => isDiscovered(states.get(id))).length;
    stage.appendChild(renderGroup(g, discoveredCount, data.revealAll, data, i));
  });
  for (const section of layout.sections) {
    if (section.headerHeight <= 0) continue;
    const sectionTitle = h("div", "mh-flow-section-title", t("flowchart.section.bonus"));
    sectionTitle.dataset.section = section.id;
    place(sectionTitle, 0, section.y, layout.width, section.headerHeight);
    sectionTitle.style.lineHeight = `${section.headerHeight}px`;
    stage.appendChild(sectionTitle);
  }

  // 2. Arêtes et ponts directs entre chapitres (avec pastille « Interlude » locale).
  const hubIds = new Set(layout.nodes.filter((n) => n.hub).map((n) => n.id));
  const bridges = computeHubBridges(graph, layout, nodeIndex, layoutOfNode, taken);
  const edgeIndex: EdgeGraphIndex = { incoming: new Map(), outgoing: new Map(), neighbors: new Map() };
  stage.appendChild(renderEdges(layout, graph, hubIds, taken, nodeIndex, edgeIndex, bridges));

  // 3. Nœuds (focalisables : roving tabindex, un seul arrêt de tabulation).
  const bridgedHubIds = new Set(bridges.map((b) => b.hubId));
  const nodeElsByIndex = new Map<number, HTMLElement>();
  graph.nodes.forEach((n, i) => {
    const box = layoutOfNode.get(n.id);
    if (!box) return;
    const el = renderNode(i, n, box, states.get(n.id) ?? "hidden", ctx, i === activeIndex);
    // Un interlude partagé remplacé par des ponts directs est masqué visuellement (y compris en silhouette).
    if (bridgedHubIds.has(n.id)) el.classList.add("mh-flow-node-bridged");
    nodeEls.set(n.id, el);
    nodeElsByIndex.set(i, el);
    stage.appendChild(el);
  });

  // 3b. Cartes hexagonales « Interlude » (même taille que les scènes) posées entre deux chapitres.
  const pillsOfNode = new Map<number, HTMLElement[]>();
  const graphNodeById = new Map(graph.nodes.map((n) => [n.id, n]));
  bridges.forEach((bridge, bridgeIdx) => {
    const hubState = states.get(bridge.hubId) ?? "hidden";
    const interactive = isInteractive(hubState);
    const pill = h(interactive ? "button" : "span", "mh-flow-hub-pill");
    if (pill instanceof HTMLButtonElement) {
      pill.type = "button";
      pill.dataset.hubTarget = bridge.hubId;
      pill.setAttribute("aria-label", nodeEls.get(bridge.hubId)?.getAttribute("aria-label") ?? t("flowchart.legend.interlude"));
    } else {
      pill.setAttribute("aria-hidden", "true");
    }
    pill.dataset.bridge = String(bridgeIdx);
    pill.dataset.state = hubState;
    pill.style.left = `${round(bridge.pillX)}px`;
    pill.style.top = `${round(bridge.pillY)}px`;
    pill.style.width = `${FLOW_VIEW_LAYOUT.nodeWidth}px`;
    pill.style.height = `${FLOW_VIEW_LAYOUT.nodeHeight}px`;

    const shape = h("span", "mh-flow-hub-shape");
    const fill = h("span", "mh-flow-hub-fill");
    if (hubState !== "hidden") {
      const hubNode = graphNodeById.get(bridge.hubId);
      const url = hubNode?.thumb ? ctx.data.thumbnail?.(hubNode.thumb) : null;
      if (url) {
        const img = h("img", "mh-flow-thumb");
        img.alt = "";
        img.loading = "lazy";
        img.decoding = "async";
        img.draggable = false;
        img.addEventListener("error", () => img.remove());
        img.src = url;
        fill.appendChild(img);
      }
      fill.appendChild(h("span", "mh-flow-id", t("flowchart.legend.interlude")));
    } else {
      fill.appendChild(h("span", "mh-flow-hub-hidden-label", t("flowchart.group.hidden")));
    }
    shape.appendChild(fill);
    pill.appendChild(shape);

    if (hubState === "visited" || hubState === "finished" || hubState === "unvisited") {
      const glyph = h("span", "mh-flow-glyph", STATE_GLYPH[hubState]);
      glyph.setAttribute("aria-hidden", "true");
      pill.appendChild(glyph);
    }
    bridge.pillEl = pill;
    const a = nodeIndex.get(bridge.fromId);
    const b = nodeIndex.get(bridge.toId);
    if (a !== undefined) pillsOfNode.set(a, [...(pillsOfNode.get(a) ?? []), pill]);
    if (b !== undefined) pillsOfNode.set(b, [...(pillsOfNode.get(b) ?? []), pill]);
    stage.appendChild(pill);
  });

  // 4. Libellés des choix empruntés, au-dessus des nœuds.
  stage.appendChild(renderLabels(layout, labels));

  // Survol / sélection : met en lumière le nœud (ou la pastille d'interlude), ses arêtes entrantes
  // (cyan) et sortantes (vert-jaune) ainsi que ses voisins directs, tout en estompant le reste.
  let lit: number | null = null;
  let litBridge: number | null = null;
  let selected: HTMLElement | null = null;
  const clearLitNode = (idx: number): void => {
    nodeElsByIndex.get(idx)?.classList.remove("is-spotlight");
    for (const n of edgeIndex.neighbors.get(idx) ?? []) nodeElsByIndex.get(n)?.classList.remove("is-neighbor");
    for (const pill of pillsOfNode.get(idx) ?? []) pill.classList.remove("is-lit");
    for (const p of edgeIndex.incoming.get(idx) ?? []) {
      p.classList.remove("is-lit", "is-in");
      if (p.dataset.defaultMarker) p.setAttribute("marker-end", p.dataset.defaultMarker);
    }
    for (const p of edgeIndex.outgoing.get(idx) ?? []) {
      p.classList.remove("is-lit", "is-out");
      if (p.dataset.defaultMarker) p.setAttribute("marker-end", p.dataset.defaultMarker);
    }
  };
  const clearLitBridge = (bIdx: number): void => {
    const b = bridges[bIdx];
    if (!b) return;
    b.pillEl?.classList.remove("is-lit");
    if (b.pathEl) {
      b.pathEl.classList.remove("is-lit", "is-in", "is-out");
      if (b.pathEl.dataset.defaultMarker) b.pathEl.setAttribute("marker-end", b.pathEl.dataset.defaultMarker);
    }
    const a = nodeIndex.get(b.fromId);
    const c = nodeIndex.get(b.toId);
    if (a !== undefined) nodeElsByIndex.get(a)?.classList.remove("is-neighbor");
    if (c !== undefined) nodeElsByIndex.get(c)?.classList.remove("is-neighbor");
  };
  const setLitBridge = (next: number | null): void => {
    if (next === litBridge && lit === null) return;
    if (lit !== null) {
      clearLitNode(lit);
      lit = null;
    }
    if (litBridge !== null) clearLitBridge(litBridge);
    litBridge = next;
    if (next !== null) {
      const b = bridges[next];
      if (!b) return;
      stage.classList.add("has-spotlight");
      b.pillEl?.classList.add("is-lit");
      if (b.pathEl) {
        b.pathEl.classList.add("is-lit", "is-in");
        b.pathEl.setAttribute("marker-end", "url(#mh-flow-arrow-in)");
      }
      const a = nodeIndex.get(b.fromId);
      const c = nodeIndex.get(b.toId);
      if (a !== undefined) nodeElsByIndex.get(a)?.classList.add("is-neighbor");
      if (c !== undefined) nodeElsByIndex.get(c)?.classList.add("is-neighbor");
    } else {
      stage.classList.remove("has-spotlight");
    }
  };
  const setLit = (next: number | null): void => {
    if (next === lit && litBridge === null) return;
    if (litBridge !== null) {
      clearLitBridge(litBridge);
      litBridge = null;
    }
    if (lit !== null) clearLitNode(lit);
    lit = next;
    if (next !== null) {
      stage.classList.add("has-spotlight");
      nodeElsByIndex.get(next)?.classList.add("is-spotlight");
      for (const n of edgeIndex.neighbors.get(next) ?? []) nodeElsByIndex.get(n)?.classList.add("is-neighbor");
      for (const pill of pillsOfNode.get(next) ?? []) pill.classList.add("is-lit");
      for (const p of edgeIndex.incoming.get(next) ?? []) {
        p.classList.add("is-lit", "is-in");
        p.setAttribute("marker-end", "url(#mh-flow-arrow-in)");
      }
      for (const p of edgeIndex.outgoing.get(next) ?? []) {
        p.classList.add("is-lit", "is-out");
        p.setAttribute("marker-end", "url(#mh-flow-arrow-out)");
      }
    } else {
      stage.classList.remove("has-spotlight");
    }
  };
  stage.addEventListener("pointerover", (ev) => {
    const pill = ev.target instanceof Element ? ev.target.closest<HTMLElement>(".mh-flow-hub-pill[data-bridge]") : null;
    if (pill) {
      setLitBridge(Number(pill.dataset.bridge));
      return;
    }
    const target = ev.target instanceof Element ? ev.target.closest<HTMLElement>(".mh-flow-node[data-n]") : null;
    if (target) {
      setLit(Number(target.dataset.n));
    } else {
      setLit(selected ? Number(selected.dataset.n) : null);
    }
  });
  stage.addEventListener("pointerleave", () => setLit(selected ? Number(selected.dataset.n) : null));

  sizer.appendChild(stage);
  scroller.appendChild(sizer);

  // Pan, zoom, centrage. `initialScale` : le zoom est conservé d'une ouverture à l'autre (mémoire du module).
  const zoomValue = h("output", "mh-flow-zoom-value");
  zoomValue.title = t("flowchart.zoom.reset");
  const showZoom = (scale: number): void => {
    zoomValue.textContent = t("flowchart.zoom.value", { percent: Math.round(scale * 100) });
  };
  let syncTools = (): void => {};
  const viewport = attachViewport({
    scroller,
    sizer,
    stage,
    content: { width: layout.width, height: layout.height },
    onScaleChange: (scale) => {
      showZoom(scale);
      syncTools();
    },
  });
  showZoom(viewport.getScale());
  zoomValue.addEventListener("click", () => viewport.setScale(1));

  let openDetailRef: (target: HTMLElement, nodeId: string) => void = () => {};
  const chapterNavEl =
    layout.groups.length > 0
      ? renderChapterNav(layout, states, data, (group) => {
          viewport.centerOn({ x: group.x, y: group.y, width: group.width, height: Math.min(group.height, 260) }, true);
          const firstId = group.nodeIds.find((id) => isInteractive(states.get(id)));
          const firstEl = firstId ? nodeEls.get(firstId) : undefined;
          if (firstId && firstEl) openDetailRef(firstEl, firstId);
        })
      : null;
  if (chapterNavEl) aside.append(countersEl, chapterNavEl, legendEl);
  else aside.append(countersEl, legendEl);

  const currentBox = data.currentScript ? layoutOfNode.get(data.currentScript) : undefined;
  const tools = renderTools(viewport, currentBox ? () => viewport.centerOn(currentBox, true) : null, zoomValue);
  syncTools = tools.sync;
  tools.sync();

  // Volet de détails d'un nœud ouvert (clic, `Entrée` ou bouton de la liste équivalente).
  let detail: HTMLElement | null = null;
  const closeDetail = (restoreFocus: boolean): void => {
    detail?.remove();
    detail = null;
    const previous = selected;
    previous?.removeAttribute("data-selected");
    selected = null;
    setLit(null);
    // Échap = retour : le focus revient au nœud d'origine, pas en haut de la carte.
    if (restoreFocus) (previous ?? scroller).focus({ preventScroll: true });
  };
  const deps: ReplayDeps = { confirm: data.confirm, replay: data.replay };
  const openDetail = (target: HTMLElement, nodeId: string): void => {
    const details = describeNode(graph, nodeId, states.get(nodeId), data.story, layout.endings, data.chapters, data.thumbnail);
    if (!details) return;
    // Précharge le script et son premier écran dès l'ouverture du volet de détail.
    data.onPrefetch?.({ id: details.id, file: details.file });
    closeDetail(false);
    selected = target;
    target.dataset.selected = "true";
    setLit(Number(target.dataset.n));
    detail = renderDetailPanel(details, deps, () => closeDetail(true));
    detail.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      // Échap ferme d'abord le volet ; l'écran ne se ferme qu'à l'Échap suivant.
      e.stopPropagation();
      closeDetail(true);
    });
    map.appendChild(detail);
    detail.focus({ preventScroll: true });
  };
  openDetailRef = openDetail;
  scroller.addEventListener("click", (ev) => {
    const pill = ev.target instanceof Element ? ev.target.closest<HTMLElement>(".mh-flow-hub-pill[data-hub-target]") : null;
    if (pill?.dataset.hubTarget) {
      const hubEl = nodeEls.get(pill.dataset.hubTarget);
      if (hubEl) openDetail(hubEl, pill.dataset.hubTarget);
      return;
    }
    const target = ev.target instanceof Element ? ev.target.closest<HTMLElement>(".mh-flow-node[data-n]") : null;
    if (!target) return;
    const node = graph.nodes[Number(target.dataset.n)];
    if (!node) return;
    openDetail(target, node.id);
  });
  if (data.onPrefetch) {
    let hoverTimer: ReturnType<typeof setTimeout> | undefined;
    let lastHoveredId: string | null = null;
    scroller.addEventListener("pointerover", (ev) => {
      const target = ev.target instanceof Element ? ev.target.closest<HTMLElement>(".mh-flow-node[data-n]") : null;
      if (!target) return;
      const node = graph.nodes[Number(target.dataset.n)];
      if (!node || node.id === lastHoveredId || !isInteractive(states.get(node.id))) return;
      lastHoveredId = node.id;
      if (hoverTimer !== undefined) clearTimeout(hoverTimer);
      hoverTimer = setTimeout(() => {
        hoverTimer = undefined;
        data.onPrefetch?.({ id: node.id, file: node.file });
      }, 150);
    });
    scroller.addEventListener("pointerleave", () => {
      if (hoverTimer !== undefined) {
        clearTimeout(hoverTimer);
        hoverTimer = undefined;
      }
      lastHoveredId = null;
    });
  }

  // ── Clavier par nœud (FLOW-07, #206) : flèches = voisin par arête, Entrée = volet, Home/End, Échap ──
  const live = renderLiveRegion();

  /** Annonce le libellé accessible du nœud dans la région `aria-live` (jamais son identifiant s'il est masqué). */
  const announce = (el: HTMLElement): void => {
    live.textContent = el.getAttribute("aria-label") ?? "";
    setLit(Number(el.dataset.n));
  };

  /** Déplace le focus sur un nœud : roving tabindex, annonce, éclairage de ses arêtes, défilement minimal. */
  const focusNode = (id: string): void => {
    const el = nodeEls.get(id);
    if (!el) return;
    for (const node of nodeEls.values()) node.tabIndex = node === el ? 0 : -1;
    el.focus({ preventScroll: true });
    announce(el);
    if (typeof el.scrollIntoView === "function") {
      try {
        el.scrollIntoView({ block: "nearest", inline: "nearest" });
      } catch {
        // Environnement sans défilement (jsdom) : rien à faire.
      }
    }
  };

  for (const [id, el] of nodeEls) {
    el.addEventListener("focus", () => {
      for (const node of nodeEls.values()) node.tabIndex = node === el ? 0 : -1;
      announce(el);
    });
    el.addEventListener("keydown", (ev) => {
      if (ev.ctrlKey || ev.altKey || ev.metaKey) return;
      const direction = ARROW_DIRECTIONS[ev.key];
      if (direction) {
        ev.preventDefault();
        // La carte défile avec les flèches quand c'est elle qui a le focus ; sur un nœud, les flèches
        // naviguent : on empêche l'événement d'atteindre la région (et son défilement clavier).
        ev.stopPropagation();
        const next = neighborNode(graph, layout, id, direction);
        if (next) focusNode(next);
        return;
      }
      if (ev.key === "Home" || ev.key === "End") {
        ev.preventDefault();
        ev.stopPropagation();
        const target = ev.key === "Home" ? order[0] : order[order.length - 1];
        if (target) focusNode(target);
        return;
      }
      if (ev.key === "Enter" || ev.key === " ") {
        if (!isInteractive(states.get(id))) return; // non ouvrable (`aria-disabled`) : aucune action
        ev.preventDefault();
        ev.stopPropagation();
        openDetail(el, id);
      }
    });
  }

  // Liste équivalente pour lecteurs d'écran : un bouton par nœud, activé comme un clic sur la carte.
  const a11y = renderA11yTree({
    chapters: a11yChapters,
    nodeIndex,
    labelOf: (id) => nodeEls.get(id)?.getAttribute("aria-label") ?? "",
    activatable: (id) => isInteractive(states.get(id)),
    onActivate: (index) => {
      const node = graph.nodes[index];
      if (!node) return;
      focusNode(node.id);
      const el = nodeEls.get(node.id);
      if (el && isInteractive(states.get(node.id))) openDetail(el, node.id);
    },
  });

  map.append(scroller, tools.el);
  screen.append(head, aside, map, live, a11y, foot);

  // Position initiale : en portrait, on ajuste d'abord le zoom à la largeur (un chapitre à la fois en
  // défilement), puis on centre le nœud courant. L'écran est ajouté au DOM de façon synchrone par l'appelant.
  queueMicrotask(() => {
    if (isPortrait()) {
      const remembered = getRememberedScale();
      const fit = Math.min(1, (scroller.clientWidth - 6) / layout.width);
      if (fit > 0 && fit < viewport.getScale()) viewport.setScale(fit);
      // L'ajustement portrait ne doit pas écraser le zoom paysage mémorisé pour les ouvertures suivantes.
      setRememberedScale(remembered);
    }
    if (currentBox) {
      viewport.centerOn(currentBox);
    } else if (layout.groups[0]) {
      const firstGroup = layout.groups[0];
      viewport.centerOn({ x: firstGroup.x, y: 0, width: firstGroup.width, height: 1 });
    }
    scroller.focus({ preventScroll: true });
  });
  return screen;
}

function toolButton(cls: string, label: string, glyph: string, onClick: () => void): HTMLButtonElement {
  const btn = h("button", `mh-flow-tool ${cls}`, glyph);
  btn.type = "button";
  btn.setAttribute("aria-label", label);
  btn.title = label;
  btn.addEventListener("click", onClick);
  return btn;
}

/** Boutons ronds (zoom +, zoom −, centrer sur ma position) et pourcentage de zoom, au-dessus de la carte. */
function renderTools(
  viewport: ReturnType<typeof attachViewport>,
  center: (() => void) | null,
  zoomValue: HTMLElement,
): { el: HTMLElement; sync: () => void } {
  const box = h("div", "mh-flow-tools");
  box.setAttribute("role", "group");
  box.setAttribute("aria-label", t("flowchart.tools"));
  const zoomIn = toolButton("mh-flow-zoom-in", t("flowchart.zoom.in"), "+", () => viewport.zoomBy(ZOOM_STEP));
  const zoomOut = toolButton("mh-flow-zoom-out", t("flowchart.zoom.out"), "\u2212", () => viewport.zoomBy(1 / ZOOM_STEP));
  const centre = toolButton("mh-flow-center", t("flowchart.center"), "", () => center?.());
  centre.disabled = center === null;
  // Pas de position courante (écran titre) : bouton inactif, l'état est dit en toutes lettres.
  if (center === null) centre.title = t("flowchart.center.none");
  const sync = (): void => {
    zoomIn.disabled = viewport.getScale() >= MAX_SCALE - 1e-9;
    zoomOut.disabled = viewport.getScale() <= MIN_SCALE + 1e-9;
  };
  box.append(zoomIn, zoomValue, zoomOut, centre);
  return { el: box, sync };
}
