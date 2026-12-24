import { describe, expect, it } from "vitest";
import { estimateCorrections, poseKey, type Gray } from "../../../tools/sprite-align-lib.js";
import type { SpriteMetaEntry } from "../../../tools/sprite-meta-lib.js";

/** Image fabriquée : un « visage » au motif pseudo-aléatoire posé en (x, y). */
function image(width: number, height: number, x: number, y: number): Gray {
  const data = new Float32Array(width * height);
  for (let j = 0; j < 60; j++) {
    for (let i = 0; i < 60; i++) data[(y + j) * width + x + i] = 20 + ((i * 7 + j * 13 + i * j) % 200);
  }
  return { width, height, data };
}

describe("positions estimées des sprites sans tags", () => {
  it("regroupe une pose par personnage et distance", () => {
    expect(poseKey("青子制服06a(近)")).toBe(poseKey("青子私服a06a(近)"));
    expect(poseKey("青子制服06a(近)")).not.toBe(poseKey("青子制服06a(大)"));
    expect(poseKey("黒")).toBeNull();
  });

  it("reporte le décalage du visage sur la correction connue", () => {
    const images: Record<string, Gray> = {
      "青子制服06a(近)": image(240, 200, 90, 30),
      "青子私服06a(近)": image(200, 200, 60, 20),
    };
    const sprites: Record<string, SpriteMetaEntry> = {
      "青子制服06a(近)": {},
      "青子私服06a(近)": { centerCorrect: 70, verticalCorrect: -89 },
    };
    expect(estimateCorrections(sprites, (name) => images[name] ?? null)).toEqual(["青子制服06a(近)"]);
    expect(sprites["青子制服06a(近)"]).toEqual({ centerCorrect: 80, verticalCorrect: -79, estimated: true });
  });
});
