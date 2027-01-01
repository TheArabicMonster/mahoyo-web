import { describe, expect, it } from "vitest";
import { resolveScriptList } from "../../../tools/qa-scripts.js";

const chain = {
  version: 1 as const,
  first: "1-0.ks",
  next: {
    "1-0.ks": [{ to: "intro.ks", then: ["1-1.ks"] }, { to: "1-1.ks" }],
    "intro.ks": [{ to: "1-0.ks" }],
    "1-1.ks": [{ to: "1.5-0.ks" }, { to: "2-0.ks" }],
    "2-0.ks": [{ to: "2-1.ks", then: ["intro.ks"] }],
    "bonus.ks": [{ to: "annexe.ks", then: ["suite.ks", "1-0.ks"] }],
  },
};
const options = { all: false, scripts: null, chapter: null, limit: null };

describe("Parcours de vérification", () => {
  it("traverse les interludes sans boucle et respecte les limites de chapitre", () => {
    expect(resolveScriptList(chain, options)).toEqual(["1-0.ks", "intro.ks", "1-1.ks"]);
    expect(resolveScriptList(chain, { ...options, chapter: "2" })).toEqual(["2-0.ks", "2-1.ks"]);
  });

  it("conserve les embranchements puis les annexes isolées, sans doublon", () => {
    const all = { ...options, all: true };
    const order = ["1-0.ks", "intro.ks", "1-1.ks", "1.5-0.ks", "2-0.ks", "2-1.ks", "annexe.ks", "bonus.ks", "suite.ks"];
    expect(resolveScriptList(chain, all)).toEqual(order);
    for (const limit of [2, 7]) expect(resolveScriptList(chain, { ...all, limit })).toEqual(order.slice(0, limit));
    expect(resolveScriptList(chain, { ...all, scripts: ["x", "y"], limit: 1 })).toEqual(["x", "y"]);
  });
});
