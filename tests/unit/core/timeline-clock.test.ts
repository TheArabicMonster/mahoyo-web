import { describe, expect, it } from "vitest";
import { runTimelineClock } from "@/core/timeline-clock.js";

/** Horloge et minuteurs simulés : `advance(ms)` fait avancer le temps en déclenchant les minuteurs dus. */
function fakeEnv() {
  let t = 1000;
  let seq = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => t,
    setTimer: (fn: () => void, ms: number) => {
      const id = ++seq;
      timers.set(id, { at: t + ms, fn });
      return id;
    },
    clearTimer: (h: unknown) => void timers.delete(h as number),
    pending: () => timers.size,
    advance(ms: number, jitter = 0) {
      const target = t + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, v]) => v.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        t = Math.max(t, due[1].at) + jitter;
        due[1].fn();
      }
      t = Math.max(t, target);
    },
    jump(ms: number) {
      t += ms;
    },
    tickAll() {
      for (const [id, v] of [...timers]) {
        timers.delete(id);
        v.fn();
      }
    },
  };
}

describe("runTimelineClock", () => {
  it("applique les entrées à at=0 immédiatement et la fin à duration", () => {
    const env = fakeEnv();
    const log: string[] = [];
    runTimelineClock([{ at: 0 }, { at: 100 }], 300, {
      ...env,
      onEntry: (i) => log.push(`e${i}`),
      onEnd: () => log.push("end"),
    });
    expect(log).toEqual(["e0"]);
    env.advance(100);
    expect(log).toEqual(["e0", "e1"]);
    env.advance(199);
    expect(log).not.toContain("end");
    env.advance(1);
    expect(log).toEqual(["e0", "e1", "end"]);
    expect(env.pending()).toBe(0);
  });

  it("ne dérive pas : une latence de chaque minuteur ne se cumule pas", () => {
    const env = fakeEnv();
    const lateness: number[] = [];
    const entries = Array.from({ length: 50 }, (_, i) => ({ at: i * 100 }));
    runTimelineClock(entries, 5000, { ...env, onEntry: (_i, l) => lateness.push(l), onEnd: () => {} });
    env.advance(5000, 7); // chaque minuteur se déclenche avec 7 ms de retard
    expect(lateness).toHaveLength(50);
    // Le retard reste borné : il ne grandit pas de 7 ms à chaque entrée.
    expect(Math.max(...lateness)).toBeLessThanOrEqual(7);
  });

  it("rattrape dans l'ordre les entrées en retard après un gel (onglet en arrière-plan)", () => {
    const env = fakeEnv();
    const log: number[] = [];
    let ended = false;
    runTimelineClock([{ at: 100 }, { at: 200 }, { at: 300 }], 400, {
      ...env,
      onEntry: (i) => log.push(i),
      onEnd: () => (ended = true),
    });
    env.jump(250); // gel de 250 ms
    env.tickAll();
    expect(log).toEqual([0, 1]);
    expect(ended).toBe(false);
    env.advance(150);
    expect(log).toEqual([0, 1, 2]);
    expect(ended).toBe(true);
  });

  it("applique avant la fin les entrées placées après duration", () => {
    const env = fakeEnv();
    const log: string[] = [];
    runTimelineClock([{ at: 50 }, { at: 900 }], 200, {
      ...env,
      onEntry: (i) => log.push(`e${i}`),
      onEnd: () => log.push("end"),
    });
    env.advance(200);
    expect(log).toEqual(["e0", "e1", "end"]);
  });

  it("cancel arrête tout sans appeler onEnd", () => {
    const env = fakeEnv();
    const log: string[] = [];
    const h = runTimelineClock([{ at: 100 }], 200, { ...env, onEntry: () => log.push("e"), onEnd: () => log.push("end") });
    h.cancel();
    env.advance(500);
    expect(log).toEqual([]);
    expect(env.pending()).toBe(0);
  });

  it("durée 0 : applique tout et termine tout de suite", () => {
    const env = fakeEnv();
    const log: string[] = [];
    runTimelineClock([{ at: 0 }, { at: 10 }], 0, { ...env, onEntry: (i) => log.push(`e${i}`), onEnd: () => log.push("end") });
    expect(log).toEqual(["e0", "e1", "end"]);
  });
});
