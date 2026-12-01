/** Une scène immédiate de calques ne coupe pas le fondu de fond en cours (#316, C1). */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { createAssetResolver } from "@/core/asset-resolver.js";
import type { RenderEvent, SceneState } from "@/kag/events.js";

vi.mock("@/renderer/image-decode.js", () => ({
  ensureDecoded: () => Promise.resolve(),
  DECODED_CACHE_LIMIT: 24,
}));

import { createDomStageRenderer } from "@/renderer/stage-renderer.js";

const scene = (bg: string | null, sprites: SceneState["sprites"] = []): SceneState => ({ bg, sprites, effect: null });
const sceneEvent = (s: SceneState, transition: { method: "none" } | { method: "crossfade"; time: number }, id: number): RenderEvent =>
  ({ kind: "scene", scene: s, transition, transitionId: id }) as RenderEvent;

describe("DomStageRenderer — mise à jour de calques pendant un fondu (#316)", () => {
  let root: HTMLElement;
  let renderer: ReturnType<typeof createDomStageRenderer>;
  const overlays = (): number => root.querySelectorAll(".mh-stage-bg-overlay").length;

  beforeEach(() => {
    root = document.createElement("div");
    document.body.appendChild(root);
    renderer = createDomStageRenderer({ resolver: createAssetResolver() });
    renderer.mount(root);
  });

  it("garde le fondu vivant quand une scène immédiate ne change pas le fond", async () => {
    const signal = new AbortController().signal;
    await renderer.apply([sceneEvent(scene("bg01"), { method: "none" }, 1)], { instant: true, signal });
    await renderer.apply([sceneEvent(scene("bg02"), { method: "crossfade", time: 5000 }, 2)], { instant: false, signal });
    const before = overlays();
    expect(before).toBeGreaterThan(0);

    await renderer.apply([sceneEvent(scene("bg02"), { method: "none" }, 3)], { instant: false, signal });
    expect(overlays()).toBe(before);
  });

  it("coupe toujours le fondu quand le fond change", async () => {
    const signal = new AbortController().signal;
    await renderer.apply([sceneEvent(scene("bg01"), { method: "none" }, 1)], { instant: true, signal });
    await renderer.apply([sceneEvent(scene("bg02"), { method: "crossfade", time: 5000 }, 2)], { instant: false, signal });
    await renderer.apply([sceneEvent(scene("bg03"), { method: "none" }, 3)], { instant: false, signal });
    expect(overlays()).toBe(0);
  });
});
