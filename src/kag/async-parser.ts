import { lex } from "./lexer.js";
import { parse } from "./parser.js";
import type { ParsedScript } from "./types.js";

// Le seuil historique est mesuré en unités UTF-16, comme String.length.
export const WORKER_THRESHOLD_BYTES = 4096;

let worker: Worker | null = null;
let workerUnavailable = false;
let nextId = 1;
const pending = new Map<number, (script?: ParsedScript) => void>();

function stopWorker(failed: boolean): void {
  worker?.terminate();
  worker = null;
  workerUnavailable = failed;
  // Chaque appelant reprend son propre texte sur le thread principal.
  for (const resolve of pending.values()) resolve();
  pending.clear();
  if (failed) console.warn("Worker KAG indisponible, analyse locale des scripts.");
}

function ensureWorker(): Worker | null {
  if (workerUnavailable || typeof Worker !== "function") return null;
  if (worker) return worker;
  try {
    const instance = new Worker(new URL("./parser-worker.ts", import.meta.url), { type: "module" });
    instance.onmessage = (event: MessageEvent<{ id: number; script?: ParsedScript }>) => {
      const { id, script } = event.data;
      const resolve = pending.get(id);
      if (!resolve) return;
      pending.delete(id);
      if (!script) console.warn("Analyse KAG refusée par le Worker, nouvel essai local.");
      resolve(script);
    };
    instance.onerror = instance.onmessageerror = () => {
      if (worker === instance) stopWorker(true);
    };
    worker = instance;
    return worker;
  } catch {
    stopWorker(true);
    return null;
  }
}

export async function parseScriptAsync(text: string): Promise<ParsedScript> {
  const instance = text.length >= WORKER_THRESHOLD_BYTES ? ensureWorker() : null;
  if (!instance) return parse(lex(text));
  const script = await new Promise<ParsedScript | undefined>((resolve) => {
    const id = nextId++;
    pending.set(id, resolve);
    try {
      instance.postMessage({ id, text });
    } catch {
      stopWorker(true);
    }
  });
  return script ?? parse(lex(text));
}

export function disposeParserWorker(): void {
  stopWorker(false);
}
