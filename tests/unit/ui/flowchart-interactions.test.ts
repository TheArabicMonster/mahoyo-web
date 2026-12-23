// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StoryGraph } from "@/core/story-graph.js";
import { describeNode, reachableFrom, requestReplay } from "@/ui/flowchart-detail.js";
import { layoutOf, renderFlowchartScreen, type FlowchartData } from "@/ui/flowchart-view.js";
import { setUiLanguage } from "@/ui/i18n.js";
import type { StoryProgress } from "@/ui/types.js";

/**
 * Graphe factice original :
 *   start -> menu (choix) -> left  -> mid -> finale (fin)
 *                         -> right -> mid
 *   teatime (interlude) relié à start et à mid ; iso : fin isolée (Bonus).
 */
const graph: StoryGraph = {
  version: 1,
  first: "start",
  nodes: [
    { id: "start", file: "start.ks", kind: "normal", chapter: "c1", arc: "ARC-ONE" },
    { id: "menu", file: "menu.ks", kind: "choice", chapter: "c1", arc: "ARC-ONE" },
    { id: "left", file: "left.ks", kind: "normal", chapter: "c1", arc: "ARC-ONE" },
    { id: "right", file: "right.ks", kind: "normal", chapter: "c1", arc: "ARC-ONE" },
    { id: "mid", file: "mid.ks", kind: "normal", chapter: "c2", arc: "ARC-TWO" },
    { id: "finale", file: "finale.ks", kind: "end", chapter: "c2", arc: "ARC-TWO" },
    { id: "teatime", file: "teatime.ks", kind: "interlude" },
    { id: "iso", file: "iso.ks", kind: "end", chapter: "cx", arc: "ARC-BONUS" },
  ],
  edges: [
    { from: "start", to: "menu", kind: "normal" },
    { from: "menu", to: "left", kind: "choice", choice: "LABEL-LEFT" },
    { from: "menu", to: "right", kind: "choice", choice: "LABEL-RIGHT" },
    { from: "left", to: "mid", kind: "normal" },
    { from: "right", to: "mid", kind: "normal" },
    { from: "mid", to: "finale", kind: "normal" },
    { from: "start", to: "teatime", kind: "normal" },
    { from: "teatime", to: "mid", kind: "normal" },
  ],
};
const chapters = [
  { id: "c1", label: "TITLE-ONE" },
  { id: "c2", label: "TITLE-TWO" },
  { id: "cx", label: "TITLE-BONUS" },
];
const story = (p: Partial<StoryProgress> = {}): StoryProgress => ({ visited: [], finished: [], choices: [], endings: [], ...p });
const played = story({ visited: ["start", "menu", "left", "teatime"], finished: ["start", "menu"], choices: [{ from: "menu", to: "left" }] });

function render(patch: Partial<FlowchartData> = {}): HTMLElement {
  const screen = renderFlowchartScreen({ graph, chapters, currentScript: null, story: played, revealAll: false, ...patch }, vi.fn());
  document.body.replaceChildren(screen);
  // jsdom n'a pas de mise en page : la zone visible est simulée avant la première mesure (micro-tâche).
  const scroller = screen.querySelector<HTMLElement>(".mh-flow-scroll");
  if (scroller) {
    Object.defineProperty(scroller, "clientWidth", { value: 600, configurable: true });
    Object.defineProperty(scroller, "clientHeight", { value: 400, configurable: true });
    scroller.getBoundingClientRect = () => ({ left: 0, top: 0, right: 600, bottom: 400, width: 600, height: 400, x: 0, y: 0, toJSON: () => ({}) });
  }
  return screen;
}
const node = (root: HTMLElement, id: string) => root.querySelector<HTMLElement>(`.mh-flow-node[data-id="${id}"]`)!;
const silhouettes = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>('.mh-flow-stage .mh-flow-node[data-state="hidden"]')];
const panel = (root: HTMLElement) => root.querySelector<HTMLElement>(".mh-flow-detail");
const flush = () => new Promise<void>((r) => setTimeout(r, 0));

beforeEach(() => {
  setUiLanguage("fr");
});
afterEach(() => {
  document.body.replaceChildren();
});

describe("describeNode", () => {
  const layout = layoutOf(graph);
  it("ne décrit pas les silhouettes masquées ; décrit les nœuds ouverts et ceux révélés (unvisited)", () => {
    for (const state of ["hidden", undefined] as const) {
      expect(describeNode(graph, "left", state, story(), layout.endings, chapters)).toBeNull();
    }
    for (const state of ["unvisited", "visited", "finished", "current"] as const) {
      expect(describeNode(graph, "left", state, story(), layout.endings, chapters)?.state).toBe(state);
    }
    expect(describeNode(graph, "inconnu", "visited", story(), layout.endings, chapters)).toBeNull();
  });

  it("arc, titre de chapitre et fins atteintes depuis ce nœud", () => {
    expect(layout.endings).toEqual(["finale"]); // iso est en Bonus : ne compte pas
    const d = describeNode(graph, "left", "visited", story({ endings: ["finale"] }), layout.endings, chapters)!;
    expect(d).toMatchObject({ id: "left", file: "left.ks", arc: "ARC-ONE", chapter: "TITLE-ONE", kind: "normal", endings: { reached: 1, total: 1 } });
    // Un nœud sans chapitre connu retombe sur l'identifiant de chapitre ; aucune fin accessible depuis la fin elle-même hors liste.
    const tea = describeNode(graph, "teatime", "visited", story(), layout.endings, chapters)!;
    expect(tea.chapter).toBeUndefined();
    expect(describeNode(graph, "finale", "visited", story(), layout.endings, chapters)!.endings).toEqual({ reached: 0, total: 1 });
    expect(describeNode(graph, "iso", "visited", story(), layout.endings, chapters)!.endings).toEqual({ reached: 0, total: 0 });
  });

  it("reachableFrom suit toutes les arêtes (cycles compris)", () => {
    expect([...reachableFrom(graph, "left")].sort()).toEqual(["finale", "left", "mid"]);
    const loop = { edges: [{ from: "a", to: "b" }, { from: "b", to: "a" }] } as StoryGraph;
    expect([...reachableFrom(loop, "a")].sort()).toEqual(["a", "b"]);
  });
});

describe("clic sur un nœud et volet de détails", () => {
  it("un nœud visité ouvre le volet : arc, chapitre, état, fins atteintes", () => {
    const r = render({ story: { ...played, endings: [] }, currentScript: "left" });
    expect(panel(r)).toBeNull();
    node(r, "left").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    const p = panel(r)!;
    expect(p.getAttribute("role")).toBe("region");
    expect(p.querySelector("h3")!.textContent).toBe("Scène left");
    expect(p.getAttribute("aria-labelledby")).toBe(p.querySelector("h3")!.id);
    const field = (k: string) => p.querySelector(`[data-field="${k}"]`)?.textContent;
    expect(field("arc")).toBe("ARC-ONE");
    expect(field("chapter")).toBe("TITLE-ONE");
    expect(field("state")).toBe("Position actuelle");
    expect(field("endings")).toBe("0/1");
    expect(node(r, "left").dataset.selected).toBe("true");
    expect(document.activeElement).toBe(p);
  });

  it("un autre clic remplace le volet et la sélection ; × et Échap le ferment", () => {
    const r = render();
    node(r, "start").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    node(r, "menu").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(r.querySelectorAll(".mh-flow-detail")).toHaveLength(1);
    expect(panel(r)!.dataset.node).toBe("menu");
    expect(r.querySelectorAll("[data-selected]")).toHaveLength(1);

    r.querySelector<HTMLButtonElement>(".mh-flow-detail-close")!.click();
    expect(panel(r)).toBeNull();
    expect(r.querySelector("[data-selected]")).toBeNull();

    node(r, "start").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    const outer = vi.fn();
    document.body.addEventListener("keydown", outer);
    panel(r)!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(panel(r)).toBeNull();
    expect(outer).not.toHaveBeenCalled(); // Échap ne ferme pas l'écran en plus du volet
    // Échap = retour : le focus revient au nœud ouvert, pas en haut de la carte.
    expect(document.activeElement).toBe(node(r, "start"));
  });

  it("une silhouette n'ouvre rien et ne porte aucun identifiant (mais reste annonçable)", () => {
    const r = render();
    const hidden = silhouettes(r);
    expect(hidden.length).toBe(4);
    for (const el of hidden) {
      el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      expect(el.hasAttribute("data-id")).toBe(false);
      expect(el.hasAttribute("data-interactive")).toBe(false);
      // Décision 5 : annoncée « scène non découverte », sans identifiant ni compteur d'options.
      expect(el.getAttribute("role")).toBe("button");
      expect(el.getAttribute("aria-label")).toBe("Scène non découverte");
      expect(el.getAttribute("aria-disabled")).toBe("true");
      expect(el.tabIndex).toBe(-1);
      expect(el.querySelector("button, a, [tabindex]")).toBeNull();
    }
    expect(panel(r)).toBeNull();
    // Un clic sur le fond n'ouvre rien non plus.
    r.querySelector(".mh-flow-stage")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(panel(r)).toBeNull();
  });

  it("aucun identifiant caché ne fuit dans le volet ni dans l'écran quand un nœud est ouvert", () => {
    const r = render({ currentScript: "left" });
    node(r, "left").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    const html = r.outerHTML;
    for (const secret of ["right", "mid", "finale", "iso", "TITLE-TWO", "TITLE-BONUS", "LABEL-RIGHT", "ARC-TWO", "ARC-BONUS"]) {
      expect(html, secret).not.toContain(secret);
    }
  });

  it("« tout révéler » : un nœud non visité devient cliquable et relisable, et la bascule dans l'en-tête rappelle onToggleRevealAll", async () => {
    const replay = vi.fn();
    const onToggleRevealAll = vi.fn();
    const r = render({ revealAll: true, replay, confirm: vi.fn(async () => true), onToggleRevealAll });
    const toggle = r.querySelector<HTMLInputElement>('input[name="flowchartRevealAll"]')!;
    expect(toggle).not.toBeNull();
    expect(toggle.checked).toBe(true);
    toggle.click();
    expect(onToggleRevealAll).toHaveBeenCalledWith(false);

    const unvisited = node(r, "right");
    expect(unvisited.dataset.state).toBe("unvisited");
    expect(unvisited.dataset.interactive).toBe("true");
    unvisited.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(panel(r)).not.toBeNull();
    r.querySelector<HTMLButtonElement>(".mh-flow-replay")!.click();
    await flush();
    expect(replay).toHaveBeenCalledWith({ id: "right", file: "right.ks" });

  });
});

describe("« Relire depuis ici »", () => {
  it("demande confirmation avec Non par défaut, puis lance le bon script sur Oui", async () => {
    const confirm = vi.fn(async () => true);
    const replay = vi.fn();
    const r = render({ confirm, replay });
    node(r, "left").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    r.querySelector<HTMLButtonElement>(".mh-flow-replay")!.click();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("left"), { defaultButton: "no" });
    expect(replay).not.toHaveBeenCalled(); // pas avant la réponse
    await flush();
    expect(replay).toHaveBeenCalledTimes(1);
    expect(replay).toHaveBeenCalledWith({ id: "left", file: "left.ks" });
  });

  it("ne lance rien si l'utilisateur répond Non", async () => {
    const replay = vi.fn();
    const r = render({ confirm: vi.fn(async () => false), replay });
    node(r, "start").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    r.querySelector<HTMLButtonElement>(".mh-flow-replay")!.click();
    await flush();
    expect(replay).not.toHaveBeenCalled();
  });

  it("sans boîte de confirmation, aucune relecture ; sans commande, pas de bouton", async () => {
    const replay = vi.fn();
    await expect(requestReplay({ id: "a", file: "a.ks" }, { replay })).resolves.toBe(false);
    expect(replay).not.toHaveBeenCalled();
    await expect(requestReplay({ id: "a", file: "a.ks" }, { confirm: async () => true })).resolves.toBe(false);

    const r = render();
    node(r, "start").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(panel(r)).not.toBeNull();
    expect(r.querySelector(".mh-flow-replay")).toBeNull();
  });

  it("le message de confirmation suit la langue", async () => {
    setUiLanguage("en");
    const confirm = vi.fn(async (_message: string) => false);
    const r = render({ confirm, replay: vi.fn() });
    node(r, "start").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(r.querySelector(".mh-flow-replay")!.textContent).toBe("Replay from here");
    r.querySelector<HTMLButtonElement>(".mh-flow-replay")!.click();
    expect(confirm.mock.calls[0]![0]).toContain("Replay scene start");
  });
});

describe("centrage dans l'écran", () => {
  it("« Ma position » amène la scène en cours au milieu ; inactif sans position", () => {
    const scroll = vi.fn();
    HTMLElement.prototype.scrollIntoView = scroll;
    const r = render({ story: story({ visited: ["start", "mid"] }), currentScript: "mid" });
    scroll.mockClear();
    r.querySelector<HTMLButtonElement>(".mh-flow-center")!.click();
    expect(scroll).toHaveBeenCalledWith({ block: "center" });
    expect(render({ currentScript: null }).querySelector<HTMLButtonElement>(".mh-flow-center")!.disabled).toBe(true);
    delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
  });
});

describe("feuille de style des interactions", () => {
  const css = readFileSync(resolve(__dirname, "../../../src/ui/flowchart-view.css"), "utf8");

  it("mouvement réduit et cibles tactiles", () => {
    expect(css).toMatch(/prefers-reduced-motion: reduce/);
    expect(css).toMatch(/pointer: coarse\)[\s\S]*min-height:\s*44px/);
  });

  it("les nœuds inertes n'ont pas le curseur d'un élément cliquable", () => {
    expect(css).toMatch(/\.mh-flow-node\[data-interactive="true"\]\s*\{\s*cursor:\s*pointer/);
    expect(css).not.toMatch(/\.mh-flow-node\s*\{[^}]*cursor:\s*pointer/);
  });
});
