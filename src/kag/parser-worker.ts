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
