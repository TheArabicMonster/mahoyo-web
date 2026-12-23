import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * HUD-06 (#194) : feuille du menu système. jsdom ne calcule pas la mise en page : on contrôle la
 * feuille source (la mesure réelle se fait au navigateur, voir docs/DESIGN.md §9.2).
 */
const css = readFileSync(resolve(__dirname, "../../../src/ui/system-menu.css"), "utf8");
const code = css.replace(/\/\*[\s\S]*?\*\//g, "");

describe("system-menu.css", () => {
  it("ne référence aucune image (CSS pur, aucun asset)", () => {
    expect(code).not.toMatch(/url\(/i);
  });

  it("le dézoom de la scène est coupé sous prefers-reduced-motion et par le réglage du jeu", () => {
    expect(code).toMatch(/animation:\s*mh-pause-zoom var\(--mh-pause-zoom\)/);
    expect(code).toMatch(/data-reduce-motion="true"\][^{]*\.mh-sysmenu-shot/);
    expect(code).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{[^}]*animation: none;/);
  });

  it("le focus clavier est visible (contour 2 px --mh-focus, décalage 2 px)", () => {
    expect(code).toMatch(/:focus-visible[^{]*\{[^}]*outline: var\(--mh-focus-width, 2px\) solid var\(--mh-focus/);
    expect(code).toMatch(/outline-offset: var\(--mh-focus-offset, 2px\)/);
  });

  it("les entrées n'ont ni fond ni cadre (texte seul)", () => {
    const m = code.match(/\.mh-sysmenu-entry,\s*\.mh-sysmenu-back\s*\{([^}]*)\}/);
    expect(m).not.toBeNull();
    expect(m![1]).toMatch(/border: 0/);
    expect(m![1]).toMatch(/background: none/);
  });

  it("le survol éclaircit et ajoute une lueur", () => {
    const light = readFileSync(resolve(__dirname, "../../../src/ui/menu-light.css"), "utf8");
    expect(light).toMatch(/\.mh-sysmenu-entry[^{}]*:hover[^{]*\{[^}]*color:[^}]*text-shadow:/);
  });

  it("la scène part du plein cadre 1280x720 et rejoint sa vignette", () => {
    expect(code).toMatch(/translate\(-48px, -112px\) scale\(2\.0645, 2\.069\)/);
  });

});

it("aucun décor ne reste peint sur la scène pendant la préparation du dézoom", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(`${process.cwd()}/src/ui/system-menu.css`, "utf8");
  expect(source).toMatch(/#ui-pause\.mh-ui-pause\.mh-ui-night::before,\s*#ui-pause\.mh-ui-pause\.mh-ui-night::after\s*\{\s*content:\s*none/);
});
