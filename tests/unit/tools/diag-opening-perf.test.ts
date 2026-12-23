import { describe, expect, it } from "vitest";
import { expectedAtSwitch, frameStats, percentiles, traceStats } from "../../../tools/diag-opening-perf-lib.js";

describe("statistiques de fluidité de l'ouverture (#421)", () => {
  it("calcule les centiles au rang le plus proche", () => {
    const values = Array.from({ length: 100 }, (_, i) => 100 - i);
    expect(percentiles(values)).toEqual({ count: 100, p50: 50, p95: 95, p99: 99, max: 100 });
    expect(percentiles([]).p99).toBeNull();
  });

  it("compte les images longues et perdues", () => {
    const stats = frameStats([16.7, 16.7, 50, 16.7]);
    expect(stats.over33).toBe(1);
    expect(stats.droppedPct).toBeCloseTo(33.33, 2);
  });

  it("cumule les événements de rendu de la trace", () => {
    const events = [
      { name: "Paint", ph: "X", dur: 1500 },
      { name: "Paint", ph: "X", dur: 500 },
      { name: "Autre", ph: "X", dur: 9000 },
      { name: "Layout", ph: "B" },
    ];
    expect(traceStats(events)).toEqual({ Paint: { count: 2, ms: 2 } });
  });
});

describe("fond attendu à une bascule de fond", () => {
  const at = (t: number) => (t < 187000 ? { storage: "ancien", top: -149 } : { storage: "nouveau", top: -48 });

  it("compare l'ancien fond, encore affiché, à l'état d'avant la bascule", () => {
    expect(expectedAtSwitch(at, 187000, "ancien")).toEqual({ storage: "ancien", top: -149 });
  });

  it("garde l'état du modèle si le fond concorde, manque ou n'est pas le précédent", () => {
    for (const observed of ["nouveau", "", "autre"]) expect(expectedAtSwitch(at, 187000, observed).top).toBe(-48);
  });
});
