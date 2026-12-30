/**
 * Mise en page de l'écran Flowchart : fonction pure, un arbre vertical par chapitre, lecture de haut en bas.
 *
 * Chaque chapitre est centré sur le même axe (x = 0), les frères s'ouvrent de part et d'autre. Les interludes
 * partagés (`hub`) n'appartiennent à aucun chapitre : ils sont rendus entre un chapitre qui y mène et le suivant.
 */
import type { FlowLayout, FlowNodeLayout, StoryGraph } from "@/core/flow-graph.js";
import { layoutFlowchart } from "@/core/flow-layout.js";

export const TREE = { nodeWidth: 112, nodeHeight: 88, gapX: 28, gapY: 26, pad: 14, head: 80, link: 124 } as const;

export type FlowBand = {
  /** Indices dans le graphe, dans l’ordre des choix du scénario. */
  edgeIndices: number[];
  nodeIds: readonly string[];
  /** Chapitre hors du récit principal. */
  side: boolean;
  /** Colonne (0 = axe) et niveau de chaque nœud. */
  cells: Map<string, Cell>;
  /** Tracé (en cellules) de chaque lien, clé `from\u0000to`. */
  chains: Map<string, Cell[]>;
  depth: number;
  /** Interlude partagé affiché à la suite du chapitre. */
  hubAfter: string | null;
};

export type TreeLayout = FlowLayout & { bands: FlowBand[] };

type Link = { from: string; to: string };
export type Cell = { col: number; level: number };

/** Colonnes et niveaux d'un ensemble de nœuds ; renvoie aussi le tracé (en cellules) de chaque arête. */
function place(ids: readonly string[], links: readonly Link[]): { cells: Map<string, Cell>; chains: Map<string, Cell[]> } {
  const out = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const { from, to } of links) if (from !== to && !out.get(from)!.includes(to)) out.get(from)!.push(to);

  // Cycles : les arêtes qui remontent sont ignorées pour le calcul des niveaux.
  const state = new Map<string, 1 | 2>();
  const back = new Set<string>();
  const order: string[] = [];
  const visit = (id: string): void => {
    state.set(id, 1);
    for (const next of [...out.get(id)!].reverse()) {
      if (state.get(next) === 1) back.add(`${id}\u0000${next}`);
      else if (!state.has(next)) visit(next);
    }
    state.set(id, 2);
    order.push(id);
  };
  // Parcours à rebours : après retournement, les frères gardent l'ordre des arêtes.
  for (const id of [...ids].reverse()) if (!state.has(id)) visit(id);
  order.reverse();

  const forward = (id: string): string[] => out.get(id)!.filter((next) => !back.has(`${id}\u0000${next}`));
  const level = new Map<string, number>(ids.map((id) => [id, 0]));
  for (const id of order) for (const next of forward(id)) level.set(next, Math.max(level.get(next)!, level.get(id)! + 1));

  // Les scènes sans aucun lien (annexes) s'empilent au lieu de former une longue rangée.
  const linked = new Set(links.flatMap((l) => [l.from, l.to]));
  let free = 0;
  for (const id of ids) if (!linked.has(id)) level.set(id, free++);

  // Éléments par niveau : les nœuds, et un relais partagé par arrivée pour les arêtes qui sautent des niveaux.
  const parents = new Map<string, string[]>();
  const levels: string[][] = [];
  const add = (key: string, at: number): void => {
    if (parents.has(key)) return;
    parents.set(key, []);
    (levels[at] ??= []).push(key);
  };
  for (const id of order) add(id, level.get(id)!);
  const relays = new Map<string, string[]>();
  for (const id of order) {
    for (const next of forward(id)) {
      let previous = id;
      const chain = [id];
      for (let l = level.get(id)! + 1; l < level.get(next)!; l++) {
        const relay = `${next}\u0000${l}`;
        add(relay, l);
        if (!parents.get(relay)!.includes(previous)) parents.get(relay)!.push(previous);
        previous = relay;
        chain.push(relay);
      }
      parents.get(next)!.push(previous);
      chain.push(next);
      relays.set(`${id}\u0000${next}`, chain);
    }
  }

  const cells = new Map<string, Cell>();
  for (let l = 0; l < levels.length; l++) {
    const wanted = (levels[l] ?? []).map((key, rank) => {
      const cols = parents.get(key)!.map((p) => cells.get(p)!.col);
      return { key, rank, col: cols.length ? Math.min(...cols) : 0 };
    });
    wanted.sort((a, b) => a.col - b.col || a.rank - b.rank);
    wanted.forEach((item, i) => cells.set(item.key, { col: i - (wanted.length - 1) / 2, level: l }));
  }

  const chains = new Map<string, Cell[]>();
  for (const { from, to } of links) {
    const key = `${from}\u0000${to}`;
    const chain = relays.get(key) ?? [from, to];
    chains.set(key, chain.map((k) => cells.get(k)!));
  }
  return { cells, chains };
}

export function layoutTree(graph: StoryGraph): TreeLayout {
  const base = layoutFlowchart(graph);
  const bonus = new Set(base.sections.filter((s) => s.id === "bonus").flatMap((s) => [...s.nodeIds]));
  const hubs = base.nodes.filter((n) => n.hub).map((n) => n.id);
  const hubIds = new Set(hubs);
  const groupOf = new Map<string, number>();
  const edges = base.groups.map((group, i) => {
    for (const id of group.nodeIds) groupOf.set(id, i);
    return [] as number[];
  });
  const firstHub = new Map<number, string>();
  graph.edges.forEach(({ from, to }, index) => {
    const group = groupOf.get(from);
    if (group === undefined) return;
    if (groupOf.get(to) === group) edges[group]!.push(index);
    if (hubIds.has(to) && !firstHub.has(group)) firstHub.set(group, to);
  });

  const shown = new Set<string>();
  const bands: FlowBand[] = base.groups.map(({ nodeIds }, i) => {
    const edgeIndices = edges[i]!;
    const { cells, chains } = place(nodeIds, edgeIndices.map((index) => graph.edges[index]!));
    let depth = 1;
    for (const cell of cells.values()) depth = Math.max(depth, cell.level + 1);
    const side = bonus.has(nodeIds[0]!);
    const next = base.groups[i + 1];
    const hubAfter = next && bonus.has(next.nodeIds[0]!) === side ? firstHub.get(i) ?? null : null;
    if (hubAfter !== null) shown.add(hubAfter);
    return { nodeIds, edgeIndices, side, cells, chains, depth, hubAfter };
  });
  // Un interlude sans passage entre deux chapitres reste accessible à la fin du récit principal.
  const last = [...bands].reverse().find((b) => !b.side && b.hubAfter === null);
  const orphan = hubs.find((id) => !shown.has(id));
  if (last && orphan !== undefined) last.hubAfter = orphan;

  const boxes = new Map<string, { x: number; y: number }>();
  let y = 0;
  let spread = 0;
  for (const band of bands) {
    y += TREE.head;
    for (const id of band.nodeIds) {
      const cell = band.cells.get(id)!;
      spread = Math.max(spread, Math.abs(cell.col));
      boxes.set(id, { x: cell.col * (TREE.nodeWidth + TREE.gapX), y: y + TREE.pad + cell.level * (TREE.nodeHeight + TREE.gapY) });
    }
    y += TREE.pad + band.depth * (TREE.nodeHeight + TREE.gapY);
    if (band.hubAfter !== null) {
      if (!boxes.has(band.hubAfter)) boxes.set(band.hubAfter, { x: 0, y });
      y += TREE.link;
    }
  }
  const nodes: FlowNodeLayout[] = base.nodes.map((n) => ({
    ...n,
    ...(boxes.get(n.id) ?? { x: 0, y }),
    width: TREE.nodeWidth,
    height: TREE.nodeHeight,
  }));
  return { ...base, width: 2 * spread * (TREE.nodeWidth + TREE.gapX) + TREE.nodeWidth, height: y, nodes, bands };
}
