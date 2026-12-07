/**
 * Web Worker dédié au lexing + parsing des scripts `.ks` (Phase 3 perf).
 *
 * Déporte `parse(lex(text))` hors du thread principal pour éviter tout micro-gel
 * (> 50 ms) sur les gros chapitres lors des transitions ou du lookahead.
 */
import { lex } from "./lexer.js";
import { parse } from "./parser.js";
import type { ParsedScript } from "./types.js";

type ParseRequest = { id: number; text: string };
type ParseResponse = { id: number; script?: ParsedScript; error?: string };

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<ParseRequest>) => void) | null;
  postMessage(message: ParseResponse): void;
};

scope.onmessage = (event: MessageEvent<ParseRequest>) => {
  const { id, text } = event.data;
  try {
    const script = parse(lex(text));
    scope.postMessage({ id, script });
  } catch (err) {
    scope.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
  }
};
