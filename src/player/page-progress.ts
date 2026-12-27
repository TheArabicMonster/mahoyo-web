import type { Position } from "@/kag/events.js";
import type { ParsedScript } from "@/kag/types.js";

export function positionKey(p: Position): string {
  return `${p.scriptName}:${p.page}:${p.instruction}:${p.segment ?? ""}`;
}

/** Index de page KAG et éventuelle instruction qui termine le texte par [l]. */
export type PageMark = [number] | [number, number];
export type PageIndex = Record<string, Record<string, PageMark[]>>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function parsePageIndex(value: unknown): PageIndex | undefined {
  if (!isRecord(value)) return undefined;
  for (const scripts of Object.values(value)) {
    if (!isRecord(scripts)) return undefined;
    for (const pages of Object.values(scripts)) {
      if (!Array.isArray(pages) || !pages.every((mark) =>
        Array.isArray(mark) && (mark.length === 1 || mark.length === 2) &&
        mark.every((n) => Number.isSafeInteger(n) && n >= 0),
      )) return undefined;
    }
  }
  return value as PageIndex;
}

export function readingPages(script: ParsedScript): PageMark[] {
  const pages: PageMark[] = [];
  for (const [page, { instructions }] of script.pages.entries()) {
    // Ignorer les pages de préparation et de sortie sans contenu à lire.
    let last = instructions.length - 1;
    for (; last >= 0; last--) {
      const item = instructions[last]!;
      if (item.kind === "text" && item.segments.some(
        (part) => "graph" in part || "emoji" in part || ("text" in part && part.text.trim() !== ""),
      )) break;
    }
    if (last === -1) continue;
    // Certains scripts terminent le dernier texte par [l] puis quittent la page
    // sans arrêt [p]. Ne pas confondre une pause intermédiaire avec la dernière.
    const text = instructions[last]!;
    if (text.kind !== "text") continue;
    const pause = text.segments.findIndex((segment) => "pause" in segment);
    pages.push(pause === text.segments.length - 1 ? [page, last] : [page]);
  }
  return pages;
}

/** Le runtime avance son index avant de signaler le clic de fin de page. */
function readPages(scriptName: string, pages: PageMark[], seen: ReadonlySet<string>) {
  let read = 0;
  for (const [page, last] of pages) {
    if (seen.has(positionKey({ scriptName, page: page + 1, instruction: 0 })) ||
        (last !== undefined && seen.has(positionKey({ scriptName, page, instruction: last })))) read++;
  }
  return { read, total: pages.length };
}

export function pageProgress(scriptName: string, script: ParsedScript, seen: ReadonlySet<string>) {
  return readPages(scriptName, readingPages(script), seen);
}

export function storyPageProgress(files: readonly string[], index: PageIndex | undefined, language: string, seen: ReadonlySet<string>) {
  let read = 0;
  let total = 0;
  for (const file of files) {
    const pages = index?.[language]?.[file] ?? index?.ja?.[file];
    if (!Array.isArray(pages)) return undefined;
    const result = readPages(file, pages, seen);
    read += result.read;
    total += result.total;
  }
  return total ? { read, total } : undefined;
}
