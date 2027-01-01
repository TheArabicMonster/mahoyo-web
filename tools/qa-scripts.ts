import type { StoryChain } from "../src/core/story-chain.js";

type Selection = {
  all: boolean;
  chapter: string | null;
  scripts: string[] | null;
  limit: number | null;
};

/** Parcours en largeur, puis scripts isolés par ordre alphabétique en mode complet. */
export function resolveScriptList(chain: StoryChain, { all, chapter, scripts, limit }: Selection): string[] {
  if (scripts) return scripts;
  const ch = chapter ?? "1";
  const start = all ? chain.first :
    chain.chapters?.find((c) => c.id === `${ch}-0` || c.id === `${ch}-1`)?.file ?? `${ch}-0.ks`;
  const ordered: string[] = [];
  const pending = new Set([start]);
  for (const file of pending) {
    // Le prologue passe par des scripts non numérotés avant le chapitre 1.5.
    if (!all && ch === "1" && /^(?:2|1[.]5)-/.test(file)) continue;
    if (!all && ch !== "1" && file !== start && !file.startsWith(`${ch}-`)) continue;
    ordered.push(file);
    if (limit && ordered.length === limit) return ordered;
    for (const route of chain.next[file] ?? []) {
      pending.add(route.to);
      for (const next of route.then ?? []) pending.add(next);
    }
  }
  if (all) {
    const remaining = new Set<string>();
    for (const [file, routes] of Object.entries(chain.next)) {
      if (pending.has(file)) continue;
      remaining.add(file);
      for (const route of routes) {
        if (!pending.has(route.to)) remaining.add(route.to);
        for (const next of route.then ?? []) if (!pending.has(next)) remaining.add(next);
      }
    }
    ordered.push(...[...remaining].sort());
  }
  return limit ? ordered.slice(0, limit) : ordered;
}
