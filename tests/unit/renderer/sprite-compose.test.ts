import { describe, it, expect } from "vitest";
import { compositionKey, metaAnchor, monoFrameFor, spriteMetaFor, type SpriteMetaEntry } from "@/renderer/sprite-compose.js";
import { lex } from "@/kag/lexer.js";
import { parse } from "@/kag/parser.js";
import { Runtime } from "@/kag/runtime.js";
import { storageParts } from "@/core/storage-key.js";

const YAMA: SpriteMetaEntry = {
  centerCorrect: -56,
  verticalCorrect: -84,
  monoList: ["a", "a2", "b", "b2", "c", "c2", "d"],
  mono: { left: 201, top: 211, width: 232, height: 211, names: ["", "a", "a2", "b", "b2", "c", "c2", "d"] },
};

describe("sprites composés (#426)", () => {
  it("ancre moteur exacte : (w/2 + centerCorrect, h/2 + verticalCorrect)", () => {
    // left = center − w/2 − cc ; top = vcenter − h/2 − vc  ⇔  ancre (366 − 56, 336 − 84).
    expect(metaAnchor(YAMA, { width: 732, height: 672 })).toEqual({ x: 310, y: 252 });
    expect(metaAnchor({ monoList: ["a"] }, { width: 732, height: 672 })).toBeNull();
    expect(metaAnchor(null, { width: 732, height: 672 })).toBeNull();
  });

  it("choisit la case de la bande -mono correspondant à l'expression", () => {
    expect(monoFrameFor(YAMA, ["c"])).toBe(5);
    expect(monoFrameFor(YAMA, ["d"])).toBe(7);
    expect(monoFrameFor(YAMA, [])).toBeNull();
    expect(monoFrameFor(YAMA, ["inconnue"])).toBeNull();
    expect(monoFrameFor({ centerCorrect: 0 }, ["c"])).toBeNull();
  });

  it("indexe les métadonnées par clé storage normalisée", () => {
    expect(spriteMetaFor({ "山城01(近)": YAMA }, "山城01(近)")).toBe(YAMA);
    expect(spriteMetaFor(undefined, "山城01(近)")).toBeNull();
    expect(compositionKey("山城01(近)", 5)).toBe("山城01(近)#5");
  });

  it("extrait les parties d'expression d'un storage", () => {
    expect(storageParts("山城01(近)|c")).toEqual(["c"]);
    expect(storageParts("\"青子制服02b(全)|b\"")).toEqual(["b"]);
    expect(storageParts("山城01(近)")).toEqual([]);
    expect(storageParts(undefined)).toEqual([]);
  });

  it("@fg et @chgfg transmettent l'expression au calque ; @chgfg sans suffixe revient au défaut", () => {
    const partsAfter = (lines: string): (string[] | undefined)[] => {
      const runtime = new Runtime(parse(lex(`*page0|\n${lines}\n@pg\n`)), "t.ks");
      runtime.step();
      const pages = runtime.debugPages();
      return [...pages.fore.layers, ...pages.back.layers]
        .filter((l) => l.storage.startsWith("山城01"))
        .map((l) => l.parts);
    };
    const fg = "@fg storage=山城01(近)|c center=601 vcenter=205 index=1900";
    expect(partsAfter(fg)).toContainEqual(["c"]);
    expect(partsAfter(`${fg}\n@chgfg storage=山城01(近)|d time=0`)).toContainEqual(["d"]);
    const reset = partsAfter(`${fg}\n@chgfg storage=山城01(大) time=0`);
    expect(reset.some((p) => p === undefined)).toBe(true);
  });
});
