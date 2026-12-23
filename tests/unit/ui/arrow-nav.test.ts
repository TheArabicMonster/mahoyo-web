// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { bindArrowNavigation } from "@/ui/arrow-nav.js";

/** jsdom n'a pas de mise en page : chaque élément reçoit une ligne de 20 px. */
function place(el: HTMLElement, row: number): void {
  const top = row * 30;
  el.getBoundingClientRect = () => ({ left: 0, width: 100, top, bottom: top + 20, height: 20 }) as DOMRect;
}

function setup(html: string) {
  const root = document.createElement("div");
  root.innerHTML = html;
  document.body.appendChild(root);
  const els = [...root.querySelectorAll<HTMLElement>("[data-row]")];
  for (const el of els) place(el, Number(el.dataset.row));
  bindArrowNavigation(root, () => true);
  const outside = vi.fn();
  document.body.addEventListener("keydown", outside);
  const press = (el: HTMLElement, key: string): boolean => {
    el.focus();
    return el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  };
  return { els, outside, press };
}

describe("bindArrowNavigation", () => {
  beforeEach(() => {
    document.body = document.createElement("body");
  });

  it("va au voisin vertical", () => {
    const { els, press } = setup(`<button data-row="0"></button><button data-row="1"></button>`);
    press(els[0]!, "ArrowDown");
    expect(document.activeElement).toBe(els[1]);
  });

  it.each(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"])("laisse %s à la capture d'un raccourci", (key) => {
    const { els, outside, press } = setup(
      `<button data-row="0"></button><button class="capturing" data-row="1"></button><button data-row="2"></button>`,
    );
    for (const el of [els[1]!, els[0]!]) {
      outside.mockClear();
      expect(press(el, key)).toBe(true);
      expect(document.activeElement).toBe(el);
      expect(outside).toHaveBeenCalledOnce();
    }
  });

  it.each(["ArrowUp", "ArrowDown"])("laisse %s au curseur, qui change de valeur nativement", (key) => {
    const { els, press } = setup(`<button data-row="0"></button><input type="range" data-row="1"><button data-row="2"></button>`);
    expect(press(els[1]!, key)).toBe(true);
    expect(document.activeElement).toBe(els[1]);
  });

  it("ignore un contrôle masqué", () => {
    const { els, press } = setup(`<button data-row="0"></button><div tabindex="0" hidden data-row="1"></div><button data-row="2"></button>`);
    press(els[0]!, "ArrowDown");
    expect(document.activeElement).toBe(els[2]);
  });
});
