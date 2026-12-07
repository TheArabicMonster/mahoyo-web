/** Tests du préchauffeur de chapitre en arrière-plan (Phase 4 perf). */
import { describe, expect, it, vi } from "vitest";
import { createAssetResolver } from "@/core/asset-resolver.js";
import type { StoryChain } from "@/core/story-chain.js";
import { lex } from "@/kag/lexer.js";
import { parse } from "@/kag/parser.js";
import {
  collectScriptAssetUrls,
  collectUpcomingChapterFiles,
  shouldAllowWarmup,
  WARMUP_BATCH_SIZE,
  warmUrlsInServiceWorker,
} from "@/core/chapter-warmer.js";

describe("shouldAllowWarmup", () => {
  it("refuse sous saveData ou réseau lent (2g / slow-2g)", async () => {
    expect(await shouldAllowWarmup({ connection: { saveData: true }, estimateStorage: async () => ({ usage: 0, quota: 100 }) })).toBe(false);
    expect(await shouldAllowWarmup({ connection: { effectiveType: "2g" }, estimateStorage: async () => ({ usage: 0, quota: 100 }) })).toBe(false);
    expect(await shouldAllowWarmup({ connection: { effectiveType: "slow-2g" }, estimateStorage: async () => ({ usage: 0, quota: 100 }) })).toBe(false);
  });

  it("refuse quand le quota disque atteint ou dépasse 80 %", async () => {
    expect(await shouldAllowWarmup({ connection: { saveData: false, effectiveType: "4g" }, estimateStorage: async () => ({ usage: 80, quota: 100 }) })).toBe(false);
    expect(await shouldAllowWarmup({ connection: { saveData: false, effectiveType: "4g" }, estimateStorage: async () => ({ usage: 50, quota: 100 }) })).toBe(true);
  });
});

describe("collectUpcomingChapterFiles", () => {
  const chain: StoryChain = {
    version: 1,
    first: "1-0.ks",
    next: {
      "1-0.ks": [{ to: "1-1.ks" }],
      "1-1.ks": [{ to: "1-2a.ks", choice: "A", then: ["interlude.ks"] }, { to: "1-2b.ks", choice: "B" }],
      "1-2a.ks": [{ to: "1-3.ks" }],
    },
  };

  it("collecte en BFS les scripts suivants et interludes jusqu'à la limite", () => {
    expect(collectUpcomingChapterFiles(chain, "1-0.ks", 5)).toEqual([
      "1-0.ks",
      "1-1.ks",
      "1-2a.ks",
      "interlude.ks",
      "1-2b.ks",
    ]);
  });
});

describe("collectScriptAssetUrls", () => {
  it("collecte fonds, sprites, partbg, timelines et audio présents au manifeste", () => {
    const resolver = createAssetResolver({
      baseUrl: "/assets",
      manifest: {
        version: 1,
        generatedAt: "2026-01-01T00:00:00.000Z",
        images: {
          bg01: { url: "bg/bg01.webp", source: "bg/bg01.tlg", kind: "bg" },
          sp01: { url: "image/sp01.webp", source: "image/sp01.tlg", kind: "image" },
          tl_bg: { url: "bg/tl_bg.webp", source: "bg/tl_bg.tlg", kind: "bg" },
        },
        audio: {
          m01: { url: "bgm/m01.ogg", source: "bgm/m01.ogg", kind: "bgm" },
        },
        scenarios: {},
      },
    });
    const script = parse(
      lex("@bg storage=bg01\n@fg storage=sp01 center=512 vcenter=288 index=1000\n@play storage=m01\n@se storage=absent\n@playtimeline scene=1\n@pg\n"),
    );
    const urls = collectScriptAssetUrls(script, "1-1.ks", resolver, {
      version: 1,
      scripts: {
        "1-1.ks": {
          "1": { name: "1", duration: 1000, bg: [{ at: 0, storage: "tl_bg" }], audio: [] },
        },
      },
    });
    expect(urls).toEqual([
      "/assets/bg/bg01.webp",
      "/assets/image/sp01.webp",
      "/assets/bgm/m01.ogg",
      "/assets/bg/tl_bg.webp",
    ]);
  });
});

describe("warmUrlsInServiceWorker", () => {
  it("envoie les URLs par lots WARM_ASSETS au contrôleur SW et s'interrompt sur abort", async () => {
    const messages: unknown[] = [];
    const controller = { postMessage: vi.fn((msg: unknown) => messages.push(msg)) };
    const urls = Array.from({ length: WARMUP_BATCH_SIZE + 5 }, (_, i) => `/assets/bg/b${i}.webp`);
    const sent = await warmUrlsInServiceWorker(urls, { controller, gapMs: 0 });
    expect(sent).toBe(WARMUP_BATCH_SIZE + 5);
    expect(messages).toHaveLength(2);
    expect(messages[0]).toEqual({ type: "WARM_ASSETS", urls: urls.slice(0, WARMUP_BATCH_SIZE) });
    expect(messages[1]).toEqual({ type: "WARM_ASSETS", urls: urls.slice(WARMUP_BATCH_SIZE) });
  });
});
