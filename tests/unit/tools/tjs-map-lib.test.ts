import { describe, expect, it } from "vitest";
import { countCommands, definesTag, mapCommands, scanCommands, scanMacros } from "../../../tools/tjs-map-lib.js";

describe("tjs-map-lib (#439)", () => {
  it("relève les commandes en début de ligne et en ligne", () => {
    expect(scanCommands("@bg storage=a\ntexte[l][r]\n  @fg storage=b\n[文字]")).toEqual(["bg", "l", "r", "fg"]);
  });

  it("compte occurrences et scripts", () => {
    const usage = countCommands(new Map([["a.ks", "@bg\n@bg\n[l]"], ["b.ks", "@bg"]]));
    expect(usage).toEqual([
      { name: "bg", count: 3, scripts: 2 },
      { name: "l", count: 1, scripts: 1 },
    ]);
  });

  it("reconnaît les formes de définition des TJS", () => {
    expect(definesTag("kag.tagHandlers.addalter = function(elm) {}", "addalter")).toBe(true);
    expect(definesTag("kt.bgact\t= function(mp)", "bgact")).toBe(true);
    expect(definesTag("\t\t.shock\t= function(elm)", "shock")).toBe(true);
    expect(definesTag("\t\t.beginploy\t= function()", "beginploy")).toBe(true);
    expect(definesTag("\t.cockrobin = \"[if exp=x]\";", "cockrobin")).toBe(true);
    expect(definesTag("\twait : function(elm)", "wait")).toBe(true);
    expect(definesTag("kag.conductor.macros[\"loadtimeline\"] = \"[call]\";", "loadtimeline")).toBe(true);
    expect(definesTag("\t\t[ \"heart\", \"heart\", \"x\" ],", "heart")).toBe(true);
    expect(definesTag("if(tagHandlers.bg == void) return;", "bg")).toBe(false);
    expect(definesTag(".bgact = function(elm)", "bg")).toBe(false);
  });

  it("associe macros système et fichiers TJS", () => {
    expect(scanMacros("@macro name=pg\n@macro name=\"clall\"")).toEqual(["pg", "clall"]);
    const entries = mapCommands(
      [{ name: "pg", count: 2, scripts: 1 }, { name: "bg", count: 1, scripts: 1 }],
      new Map([["override/tagex", "\t\t.bg\t= function(elm)"]]),
      new Map([["macro.ks", "@macro name=pg"]]),
    );
    expect(entries).toEqual([
      { name: "pg", count: 2, scripts: 1, definedIn: [], macroIn: "macro.ks" },
      { name: "bg", count: 1, scripts: 1, definedIn: ["override/tagex"] },
    ]);
  });
});
