/**
 * Firefox recalcule les filtres par rectangles à chaque lettre affichée (blocs décalés dans le fond) :
 * les calques filtrés immobiles sont figés, ceux qui bougent gardent le filtre accéléré.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDomStageRenderer } from "@/renderer/stage-renderer.js";
import { createAssetResolver } from "@/core/asset-resolver.js";
import type { RenderEvent } from "@/kag/events.js";

const FIREFOX = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:162.0) Gecko/20100101 Firefox/162.0";

class FakeKeyframeEffect {
  constructor(
    readonly target: Element,
    private readonly frames: Record<string, unknown>[],
  ) {}
  getKeyframes(): Record<string, unknown>[] {
    return this.frames;
  }
}

describe("DomStageRenderer — calques filtrés figés sous Firefox", () => {
  let root: HTMLElement;
  let renderer: ReturnType<typeof createDomStageRenderer>;
  let animations: { playState: string; effect: FakeKeyframeEffect; finished: Promise<void> }[];

  const setup = (userAgent: string): void => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent);
    renderer = createDomStageRenderer({ resolver: createAssetResolver() });
    renderer.mount(root);
    (root.querySelector("#stage") as unknown as { getAnimations: () => unknown[] }).getAnimations = () => animations;
  };
  const show = () =>
    renderer.apply(
      [
        {
          kind: "scene",
          scene: {
            bg: null,
            effect: null,
            sprites: [
              { id: "flou", storage: "a", x: 1, y: 2, z: 10, opacity: 1, blurx: 2, blury: 2 },
              { id: "net", storage: "b", x: 1, y: 2, z: 20, opacity: 1 },
            ],
          },
          transition: { method: "none" },
        } as RenderEvent,
      ],
      { instant: true, signal: new AbortController().signal },
    );
  const sprite = (id: string) => root.querySelector<HTMLElement>(`[data-sprite-id="${id}"]`)!;
  const stable = (id: string) => sprite(id).style.getPropertyValue("--mh-stable-filter");

  beforeEach(() => {
    animations = [];
    vi.stubGlobal("KeyframeEffect", FakeKeyframeEffect);
    root = document.createElement("div");
    document.body.appendChild(root);
  });
  afterEach(() => {
    renderer.dispose();
    root.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("fige un calque filtré immobile et laisse les autres intacts", async () => {
    setup(FIREFOX);
    await show();
    expect(stable("flou")).toMatch(/^url\(#mh-filter-\d+\)$/);
    expect(stable("net")).toBe("");
    expect(root.ownerDocument.querySelector("feConvolveMatrix")?.getAttribute("kernelMatrix")).toBe("1");
  });

  it("libère le calque pendant un mouvement et le fige de nouveau à la fin", async () => {
    setup(FIREFOX);
    await show();
    let finish = (): void => {};
    const finished = new Promise<void>((resolve) => (finish = resolve));
    const move = { playState: "running", effect: new FakeKeyframeEffect(sprite("flou"), [{ left: "0px", offset: 0 }]), finished };
    animations = [move];
    await show();
    expect(stable("flou")).toBe("");
    move.playState = "finished";
    finish();
    await finished;
    await Promise.resolve();
    expect(stable("flou")).not.toBe("");
  });

  it("garde le calque figé pendant un simple fondu d'opacité", async () => {
    setup(FIREFOX);
    await show();
    animations = [
      { playState: "running", effect: new FakeKeyframeEffect(sprite("flou"), [{ opacity: "0", offset: 0 }]), finished: new Promise(() => {}) },
    ];
    await show();
    expect(stable("flou")).not.toBe("");
  });

  it("ne change rien hors Firefox", async () => {
    setup("Mozilla/5.0 (Macintosh) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36");
    await show();
    expect(sprite("flou").style.filter).not.toContain("var(");
    expect(stable("flou")).toBe("");
  });
});
