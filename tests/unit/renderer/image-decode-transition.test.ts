/** La transition attend le décodage de la nouvelle image de fond (#362). */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { createAssetResolver } from "@/core/asset-resolver.js";
import type { RenderEvent, SceneState } from "@/kag/events.js";

const ensureDecoded = vi.fn();
vi.mock("@/renderer/image-decode.js", () => ({
  ensureDecoded: (...args: unknown[]) => ensureDecoded(...args),
  DECODED_CACHE_LIMIT: 24,
}));

import { createDomStageRenderer } from "@/renderer/stage-renderer.js";

const scene = (bg: string | null): SceneState => ({ bg, sprites: [], effect: null });

function sceneEvent(bg: string, time: number): RenderEvent {
  return { kind: "scene", scene: scene(bg), transition: { method: "crossfade", time } } as RenderEvent;
}

describe("DomStageRenderer — décodage avant transition (#362)", () => {
  let root: HTMLElement;
  let renderer: ReturnType<typeof createDomStageRenderer>;
  const activeLayer = (): HTMLImageElement | null =>
    [...root.querySelectorAll<HTMLImageElement>("#stage-bg .mh-stage-bg-layer")].find((l) => l.style.display !== "none") ?? null;

  beforeEach(() => {
    ensureDecoded.mockReset();
    root = document.createElement("div");
    document.body.appendChild(root);
    renderer = createDomStageRenderer({ resolver: createAssetResolver() });
    renderer.mount(root);
  });

  it("n'ouvre pas la transition avant la fin du décodage, puis l'applique", async () => {
    const signal = new AbortController().signal;
    await renderer.apply([sceneEvent("bg01", 0)], { instant: true, signal });
    const before = activeLayer()?.getAttribute("src");

    let resolveDecode!: () => void;
    ensureDecoded.mockImplementation(() => new Promise<void>((resolve) => (resolveDecode = resolve)));
    const transition = renderer.apply([sceneEvent("bg02", 500)], { instant: false, signal });
    await Promise.resolve();
    // L'ancienne image reste affichée pendant l'attente (aucun écran noir) : calque inchangé.
    expect(activeLayer()?.getAttribute("src")).toBe(before);
    expect(ensureDecoded).toHaveBeenCalledWith("/assets/bg/bg02.webp", expect.any(AbortSignal), expect.objectContaining({ timeoutMs: 1000 }));

    resolveDecode();
    await transition;
    await renderer.whenReady?.();
    expect(activeLayer()?.getAttribute("src")).toContain("bg02");
  });

  it("en instantané (skip/restauration), n'attend pas le décodage", async () => {
    ensureDecoded.mockImplementation(() => new Promise<void>(() => {}));
    await renderer.apply([sceneEvent("bg03", 500)], { instant: true, signal: new AbortController().signal });
    // Le cache d'affichage peut préparer en tâche de fond, mais la scène instantanée n'attend pas :
    // l'image de fond est posée immédiatement.
    expect(activeLayer()?.getAttribute("src")).toContain("bg03");
  });

  it("attend le décodage groupé du fond ET des nouveaux sprites avant la transition", async () => {
    const signal = new AbortController().signal;
    await renderer.apply([sceneEvent("bg01", 0)], { instant: true, signal });
    ensureDecoded.mockReset();

    const resolvers: Array<() => void> = [];
    ensureDecoded.mockImplementation(() => new Promise<void>((resolve) => resolvers.push(resolve)));

    const withSprite: RenderEvent = {
      kind: "scene",
      scene: {
        bg: "bg04",
        sprites: [{ id: "aoko", storage: "aoko01", left: 0, top: 0, opacity: 255, index: 1000 }],
        effect: null,
      },
      transition: { method: "crossfade", time: 400 },
    } as RenderEvent;

    const pending = renderer.apply([withSprite], { instant: false, signal });
    await Promise.resolve();

    expect(ensureDecoded).toHaveBeenCalledWith("/assets/bg/bg04.webp", expect.any(AbortSignal), expect.objectContaining({ timeoutMs: 1000 }));
    expect(ensureDecoded).toHaveBeenCalledWith("/assets/image/aoko01.webp", expect.any(AbortSignal), expect.objectContaining({ timeoutMs: 1000 }));
    for (const r of resolvers) r();
    await pending;
  });
});
