import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * FLOW-07 (#206) : accessibilité de l'écran Flowchart.
 *
 * jsdom ne calcule ni la mise en page ni les couleurs : on contrôle la source CSS. Les ratios de
 * contraste sont recalculés ici à partir des tokens de `tokens.css` (formule WCAG 2.x), pour que le
 * test échoue si une valeur de token repasse sous 4,5:1.
 */
const css = readFileSync(resolve(__dirname, "../../../src/ui/flowchart-view.css"), "utf8");
const code = css.replace(/\/\*[\s\S]*?\*\//g, "");
const tokensCss = readFileSync(resolve(__dirname, "../../../src/ui/tokens.css"), "utf8");

// ---------------------------------------------------------------------------
// Petit lecteur de règles CSS (suffisant pour une feuille sans imbrication hors @media/@keyframes)
// ---------------------------------------------------------------------------

type CssRule = { selector: string; body: string };

const normalize = (text: string): string => text.replace(/\s+/g, " ").trim();

function parseRules(source: string): CssRule[] {
  const rules: CssRule[] = [];
  let index = 0;
  while (index < source.length) {
    const open = source.indexOf("{", index);
    if (open === -1) break;
    const selector = normalize(source.slice(index, open));
    let depth = 1;
    let cursor = open + 1;
    while (cursor < source.length && depth > 0) {
      const char = source[cursor];
      if (char === "{") depth += 1;
      else if (char === "}") depth -= 1;
      cursor += 1;
    }
    rules.push({ selector, body: source.slice(open + 1, cursor - 1) });
    index = cursor;
  }
  return rules;
}

const rules = parseRules(code);

const selectorsOf = (rule: CssRule): string[] =>
  rule.selector
    .split(",")
    .map((selector) => normalize(selector))
    .filter(Boolean);

const ruleFor = (selector: string, source: readonly CssRule[] = rules): CssRule | undefined =>
  source.find((rule) => selectorsOf(rule).includes(selector));

const mediaFor = (query: string): CssRule | undefined =>
  rules.find((rule) => rule.selector === `@media (${query})`);

// ---------------------------------------------------------------------------
// Contraste WCAG 2.x (sRGB -> luminance relative)
// ---------------------------------------------------------------------------

type Rgb = readonly [number, number, number];

function parseHex(hex: string): Rgb {
  const clean = hex.replace("#", "");
  const full = clean.length === 3 ? [...clean].map((char) => char + char).join("") : clean;
  const channels = [0, 2, 4].map((offset) => Number.parseInt(full.slice(offset, offset + 2), 16));
  return [channels[0]!, channels[1]!, channels[2]!];
}

/** Canal sRGB (0-255) -> canal linéaire (WCAG 2.x, § relative luminance). */
function linearize(channel: number): number {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance([red, green, blue]: Rgb): number {
  return 0.2126 * linearize(red) + 0.7152 * linearize(green) + 0.0722 * linearize(blue);
}

function contrastRatio(foreground: Rgb, background: Rgb): number {
  const first = relativeLuminance(foreground);
  const second = relativeLuminance(background);
  const lighter = Math.max(first, second);
  const darker = Math.min(first, second);
  return (lighter + 0.05) / (darker + 0.05);
}

const tokens = new Map<string, string>();
for (const match of tokensCss.matchAll(/(--mh-[a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{6}|#[0-9a-fA-F]{3})\s*;/g)) {
  tokens.set(match[1]!, match[2]!);
}

function tokenHex(name: string): string {
  const value = tokens.get(name);
  expect(value, `token ${name} absent de tokens.css`).toBeDefined();
  return value!;
}

function tokenRatio(foreground: string, background: string): number {
  return contrastRatio(parseHex(tokenHex(foreground)), parseHex(tokenHex(background)));
}

// ---------------------------------------------------------------------------

describe("flowchart-view.css — accessibilité (#206)", () => {
  it("ne référence aucune image (CSS pur, aucun asset)", () => {
    expect(code).not.toMatch(/url\(/i);
  });

  it("les utilitaires lecteur d'écran sont masqués visuellement mais restent dans l'arbre d'accessibilité", () => {
    const sr = ruleFor(".mh-flow-sr");
    expect(sr).toBeDefined();
    // `display: none` et `visibility: hidden` retireraient le statut et la liste de l'arbre.
    expect(sr!.body).not.toMatch(/display\s*:\s*none/);
    expect(sr!.body).not.toMatch(/visibility\s*:\s*hidden/);
    expect(sr!.body).toMatch(/position\s*:\s*absolute/);
    expect(sr!.body).toMatch(/width\s*:\s*1px/);
    expect(sr!.body).toMatch(/height\s*:\s*1px/);
    expect(sr!.body).toMatch(/overflow\s*:\s*hidden/);
    expect(sr!.body).toMatch(/clip-path\s*:\s*inset\(50%\)/);
    expect(sr!.body).toMatch(/white-space\s*:\s*nowrap/);
  });

  it("le statut `.mh-flow-live` et la liste `.mh-flow-a11y` partagent le masquage, sans masquer leurs boutons", () => {
    const sr = ruleFor(".mh-flow-sr");
    expect(selectorsOf(sr!).includes(".mh-flow-live")).toBe(true);
    expect(selectorsOf(sr!).includes(".mh-flow-a11y")).toBe(true);
    // Aucune règle ne sort la liste ni ses boutons de l'arbre d'accessibilité.
    for (const rule of rules) {
      if (!/\.mh-flow-a11y(?:-node)?\b/.test(rule.selector)) continue;
      expect(rule.body).not.toMatch(/display\s*:\s*none/);
      expect(rule.body).not.toMatch(/visibility\s*:\s*hidden/);
    }
  });

  it("le focus clavier des nœuds est visible par la lueur (sans cadre) et le libellé allumé", () => {
    expect(ruleFor(".mh-flow-node:focus-visible::before")!.body).toMatch(/opacity\s*:\s*1/);
    expect(ruleFor(".mh-flow-node:focus-visible .mh-flow-name")!.body).toMatch(/text-shadow\s*:\s*var\(--mh-glow\)/);
  });



  it("le mode portrait centre l'arbre et masque l'index", () => {
    const portrait = mediaFor("orientation: portrait")!;
    const inner = parseRules(portrait.body);
    expect(ruleFor(".mh-ui-flowchart > .mh-flow-screen", inner)!.body).toMatch(/--mh-flow-axis\s*:\s*50%/);
    expect(ruleFor(".mh-flow-rail", inner)!.body).toMatch(/display\s*:\s*none/);
  });


  it("les états ne sont jamais portés par la seule couleur (point, pointillé, halo et repère)", () => {
    expect(code).toMatch(/\[data-state="hidden"\] \.mh-flow-fill::before/);
    expect(code).toMatch(/\[data-state="unvisited"\] \.mh-flow-fill\s*\{[^}]*dashed/);
    expect(code).toMatch(/\.mh-flow-marker::before/);
  });

});

describe("contrastes WCAG des libellés du flowchart", () => {
  const pairs = [
    { foreground: "--mh-text-ui", background: "--mh-teal-on-top", expected: 4.81, usage: "libellé de nœud / « Relire »" },
    { foreground: "--mh-text-menu", background: "--mh-panel-fill", expected: 9.36, usage: "légende, compteurs" },
    { foreground: "--mh-panel-label", background: "--mh-panel-fill", expected: 10.95, usage: "libellés de panneau" },
    { foreground: "--mh-text-title", background: "--mh-bg-night-top", expected: 16.96, usage: "titre de l'écran" },
  ] as const;

  for (const { foreground, background, expected, usage } of pairs) {
    it(`${foreground} sur ${background} (${usage}) ≥ 4,5:1 — calculé ≈ ${expected}:1`, () => {
      const ratio = tokenRatio(foreground, background);
      expect(ratio).toBeGreaterThanOrEqual(4.5);
      expect(ratio).toBeCloseTo(expected, 1);
    });
  }
});
