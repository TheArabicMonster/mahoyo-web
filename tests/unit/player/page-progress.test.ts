import { describe, expect, it } from "vitest";
import { lex } from "@/kag/lexer.js";
import { parse } from "@/kag/parser.js";
import { Runtime } from "@/kag/runtime.js";
import { pageProgress, parsePageIndex, positionKey, readingPages, storyPageProgress } from "@/player/page-progress.js";

describe("Progression des pages de la scène", () => {
  it("ne compte ni les clics de ligne, ni la sortie technique, ni les relectures", () => {
    const script = parse(lex("Vert[l][r]Bleu[l]Gris\n@pg\nJaune\n@pg\n@clall\n@return"));
    const read = new Set<string>(["autre.ks:1:0:"]);
    const progress = () => pageProgress("test.ks", script, read);
    const run = new Runtime(script, "test.ks");
    for (const expected of [0, 0, 1, 2]) {
      const stop = run.step();
      expect(stop.stop.kind).toBe("click");
      read.add(positionKey(stop.position));
      expect(progress()).toEqual({ read: expected, total: 2 });
    }
    read.add(positionKey(new Runtime(script, "test.ks").step().position));
    expect(progress().read).toBe(2);
  });

  it("compte la dernière ligne avant un retour, même sans arrêt de page", () => {
    const script = parse(lex("Hiver[l]\n@return"));
    const run = new Runtime(script, "test.ks");
    const read = new Set([positionKey(run.step().position)]);
    expect(pageProgress("test.ks", script, read)).toEqual({ read: 1, total: 1 });
  });

  it("ignore les commandes seules et les blancs, inclut les pages avec une image en ligne", () => {
    const script = parse(lex("@clall\n@pg\n　\n@pg\n[graph storage=star]\n@pg\n@return"));
    expect(pageProgress("test.ks", script, new Set())).toEqual({ read: 0, total: 1 });
  });
});

describe("Progression globale de lecture", () => {
  const files = ["1-0.ks", "2-1.ks"];
  const short = readingPages(parse(lex("A\n@pg\n@return")));
  const long = readingPages(parse(lex("A\n@pg\nB\n@pg\nC\n@pg\n@return")));
  const ja = { "1-0.ks": short, "2-1.ks": long };

  it("pondère les chapitres par leurs pages et exclut les bonus et les relectures", () => {
    const seen = new Set(["extra.ks:1:0:"]);
    const progress = () => storyPageProgress(files, { ja }, "fr", seen);
    expect(progress()).toEqual({ read: 0, total: 4 });
    seen.add("1-0.ks:1:0:");
    seen.add("1-0.ks:1:0:");
    expect(progress()).toEqual({ read: 1, total: 4 });
    for (const page of [1, 2, 3]) seen.add(`2-1.ks:${page}:0:`);
    expect(progress()).toEqual({ read: 4, total: 4 });
  });

  it("choisit la traduction et complète chaque scène manquante en japonais", () => {
    const index = parsePageIndex({ ja, fr: { "2-1.ks": short } });
    expect(storyPageProgress(files, index, "fr", new Set())).toEqual({ read: 0, total: 2 });
  });

  it("masque le pourcentage si le total est inconnu", () => {
    expect(parsePageIndex({ ja: { "1-0.ks": [null] } })).toBeUndefined();
    expect(storyPageProgress(files, { ja: { "1-0.ks": short } }, "ja", new Set())).toBeUndefined();
    expect(storyPageProgress(files, undefined, "ja", new Set())).toBeUndefined();
  });
});
