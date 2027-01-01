import { describe, expect, it, afterEach, vi } from "vitest";
import { lex } from "@/kag/lexer.js";
import { parse } from "@/kag/parser.js";
import { disposeParserWorker, parseScriptAsync, WORKER_THRESHOLD_BYTES } from "@/kag/async-parser.js";

afterEach(() => {
  disposeParserWorker();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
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

describe("Cycle de vie du Worker KAG", () => {
  const text = "a".repeat(WORKER_THRESHOLD_BYTES);
  class TestWorker {
    static current: TestWorker;
    constructor() { TestWorker.current = this; }
    postMessage = vi.fn();
    terminate = vi.fn();
    onmessageerror?: () => void;
  }

  it("termine les analyses en vol même si le Worker est arrêté", async () => {
    vi.stubGlobal("Worker", TestWorker);
    const pending = [parseScriptAsync(text), parseScriptAsync(text)];
    disposeParserWorker();
    expect(TestWorker.current.terminate).toHaveBeenCalledOnce();
    expect(await Promise.all(pending)).toEqual([parse(lex(text)), parse(lex(text))]);
  }, 1000);

  it("désactive un Worker qui ne peut plus transmettre de messages", async () => {
    vi.stubGlobal("Worker", TestWorker);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const pending = parseScriptAsync(text);
    const worker = TestWorker.current;
    worker.onmessageerror?.();
    expect(await pending).toEqual(parse(lex(text)));
    await parseScriptAsync(text);
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(worker.postMessage).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledOnce();
  }, 1000);

  it("revient au traitement local si postMessage échoue", async () => {
    class BrokenWorker extends TestWorker {
      override postMessage = vi.fn(() => { throw new Error("indisponible"); });
    }
    vi.stubGlobal("Worker", BrokenWorker);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await parseScriptAsync(text)).toEqual(parse(lex(text)));
    expect(TestWorker.current.terminate).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledOnce();
  });
});
