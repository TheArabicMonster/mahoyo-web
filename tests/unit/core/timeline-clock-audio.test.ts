import { describe, expect, it } from "vitest";
import { audioAlignedNow } from "@/core/timeline-clock.js";

describe("horloge de timeline calée sur la musique (#425)", () => {
  it("retire le retard du son, mesuré une seule fois", () => {
    let time = 1000;
    const lags = [null, 120, 400];
    const now = audioAlignedNow(() => lags.shift() ?? null, () => time);
    expect(now()).toBe(1000);
    time = 2000;
    expect(now()).toBe(1880);
    time = 3000;
    expect(now()).toBe(2880);
  });
});
