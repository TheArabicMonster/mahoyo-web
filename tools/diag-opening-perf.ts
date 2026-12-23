/**
 * Passe de fluidité de l'ouverture (#421), lancée par `diag:opening --perf`.
 *
 * Aucune capture d'écran pendant la lecture : elles provoquent les saccades qu'on veut mesurer
 * (la passe de fidélité, sans `--perf`, reste chargée des images). Les chiffres viennent d'un
 * Chromium sans tête sur le serveur de développement : à comparer entre eux, pas à un appareil.
 * Le modèle de référence est `timelines.json` tel quel, non validé contre le moteur PC.
 */
import { writeFileSync } from "fs";
import { join } from "path";
import type { Browser, Page } from "playwright";
import { frameStats, percentiles, traceStats, type TraceEvent } from "./diag-opening-perf-lib.js";

/** Collecteur injecté dans la page, en texte pour échapper à la transpilation de tsx. */
const COLLECTOR = `(() => {
  const data = { frames: [], loaf: [], clones: 0, srcChanges: 0, bgChanges: [], drift: [], running: false };
  window.__mhDiag = data;
  let last = null;
  const frame = (t) => {
    if (data.running && last !== null) data.frames.push(t - last);
    last = t;
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  try {
    new PerformanceObserver((list) => {
      if (data.running) for (const e of list.getEntries()) data.loaf.push(e.duration);
    }).observe({ type: "long-animation-frame" });
  } catch (e) {
    data.loaf = null;
  }
  new MutationObserver((records) => {
    if (!data.running) return;
    for (const r of records) {
      if (r.type === "attributes") {
        data.srcChanges += 1;
        if (r.target.closest && r.target.closest("#stage-bg")) data.bgChanges.push(performance.now());
      } else {
        for (const n of r.addedNodes) if (n.nodeType === 1 && (n.tagName === "IMG" || n.querySelector("img"))) data.clones += 1;
      }
    }
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["src"] });
  const playing = new Map();
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    if (!this.loop) playing.set(this, { at: performance.now(), from: this.currentTime });
    performance.mark("mh:bgm:play");
    return play.call(this);
  };
  setInterval(() => {
    if (!data.running) return;
    for (const [el, start] of playing) {
      if (el.paused || el.ended) continue;
      data.drift.push((el.currentTime - start.from) * 1000 - (performance.now() - start.at));
    }
  }, 1000);
})();`;

type Collected = {
  frames: number[];
  loaf: number[] | null;
  clones: number;
  srcChanges: number;
  bgChanges: number[];
  drift: number[];
  marks: { name: string; time: number; lateness: number | null }[];
};

async function metrics(page: Page): Promise<{ read: () => Promise<Record<string, number>> }> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  return {
    read: async () => {
      const { metrics: list } = await cdp.send("Performance.getMetrics");
      return Object.fromEntries(list.map((m) => [m.name, m.value]));
    },
  };
}

/** Joue l'ouverture depuis le titre sans capture et écrit `perf.json` dans `out`. */
export async function measureOpening(browser: Browser, page: Page, baseUrl: string, out: string, maxSeconds: number): Promise<void> {
  await page.addInitScript(COLLECTOR);
  await page.goto(`${baseUrl}?perf=1#/title`, { waitUntil: "domcontentloaded" });
  await page.locator(".mh-ui-new-game").waitFor({ state: "visible", timeout: 30000 });
  const counters = await metrics(page);
  await browser.startTracing(page, { categories: ["devtools.timeline", "disabled-by-default-devtools.timeline"] });
  const before = await counters.read();
  await page.evaluate("window.__mhDiag.running = true");
  await page.locator(".mh-ui-new-game").click();
  let reachedEnd = true;
  await page
    .waitForFunction("performance.getEntriesByName('mh:timeline:start').length > 0 && !!document.querySelector('.mh-ui-title-screen')", null, {
      timeout: maxSeconds * 1000,
      polling: 1000,
    })
    .catch(() => {
      reachedEnd = false;
    });
  const after = await counters.read();
  const collected = (await page.evaluate(`(() => {
    window.__mhDiag.running = false;
    const marks = performance.getEntriesByType("mark")
      .filter((m) => /^mh:(timeline|tl|bgm)/.test(m.name))
      .map((m) => ({ name: m.name, time: m.startTime, lateness: m.detail && typeof m.detail.lateness === "number" ? m.detail.lateness : null }));
    return { ...window.__mhDiag, marks };
  })()`)) as Collected;
  const trace = JSON.parse((await browser.stopTracing()).toString("utf-8")) as { traceEvents: TraceEvent[] };

  const delta = (name: string): number => (after[name] ?? 0) - (before[name] ?? 0);
  const report = {
    reachedEnd,
    notes: "Chromium sans tête, serveur de développement, sans capture ; modèle timelines.json non validé contre le moteur PC.",
    timelines: collected.marks.filter((m) => m.name === "mh:timeline:start").length,
    raf: frameStats(collected.frames),
    longAnimationFramesOver50: collected.loaf === null ? null : collected.loaf.filter((d) => d > 50).length,
    layoutCount: delta("LayoutCount"),
    recalcStyleCount: delta("RecalcStyleCount"),
    trace: traceStats(trace.traceEvents),
    imageNodesAdded: collected.clones,
    srcChanges: collected.srcChanges,
    backgroundSrcChanges: collected.bgChanges.length,
    jsHeapMb: Math.round(((after.JSHeapUsedSize ?? 0) / 1048576) * 10) / 10,
    audioDriftMs: percentiles(collected.drift.map(Math.abs)),
    audioOffsetSignedMs: percentiles(collected.drift),
    entryLatenessMs: percentiles(collected.marks.flatMap((m) => (m.lateness === null ? [] : [m.lateness]))),
  };
  writeFileSync(join(out, "perf.json"), JSON.stringify(report, null, 2), "utf-8");
  console.log(JSON.stringify(report, null, 2));
}
