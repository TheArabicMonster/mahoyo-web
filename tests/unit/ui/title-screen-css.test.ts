import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * HUD-07 (#195) : jsdom ne calcule pas la mise en page. On contrôle la feuille `title-screen.css`
 * (« Nuit au manoir » : disposition, fenêtres qui scintillent, repli sans asset, contraste).
 * Les positions réelles sont vérifiées au navigateur par `tests/e2e/title-screen.spec.ts`.
 */
const root = resolve(__dirname, "../../..");
const css = readFileSync(resolve(root, "src/ui/title-screen.css"), "utf8");
const code = css.replace(/\/\*[\s\S]*?\*\//g, "");

function block(selector: string): string {
  const escaped = selector.replace(/[.>*[\]"=():]/g, "\\$&");
  const all = code.matchAll(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`, "g"));
  return [...all].map((m) => m[1]!).join("\n");
}

function hexOf(source: string, name: string): string {
  const m = source.match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})\\b`));
  if (!m) throw new Error(`${name} introuvable`);
  return m[1]!;
}

type Rgb = [number, number, number];
const toRgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
const channel = (c: number): number => {
  const v = c / 255;
  return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
const luminance = ([r, g, b]: Rgb): number => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

describe("title-screen.css : disposition « Nuit au manoir »", () => {
  it("logo en haut à gauche, menu en bas à gauche sur une ligne, Continuer sur la sienne", () => {
    expect(block(".mh-ui-title-logo")).toMatch(/left:\s*5\.5cqw/);
    const menu = block(".mh-ui-title-menu,\n.mh-ui-title-extra-menu");
    expect(menu).toMatch(/left:\s*6\.25cqw/);
    expect(menu).toMatch(/bottom:\s*8cqh/);
    expect(menu).toMatch(/flex-wrap:\s*wrap/);
    expect(block(".mh-ui-title-resume")).toMatch(/flex-basis:\s*100%/);
  });

  it("cibles de 44 px et focus visible de 2 px", () => {
    expect(block(".mh-ui-title-entry")).toMatch(/min-height:\s*44px/);
    expect(block(".mh-ui-title-entry:focus-visible")).toContain("outline: var(--mh-focus-width, 2px) solid var(--mh-title-ink)");
  });

  it("les fenêtres scintillent, sauf animations réduites (système ou réglage du jeu)", () => {
    expect(block(".mh-ui-title-light")).toContain("animation: mh-ui-title-flicker");
    expect(css).toMatch(/prefers-reduced-motion: reduce[\s\S]*\.mh-ui-title-light,[\s\S]*?animation: none/);
    expect(css).toMatch(/data-reduce-motion="true"\][^{]*\.mh-ui-title-light/);
  });
});

describe("title-screen.css : repli sans asset", () => {
  it("n'embarque aucune URL : le logo passe par --mh-asset-*, absent = none", () => {
    expect(code).not.toMatch(/url\(/);
    expect(block(".mh-ui-title-logo-image")).toContain("var(--mh-asset-title_titlelogo_b, none)");
    expect(code).not.toMatch(/--mh-asset-[\w-]+\s*:/);
  });

  it("textes >= 4,5:1 sur le fond nuit", () => {
    const night = toRgb(hexOf(css, "--mh-title-night"));
    for (const name of ["--mh-title-ink", "--mh-title-ink-soft"]) {
      expect(contrast(toRgb(hexOf(css, name)), night), name).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("le texte du logo reste lisible par les lecteurs d'écran", () => {
    const hidden = block(".mh-ui-title-logo-image .mh-ui-title-logo-text");
    expect(hidden).not.toMatch(/display:\s*none/);
    expect(hidden).toMatch(/clip-path/);
  });
});

describe("title-screen.css : sous-menu Extra (HUD-08, #199)", () => {
  it("le sous-menu occupe exactement la place du menu (règle commune)", () => {
    expect(block(".mh-ui-title-menu,\n.mh-ui-title-extra-menu")).toMatch(/position:\s*absolute/);
  });

  it("fondu croisé d'environ 1 s, ramené à 0 sous prefers-reduced-motion", () => {
    expect(block(".mh-ui-title-screen")).toMatch(/--mh-title-extra-fade:\s*1000ms/);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.mh-ui-title-screen\s*\{\s*--mh-title-extra-fade:\s*0ms/);
    expect(block(".mh-ui-title-menu.is-away,\n.mh-ui-title-extra-menu.is-away")).toMatch(/opacity:\s*0/);
    // Masqué (donc hors focus) seulement une fois le fondu terminé.
    expect(block(".mh-ui-title-menu.is-away,\n.mh-ui-title-extra-menu.is-away")).toMatch(
      /visibility 0s linear var\(--mh-title-extra-fade\)/,
    );
  });

  it("entrée grisée à ≈ 35 % (texte seul : le contour de focus reste net), sans changement au survol", () => {
    expect(block(".mh-ui-title-screen")).toMatch(/--mh-title-locked-mix:\s*35%/);
    const locked = block(
      ".mh-ui-title-extra-entry.is-locked,\n.mh-ui-title-extra-entry.is-locked:hover,\n.mh-ui-title-extra-entry.is-locked:focus-visible",
    );
    expect(locked).toContain("color-mix(in srgb, var(--mh-title-ink) var(--mh-title-locked-mix), transparent)");
    expect(locked).not.toMatch(/opacity/);
  });

  it("le texte d'aide des entrées grisées n'est pas dessiné mais reste lisible par les lecteurs d'écran", () => {
    const hint = block(".mh-ui-title-hint");
    expect(hint).toMatch(/clip-path/);
    expect(hint).not.toMatch(/display:\s*none/);
  });

  it("l'Archive vit dans archive-view.css : fond nuit, 4 colonnes, aucune URL", () => {
    const archive = readFileSync(resolve(root, "src/ui/archive-view.css"), "utf8");
    expect(archive).toMatch(/repeat\(4, minmax\(0, 1fr\)\)/);
    expect(archive).not.toMatch(/url\(/);
    expect(code).not.toMatch(/mh-ui-title-chapters/);
  });
});
