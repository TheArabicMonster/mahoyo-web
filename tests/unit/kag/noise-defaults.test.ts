import { describe, expect, it } from "vitest";
import { lex } from "@/kag/lexer.js";
import { parse } from "@/kag/parser.js";

const first = (source: string) => parse(lex(source)).pages.flatMap((page) => page.instructions)[0];

describe("@noise — défauts de noiseplugin.tjs", () => {
  it("est opaque, monochrome et sans mode de fusion par défaut", () => {
    const noise = first("@noise");
    expect(noise).toMatchObject({ kind: "noise", opacity: 255, monocro: true });
    expect(noise).not.toHaveProperty("type");
  });

  it("lit un type donné par son nom ou son numéro, et monocro=0", () => {
    expect(first("@noise type=ltDodge opacity=64 monocro=0")).toMatchObject({ type: 8, opacity: 64, monocro: false });
    expect(first("@noise type=ltPsColorBurn")).toMatchObject({ type: 23 });
    expect(first("@noise type=3")).toMatchObject({ type: 3 });
  });
});
