/** Tests du parser asynchrone avec repli synchrone (Phase 3 perf). */
import { describe, expect, it, afterEach } from "vitest";
import { lex } from "@/kag/lexer.js";
import { parse } from "@/kag/parser.js";
import { disposeParserWorker, parseScriptAsync, WORKER_THRESHOLD_BYTES } from "@/kag/async-parser.js";

afterEach(() => {
  disposeParserWorker();
});

describe("parseScriptAsync", () => {
  it("produit le même AST que parse(lex(text)) pour un script court", async () => {
    const src = "@bg storage=bg01\nBonjour le monde[p]\n";
    expect(await parseScriptAsync(src)).toEqual(parse(lex(src)));
  });

  it("gère aussi un script au-dessus du seuil Worker (repli synchrone sans Worker)", async () => {
    const src = "@bg storage=bg01\n" + "Ligne de dialogue assez longue pour dépasser le seuil.[p]\n".repeat(120);
    expect(src.length).toBeGreaterThan(WORKER_THRESHOLD_BYTES);
    expect(await parseScriptAsync(src)).toEqual(parse(lex(src)));
  });
});
