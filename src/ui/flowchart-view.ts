/**
 * Écran « Flowchart » : l'histoire en arbre vertical lumineux, chapitre par chapitre (FLOW-05, #197).
 *
 * Docs : `docs/ANALYSE_HUD_ORIGINAL.md` §7, `docs/DESIGN.md` et `docs/ENCHAINEMENT_SCRIPTS.md`.
 *
 * - `layoutTree` (pure) place les scènes ; ce module rend les intertitres, les liens (SVG), les scènes (DOM) et
 *   l'index des chapitres. Le défilement est natif.
 * - Anti-spoiler (décision 5) : un nœud non visité est une silhouette **sans** identifiant de script, vignette ni
 *   libellé de choix (seul son rang « Scène n » dans le chapitre est affiché), sauf si `revealAll`.
 * - Un état n'est jamais codé par la seule couleur : forme de la carte, mention « Vous êtes ici », `aria-label`.
 * - Aucune image du jeu embarquée : les vignettes et le fond viennent des assets de l'utilisateur.
 *
 * Accessibilité (FLOW-07, #206) : flèches = scène voisine, `Entrée` = volet, `Home`/`End`, `Échap` = retour,
 * liste `<ul>` équivalente par chapitre (`.mh-flow-a11y`) et région `aria-live`.
 */
import { choiceLabelLines, endingProgress, groupTitle } from "@/core/flow-graph.js";
import type { FlowLayout, GraphNode, StoryGraph } from "@/core/flow-graph.js";
import { layoutTree, TREE, type FlowBand, type TreeLayout } from "@/ui/flowchart-tree.js";
import { describeNode, renderDetailPanel, type ReplayDeps } from "@/ui/flowchart-detail.js";
import { t } from "@/ui/i18n.js";
import { chapterLabel } from "@/ui/chapter-label.js";
import type { StoryProgress } from "@/ui/types.js";
import "./night.css";
import "./flowchart-view.css";

const SVG_NS = "http://www.w3.org/2000/svg";

/** Classe de l'écran (surchargée par `.mh-ui-flowchart > .mh-flow-screen` pour la position). */
export const FLOW_SCREEN_CLASS = "mh-flow-screen";

/** Images du manifeste utilisées en décor (variables `--mh-asset-*`). */
export const FLOW_ASSET_KEYS = ["c_background", "c_kusa3"] as const;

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
    const raw = groupTitle(group, chapters);
    // Un simple numéro de chapitre ne révèle rien ; un titre propre reste masqué.
    const numbered = /^第[\d.]+章/.test(raw);
    return {
      id: `g${index}`,
      title: shown || numbered ? chapterLabel(raw) : t("flowchart.group.hidden"),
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

const layoutCache = new WeakMap<StoryGraph, TreeLayout>();

/** Mise en page d'un graphe, calculée une seule fois par objet graphe. */
export function layoutOf(graph: StoryGraph): TreeLayout {
  let layout = layoutCache.get(graph);
  if (!layout) {
    layout = layoutTree(graph);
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

function button(cls: string, text: string, onClick: () => void): HTMLButtonElement {
  const btn = h("button", cls, text);
  btn.type = "button";
  btn.addEventListener("click", onClick);
  return btn;
}

/** Texte rendu par CSS (`content: attr(data-text)`) : il n'entre pas dans le texte visible du bouton (axe SC 2.5.3). */
function generated(cls: string, text: string): HTMLSpanElement {
  const el = h("span", cls);
  el.dataset.text = text;
  el.setAttribute("aria-hidden", "true");
  return el;
}

function nodeLabel(node: GraphNode, name: string, state: FlowNodeState, choiceCount: number, endingReached: boolean): string {
  // Anti-spoiler (décision 5) : un nœud masqué n'est décrit que par son état.
  if (state === "hidden") return t("flowchart.node.hidden");
  const base = t(
    state === "current"
      ? "flowchart.node.current"
      : state === "finished"
        ? "flowchart.node.finished"
        : state === "visited"
          ? "flowchart.node.visited"
          : "flowchart.node.unvisited",
    { name },
  );
  const kind =
    node.kind === "choice"
      ? t("flowchart.kind.choice", { n: choiceCount })
      : node.kind === "end"
        ? endingReached
          ? t("flowchart.kind.endReached")
          : t("flowchart.kind.end")
        : "";
  return kind ? `${base}, ${kind}` : base;
}

type NodeSpec = {
  index: number;
  node: GraphNode;
  name: string;
  state: FlowNodeState;
  label: string;
  url: string | null;
  reached: boolean;
  choice?: { label: string; more: number };
};

function renderNode(spec: NodeSpec): HTMLElement {
  const { node, state } = spec;
  const el = h("div", "mh-flow-node");
  el.dataset.n = String(spec.index);
  el.dataset.state = state;
  el.tabIndex = -1;
  // Tous les nœuds sont des boutons pour l'arbre d'accessibilité ; les silhouettes masquées restent inactives.
  el.setAttribute("role", "button");
  el.setAttribute("aria-label", spec.label);
  const fill = h("span", "mh-flow-fill");
  el.append(fill, generated("mh-flow-name", spec.name));
  if (!isInteractive(state)) {
    el.setAttribute("aria-disabled", "true");
    return el;
  }
  el.dataset.id = node.id;
  el.dataset.kind = node.kind;
  el.dataset.interactive = "true";
  if (node.kind === "end") el.dataset.ending = spec.reached ? "reached" : "pending";
  if (spec.url) {
    const img = h("img", "mh-flow-thumb");
    img.alt = "";
    img.loading = "lazy";
    img.decoding = "async";
    img.draggable = false;
    img.addEventListener("error", () => img.remove());
    img.src = spec.url;
    fill.appendChild(img);
  }
  if (state === "current") {
    el.setAttribute("aria-current", "location");
    el.appendChild(generated("mh-flow-marker", t("flowchart.here")));
  }
  if (spec.choice) {
    const lines = labelLines(spec.choice.label);
    if (spec.choice.more > 0 && lines.length) lines[lines.length - 1] += ` (+${spec.choice.more})`;
    const choice = generated("mh-flow-choice", lines.join("\n"));
    choice.title = choiceLabelLines(spec.choice.label).join(" ");
    el.appendChild(choice);
  }
  return el;
}

/** Position horizontale relative à l'axe des chapitres (`--mh-flow-axis`, voir la feuille de style). */
const atAxis = (dx: number): string => `calc(var(--mh-flow-axis) + ${dx}px)`;

function renderTree(band: FlowBand, graph: StoryGraph, taken: ReadonlySet<number>): HTMLElement {
  const stepX = TREE.nodeWidth + TREE.gapX;
  const stepY = TREE.nodeHeight + TREE.gapY;
  const tree = h("div", "mh-flow-tree");
  tree.style.height = `${TREE.pad + band.depth * stepY}px`;
  const svg = s("svg", { width: 1, height: 1 }, "mh-flow-edges");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const lit: SVGElement[] = [];
  graph.edges.forEach((edge, i) => {
    const chain = band.chains.get(`${edge.from}\u0000${edge.to}`);
    if (!chain || edge.from === edge.to) return;
    const top = (level: number): number => TREE.pad + level * stepY;
    let x = chain[0]!.col * stepX;
    let d = `M${x} ${top(chain[0]!.level) + TREE.nodeHeight}`;
    chain.slice(1).forEach((cell, k) => {
      const nx = cell.col * stepX;
      const bus = top(cell.level) - TREE.gapY / 2;
      if (nx !== x) d += `V${bus}H${nx}`;
      d += `V${k < chain.length - 2 ? top(cell.level) + TREE.nodeHeight : top(cell.level)}`;
      x = nx;
    });
    const path = s("path", { d }, "mh-flow-edge");
    path.dataset.kind = edge.kind;
    if (taken.has(i)) {
      path.dataset.taken = "true";
      lit.push(path);
    } else {
      svg.appendChild(path);
    }
  });
  // Les liens parcourus passent au-dessus des autres.
  svg.append(...lit);
  tree.appendChild(svg);
  return tree;
}

function progressBar(read: number, total: number): HTMLElement {
  const bar = h("span", "mh-flow-bar");
  bar.setAttribute("aria-hidden", "true");
  const fill = h("b");
  fill.style.width = `${total ? (100 * read) / total : 0}%`;
  bar.appendChild(fill);
  return bar;
}

function renderCounters(graph: StoryGraph, layout: FlowLayout, story: StoryProgress): HTMLElement {
  const box = h("div", "mh-flow-counters");
  const ids = new Set(graph.nodes.map((n) => n.id));
  const read = new Set(story.visited.filter((id) => ids.has(id))).size;
  const scenes = h("p", "mh-flow-counter", t("flowchart.counter.scenes", { read, total: graph.nodes.length }));
  scenes.dataset.counter = "scenes";
  box.appendChild(scenes);
  const endings = endingProgress(layout, story.endings);
  if (endings.total > 0) {
    const el = h("p", "mh-flow-counter", t("flowchart.counter.endings", { reached: endings.reached, total: endings.total }));
    el.dataset.counter = "endings";
    box.appendChild(el);
  }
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
 * Construit l'écran complet (titre, commandes, index des chapitres, arbre). L'appelant l'ajoute au slot
 * `#ui-flowchart` et fournit `onBack`.
 */
export function renderFlowchartScreen(data: FlowchartData, onBack: () => void): HTMLElement {
  const screen = h("section", `${FLOW_SCREEN_CLASS} mh-ui-night`);
  screen.setAttribute("aria-labelledby", "mh-flow-title");

  const head = h("header", "mh-flow-head");
  const title = h("h2", "mh-flow-title", t("flowchart.title"));
  title.id = "mh-flow-title";
  const spacer = h("span", "mh-flow-head-spacer");
  head.append(title, spacer);

  const back = button("mh-flow-back", t("common.back"), onBack);
  const key = h("kbd", "mh-flow-key", t("flowchart.back.key"));
  key.setAttribute("aria-hidden", "true");
  const backGroup = h("div", "mh-flow-back-group");
  backGroup.append(key, back);

  const reveal = h("label", "mh-flow-reveal");
  reveal.title = t("config.flowchart.revealAll");
  if (data.onToggleRevealAll) {
    const input = h("input", "mh-flow-switch");
    input.type = "checkbox";
    input.name = "flowchartRevealAll";
    input.checked = data.revealAll;
    input.addEventListener("change", () => data.onToggleRevealAll?.(input.checked));
    reveal.append(input, h("span", "mh-flow-reveal-label", t("flowchart.revealAll")));
  }

  const graph = data.graph ?? null;
  if (!graph) {
    if (data.onToggleRevealAll) head.appendChild(reveal);
    head.appendChild(backGroup);
    const empty = h("p", "mh-flow-empty", t("flowchart.empty"));
    empty.setAttribute("role", "status");
    screen.append(head, empty);
    screen.dataset.empty = "true";
    return screen;
  }

  const layout = layoutOf(graph);
  const states = computeNodeStates(graph, data.story, data.currentScript, data.revealAll);
  const taken = takenEdgeIndexes(graph, data.story, states);
  const choices = new Map<string, { label: string; more: number }>();
  for (const [index, info] of visibleChoiceLabels(graph, taken, data.revealAll)) choices.set(graph.edges[index]!.to, info);
  const choiceCounts = new Map<string, number>();
  for (const e of graph.edges) if (e.kind === "choice") choiceCounts.set(e.from, (choiceCounts.get(e.from) ?? 0) + 1);
  const endings = new Set(layout.endings);
  const nodeIndex = new Map<string, number>(graph.nodes.map((n, i) => [n.id, i]));
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));

  title.after(renderCounters(graph, layout, data.story));

  const map = h("div", "mh-flow-map");
  const scroller = h("div", "mh-flow-scroll");
  scroller.tabIndex = 0;
  scroller.setAttribute("role", "region");
  scroller.setAttribute("aria-label", t("flowchart.region"));
  scroller.setAttribute("aria-describedby", "mh-flow-keyboard-help");
  const rail = h("nav", "mh-flow-rail");
  rail.setAttribute("aria-label", t("flowchart.chapters.title"));

  const a11yChapters = accessibleChapters(layout, data.chapters, states, data.revealAll);
  const order = focusOrder(a11yChapters);
  const nodeEls = new Map<string, HTMLElement>();
  const names = new Map<string, string>();
  const allNodes: HTMLElement[] = [];

  const makeNode = (id: string, name: string, state: FlowNodeState): HTMLElement => {
    const node = byId.get(id)!;
    const reached = node.kind === "end" && endings.has(id);
    const el = renderNode({
      index: nodeIndex.get(id)!,
      node,
      name,
      state,
      label: nodeLabel(node, name, state, choiceCounts.get(id) ?? 0, reached),
      url: node.thumb ? (data.thumbnail?.(node.thumb) ?? null) : null,
      reached,
      choice: state === "hidden" ? undefined : choices.get(id),
    });
    allNodes.push(el);
    if (!nodeEls.has(id) || (nodeEls.get(id)!.dataset.state === "hidden" && state !== "hidden")) {
      nodeEls.set(id, el);
      names.set(id, name);
    }
    return el;
  };

  const stage = h("div", "mh-flow-stage");
  scroller.appendChild(stage);

  // ── Chapitres ──
  const sections: HTMLElement[] = [];
  const railButtons: HTMLButtonElement[] = [];
  let currentSection = -1;
  let syncFold = (): void => {};
  const setOpen = (i: number, open: boolean): void => {
    const section = sections[i]!;
    section.classList.toggle("is-closed", !open);
    section.querySelector(".mh-flow-chapter-head")!.setAttribute("aria-expanded", String(open));
    section.querySelector(".mh-flow-chapter-toggle")!.textContent = t(open ? "flowchart.collapse" : "flowchart.expand");
    syncFold();
  };
  layout.bands.forEach((band, i) => {
    if (band.side && !layout.bands[i - 1]?.side) {
      stage.appendChild(h("h3", "mh-flow-side", t("flowchart.side")));
      rail.appendChild(h("p", "mh-flow-rail-side", t("flowchart.side")));
    }
    const chapterTitle = a11yChapters[i]!.title;
    const total = band.nodeIds.length;
    const read = band.nodeIds.filter((id) => data.story.visited.includes(id)).length;
    const section = h("section", "mh-flow-chapter");
    section.dataset.chapter = String(i);

    const heading = h("h3", "mh-flow-chapter-title");
    const toggle = button("mh-flow-chapter-head", "", () => setOpen(i, section.classList.contains("is-closed")));
    toggle.setAttribute("aria-expanded", "true");
    const meta = h("span", "mh-flow-chapter-meta");
    meta.append(
      h("span", "mh-flow-chapter-count", t("flowchart.chapter.count", { read, total })),
      progressBar(read, total),
      h("span", "mh-flow-chapter-toggle", t("flowchart.collapse")),
    );
    toggle.append(h("span", "mh-flow-chapter-name", chapterTitle), meta);
    heading.appendChild(toggle);

    const tree = renderTree(band, graph, taken);
    band.nodeIds.forEach((id, k) => {
      const cell = band.cells.get(id)!;
      const el = makeNode(id, t("flowchart.scene", { n: k + 1 }), states.get(id) ?? "hidden");
      el.style.left = atAxis(cell.col * (TREE.nodeWidth + TREE.gapX) - TREE.nodeWidth / 2);
      el.style.top = `${TREE.pad + cell.level * (TREE.nodeHeight + TREE.gapY)}px`;
      tree.appendChild(el);
      if (id === data.currentScript) currentSection = i;
    });
    section.append(heading, tree);
    sections.push(section);
    stage.appendChild(section);

    if (band.hubAfter !== null) {
      // L'interlude partagé n'est ouvert qu'aux passages réellement franchis.
      const hub = band.hubAfter;
      const passed =
        data.revealAll || graph.edges.some((e) => e.to === hub && band.nodeIds.includes(e.from) && isDiscovered(states.get(e.from)));
      const state = passed ? (states.get(hub) ?? "hidden") : "hidden";
      const link = h("div", "mh-flow-link");
      if (isDiscovered(state)) link.dataset.taken = "true";
      const el = makeNode(band.hubAfter, t("flowchart.interlude"), state);
      el.style.left = atAxis(-TREE.nodeWidth / 2);
      link.appendChild(el);
      stage.appendChild(link);
    }

    const jump = button("mh-flow-rail-item", "", () => {
      setOpen(i, true);
      section.scrollIntoView?.({ block: "start" });
    });
    jump.append(h("span", "mh-flow-rail-name", chapterTitle), h("span", "mh-flow-rail-count", `${read}/${total}`), progressBar(read, total));
    railButtons.push(jump);
    rail.appendChild(jump);
  });
  stage.appendChild(h("div", "mh-flow-end"));

  // Index : le chapitre en tête de la zone visible est marqué.
  const spy = (): void => {
    let active = 0;
    sections.forEach((section, i) => {
      if (section.offsetTop <= scroller.scrollTop + 60) active = i;
    });
    railButtons.forEach((btn, i) => btn.setAttribute("aria-current", String(i === active)));
    railButtons[active]?.scrollIntoView?.({ block: "nearest" });
  };
  scroller.addEventListener("scroll", spy);

  // ── Commandes de l'en-tête ──
  const current = data.currentScript !== null && isDiscovered(states.get(data.currentScript)) ? data.currentScript : null;
  const goHere = (): void => {
    if (current === null) return;
    if (currentSection >= 0) setOpen(currentSection, true);
    nodeEls.get(current)?.scrollIntoView?.({ block: "center" });
    spy();
  };
  const centre = button("mh-flow-command mh-flow-center", t("flowchart.center.short"), goHere);
  centre.setAttribute("aria-label", t("flowchart.center"));
  centre.disabled = current === null;
  if (current === null) centre.title = t("flowchart.center.none");
  const allClosed = (): boolean => sections.every((section) => section.classList.contains("is-closed"));
  const fold = button("mh-flow-command mh-flow-fold", t("flowchart.collapseAll"), () => {
    const open = allClosed();
    sections.forEach((_, i) => setOpen(i, open));
  });
  syncFold = () => {
    fold.textContent = t(allClosed() ? "flowchart.expandAll" : "flowchart.collapseAll");
  };
  head.append(centre, fold);
  if (data.onToggleRevealAll) head.appendChild(reveal);
  head.appendChild(backGroup);

  // Volet de détails d'un nœud ouvert (clic, `Entrée` ou bouton de la liste équivalente).
  let detail: HTMLElement | null = null;
  let selected: HTMLElement | null = null;
  const closeDetail = (restoreFocus: boolean): void => {
    detail?.remove();
    detail = null;
    const previous = selected;
    previous?.removeAttribute("data-selected");
    selected = null;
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

  // ── Clavier par nœud (FLOW-07, #206) : flèches = scène voisine, Entrée = volet, Home/End ──
  const live = renderLiveRegion();
  const rove = (el: HTMLElement): void => {
    for (const node of allNodes) node.tabIndex = node === el ? 0 : -1;
  };
  const sectionOf = (el: HTMLElement): number => Number(el.closest<HTMLElement>(".mh-flow-chapter")?.dataset.chapter ?? -1);
  const focusElement = (el: HTMLElement): void => {
    const i = sectionOf(el);
    if (i >= 0 && sections[i]!.classList.contains("is-closed")) setOpen(i, true);
    rove(el);
    el.focus({ preventScroll: true });
    live.textContent = el.getAttribute("aria-label") ?? "";
    el.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  };
  const focusNode = (id: string | undefined): void => {
    const el = id === undefined ? undefined : nodeEls.get(id);
    if (el) focusElement(el);
  };

  for (const el of allNodes) {
    const node = graph.nodes[Number(el.dataset.n)]!;
    const openable = el.dataset.interactive === "true";
    el.addEventListener("focus", () => {
      rove(el);
      live.textContent = el.getAttribute("aria-label") ?? "";
    });
    el.addEventListener("click", () => {
      if (openable) openDetail(el, node.id);
    });
    el.addEventListener("keydown", (ev) => {
      if (ev.ctrlKey || ev.altKey || ev.metaKey) return;
      const direction = ARROW_DIRECTIONS[ev.key];
      if (direction) {
        ev.preventDefault();
        ev.stopPropagation();
        if (el.parentElement?.classList.contains("mh-flow-link")) {
          // Interlude répété : haut et bas suivent l'ordre affiché.
          const step = direction === "up" ? -1 : direction === "down" ? 1 : 0;
          const next = allNodes[allNodes.indexOf(el) + step];
          if (step !== 0 && next) focusElement(next);
          return;
        }
        focusNode(neighborNode(graph, layout, node.id, direction) ?? undefined);
        return;
      }
      if (ev.key === "Home" || ev.key === "End") {
        ev.preventDefault();
        ev.stopPropagation();
        focusNode(ev.key === "Home" ? order[0] : order[order.length - 1]);
        return;
      }
      if ((ev.key === "Enter" || ev.key === " ") && openable) {
        ev.preventDefault();
        ev.stopPropagation();
        openDetail(el, node.id);
      }
    });
  }
  const first = current ?? order.find((id) => isDiscovered(states.get(id))) ?? order[0];
  if (first !== undefined) nodeEls.get(first)?.setAttribute("tabindex", "0");

  if (data.onPrefetch) {
    let hoverTimer: ReturnType<typeof setTimeout> | undefined;
    let lastHoveredId: string | null = null;
    scroller.addEventListener("pointerover", (ev) => {
      const target = ev.target instanceof Element ? ev.target.closest<HTMLElement>(".mh-flow-node[data-interactive]") : null;
      const node = target ? graph.nodes[Number(target.dataset.n)] : undefined;
      if (!node || node.id === lastHoveredId) return;
      lastHoveredId = node.id;
      clearTimeout(hoverTimer);
      hoverTimer = setTimeout(() => data.onPrefetch?.({ id: node.id, file: node.file }), 150);
    });
    scroller.addEventListener("pointerleave", () => {
      clearTimeout(hoverTimer);
      lastHoveredId = null;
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

  map.append(scroller, rail);
  screen.append(head, map, live, a11y);

  // L'écran est ajouté au DOM de façon synchrone par l'appelant : on se place ensuite sur la scène en cours.
  queueMicrotask(() => {
    goHere();
    spy();
    scroller.focus({ preventScroll: true });
  });
  return screen;
}
