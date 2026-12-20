/** Transitions à image de règle (`universal`, #409) : masque de luminance animé sur l'ancienne scène. */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { createAssetResolver } from "@/core/asset-resolver.js";
import type { RenderEvent, SceneState, TransitionSpec } from "@/kag/events.js";
import { lex } from "@/kag/lexer.js";
import { parse } from "@/kag/parser.js";
import { Runtime } from "@/kag/runtime.js";

vi.mock("@/renderer/image-decode.js", () => ({
  ensureDecoded: () => Promise.resolve(),
  DECODED_CACHE_LIMIT: 24,
}));

import { createDomStageRenderer } from "@/renderer/stage-renderer.js";

const scene = (bg: string): SceneState => ({ bg, sprites: [], effect: null });
const sceneEvent = (s: SceneState, transition: TransitionSpec, id: number): RenderEvent =>
  ({ kind: "scene", scene: s, transition, transitionId: id }) as RenderEvent;

describe("DomStageRenderer — transition universal (image de règle)", () => {
  let root: HTMLElement;
  let renderer: ReturnType<typeof createDomStageRenderer>;
  const signal = new AbortController().signal;

  beforeEach(() => {
    document.body.innerHTML = "";
    root = document.createElement("div");
    document.body.appendChild(root);
    renderer = createDomStageRenderer({ resolver: createAssetResolver() });
    renderer.mount(root);
  });

  it("pose un masque SVG nourri par l'image de règle, posé au chargement, puis le retire", async () => {
    await renderer.apply([sceneEvent(scene("bg01"), { method: "none" }, 1)], { instant: true, signal });
    await renderer.apply(
      [sceneEvent(scene("bg02"), { method: "universal", time: 5000, rule: "左から右へ", vague: 64 }, 2)],
      { instant: false, signal },
    );
    const mask = document.querySelector("mask[id^='mh-rulemask']");
    const image = mask?.querySelector("image");
    expect(image?.getAttribute("href")).toContain("rule/左から右へ");
    // Pente = 255 / vague.
    expect(document.querySelector("filter[id^='mh-rulemask'] feFuncR")?.getAttribute("slope")).toBe(String(255 / 64));
    const group = root.querySelector<HTMLElement>(".mh-stage-bg-overlay-group");
    expect(group?.style.maskImage ?? "").toBe("");
    image?.dispatchEvent(new Event("load"));
    expect(group?.style.maskImage).toContain(mask!.id);

    // Fin anticipée (clic / skip) : masque et filtre retirés avec l'overlay.
    renderer.hurry();
    expect(document.querySelectorAll("[id^='mh-rulemask']")).toHaveLength(0);
  });

  it("crossfade : pas de masque de règle", async () => {
    await renderer.apply([sceneEvent(scene("bg01"), { method: "none" }, 1)], { instant: true, signal });
    await renderer.apply([sceneEvent(scene("bg02"), { method: "crossfade", time: 5000 }, 2)], { instant: false, signal });
    expect(document.querySelectorAll("mask[id^='mh-rulemask']")).toHaveLength(0);
  });
});

describe("Runtime — spécification des transitions à image de règle", () => {
  const transitionOf = (source: string): TransitionSpec | undefined => {
    const runtime = new Runtime(parse(lex(source)));
    const step = runtime.step();
    const scenes = step.events.filter((e): e is Extract<RenderEvent, { kind: "scene" }> => e.kind === "scene");
    return scenes[scenes.length - 1]?.transition;
  };

  it("rule image sans vague : vague par défaut du moteur (256)", () => {
    expect(transitionOf("@bg storage=a rule=走る感じ time=200 nowait=1")).toEqual({
      method: "universal",
      time: 200,
      rule: "走る感じ",
      vague: 256,
    });
  });

  it("vague explicite transmise", () => {
    expect(transitionOf("@bg storage=a rule=走る感じ time=200 vague=80 nowait=1")).toMatchObject({ vague: 80 });
  });

  it("rule image avec time=0 : pas de transition visible", () => {
    expect(transitionOf("@bg storage=a rule=走る感じ time=0 nowait=1")).toEqual({ method: "none" });
  });
});
