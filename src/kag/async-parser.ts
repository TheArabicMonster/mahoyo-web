/**
 * Parsing asynchrone des scripts `.ks` avec Web Worker (Phase 3 perf).
 *
 * - Les petits scripts (< `WORKER_THRESHOLD_BYTES`) sont parsés directement sur le
 *   thread principal (< 0,5 ms, évite le coût de sérialisation `postMessage`).
 * - Les scripts plus gros sont déportés dans `parser-worker.ts` pour éliminer les
 *   Long Frames pendant les transitions et le lookahead.
 * - Repli synchrone transparent si `Worker` est indisponible (jsdom, Node, CSP).
 */
import { lex } from "./lexer.js";
import { parse } from "./parser.js";
import type { ParsedScript } from "./types.js";

/** Seuil (octets) à partir duquel le parsing est envoyé au Web Worker. */
export const WORKER_THRESHOLD_BYTES = 4096;

type PendingJob = {
  resolve: (script: ParsedScript) => void;
  reject: (reason: unknown) => void;
};

let worker: Worker | null = null;
let workerUnavailable = false;
let nextId = 1;
const pending = new Map<number, PendingJob>();

function ensureWorker(): Worker | null {
  if (workerUnavailable || typeof Worker !== "function") return null;
  if (worker) return worker;
  try {
    const instance = new Worker(new URL("./parser-worker.ts", import.meta.url), { type: "module" });
    instance.onmessage = (event: MessageEvent<{ id: number; script?: ParsedScript; error?: string }>) => {
      const { id, script, error } = event.data;
      const job = pending.get(id);
      if (!job) return;
      pending.delete(id);
      if (script) job.resolve(script);
      else job.reject(new Error(error ?? "Erreur de parsing dans le worker"));
    };
    instance.onerror = () => {
      workerUnavailable = true;
      worker = null;
      for (const [, job] of pending) job.reject(new Error("Worker de parsing indisponible"));
      pending.clear();
    };
    worker = instance;
    return worker;
  } catch {
    workerUnavailable = true;
    return null;
  }
}

/** Parse un script `.ks`, dans un Web Worker si sa taille le justifie et que l'environnement le permet. */
export async function parseScriptAsync(text: string): Promise<ParsedScript> {
  if (text.length < WORKER_THRESHOLD_BYTES) {
    return parse(lex(text));
  }
  const w = ensureWorker();
  if (!w) return parse(lex(text));
  const id = nextId++;
  try {
    return await new Promise<ParsedScript>((resolve, reject) => {
      pending.set(id, { resolve, reject });
      w.postMessage({ id, text });
    });
  } catch {
    return parse(lex(text));
  }
}

/** Termine le worker (utile pour les tests / nettoyage). */
export function disposeParserWorker(): void {
  worker?.terminate();
  worker = null;
  workerUnavailable = false;
  pending.clear();
}
