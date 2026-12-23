import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * HUD-09 (#200) : feuille de la configuration. jsdom ne calcule pas la mise en page : on contrôle la source
 * (les mesures réelles se prennent au navigateur, voir docs/DESIGN.md §9.10 et tests/e2e/config-screen.spec.ts).
 */
const css = readFileSync(resolve(__dirname, "../../../src/ui/config-screen.css"), "utf8");
const code = css.replace(/\/\*[\s\S]*?\*\//g, "");

describe("config-screen.css", () => {
  it("ne référence aucune image (CSS pur, aucun asset)", () => {
    expect(code).not.toMatch(/url\(/i);
  });

  it("suit le socle des menus : encre, panneau et rayons des tokens", () => {
    const m = code.match(/\.mh-cfg-body\s*\{([^}]*)\}/);
    expect(m![1]).toMatch(/background: var\(--mh-theme-panel\)/);
    expect(m![1]).toMatch(/border-radius: var\(--mh-radius\)/);
    expect(code).toMatch(/\.mh-cfg-segment\.active\s*\{[^}]*--mh-theme-accent-fill[^}]*--mh-theme-accent-ink/);
  });

  it("le repère de sélection est la surbrillance, sans lueur rectangulaire", () => {
    expect(code).toMatch(/\.mh-cfg-row:is\(:hover, :focus-within\) \.mh-cfg-label[\s\S]*text-shadow: var\(--mh-glow\)/);
    expect(code).toMatch(/#ui-menu \.mh-cfg :is\(button, input[^{]*\{[^}]*box-shadow: none/);
  });

  it("le focus clavier est visible (contour 2 px --mh-focus, décalage 2 px)", () => {
    expect(code).toMatch(/:focus-visible[^{]*\{[^}]*outline: var\(--mh-focus-width, 2px\) solid var\(--mh-focus/);
    expect(code).toMatch(/outline-offset: var\(--mh-focus-offset, 2px\)/);
  });

  it("les cibles font 44 px au moins sur écran tactile", () => {
    const m = code.match(/@media \(pointer: coarse\)\s*\{([\s\S]*)\}\s*$/);
    expect(m).not.toBeNull();
    expect(m![1]).toMatch(/\.mh-cfg-tab,[\s\S]*\.mh-cfg-segment[\s\S]*min-height: 44px/);
    expect(m![1]).toMatch(/\.mh-cfg-switch \{ width: 56px; height: 44px/);
  });

  it("l'apparition est coupée sous prefers-reduced-motion", () => {
    expect(code).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{[^}]*animation: none/);
  });

  it("« Retour » est en bas à droite", () => {
    expect(code).toMatch(/\.mh-cfg-footer\s*\{[^}]*bottom:/);
    expect(code).toMatch(/\.mh-cfg-back \{ margin-left: auto/);
  });

  it("les catégories ne coupent pas les mots et le japonais est césuré par syntagmes", () => {
    expect(code.match(/\.mh-cfg-tab\s*\{([^}]*)\}/)![1]).toMatch(/white-space: nowrap/);
    expect(code).toMatch(/\.mh-cfg:lang\(ja\) \.mh-cfg-label,[^{]*\{[^}]*auto-phrase/);
  });
});
