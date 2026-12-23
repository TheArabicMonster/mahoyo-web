import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultShortcuts } from "@/core/shortcuts.js";
import { DEFAULT_AUDIO_SETTINGS, DEFAULT_DISPLAY_SETTINGS } from "@/renderer/types.js";
import { createConfigScreen, SETTINGS_TABS, type ConfigScreenHost, type SettingsTab } from "@/ui/config-screen.js";
import { setUiLanguage } from "@/ui/i18n.js";
import type { GameSettings, PlayerCommands, UIView } from "@/ui/types.js";

/** HUD-09 (#200) : écran de configuration au design d'origine, module autonome. */

const base: GameSettings = {
  display: { ...DEFAULT_DISPLAY_SETTINGS },
  audio: { ...DEFAULT_AUDIO_SETTINGS },
  skipUnread: false,
  language: "fr",
  shortcuts: defaultShortcuts(),
  flowchartRevealAll: false,
};

function setup(settings: GameSettings = base, tab: SettingsTab = "system") {
  const commands = {
    updateSettings: vi.fn(),
    resetSettings: vi.fn(),
    closeScreen: vi.fn(),
    toggleFullscreen: vi.fn(),
    testSe: vi.fn(),
  } as unknown as PlayerCommands & Record<"updateSettings" | "resetSettings" | "closeScreen" | "testSe", ReturnType<typeof vi.fn>>;
  const views: UIView[] = [];
  const tabs: SettingsTab[] = [];
  const captures: { action: string; index: number; apply: (b: string) => void }[] = [];
  let answer = true;
  const host: ConfigScreenHost = {
    commands,
    isInputEnabled: () => true,
    confirm: vi.fn(() => Promise.resolve(answer)),
    setView: (v) => views.push(v),
    initialTab: tab,
    onTabChange: (t) => tabs.push(t),
    beginCapture: (action, index, apply) => captures.push({ action, index, apply }),
  };
  const screen = createConfigScreen(settings, ["ja", "en", "fr"], host);
  document.body.appendChild(screen.element);
  const q = <T extends HTMLElement = HTMLElement>(sel: string) => screen.element.querySelector<T>(sel);
  const qa = (sel: string) => [...screen.element.querySelectorAll<HTMLElement>(sel)];
  return { screen, commands, views, tabs, captures, host, q, qa, setAnswer: (v: boolean) => (answer = v) };
}

describe("createConfigScreen", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    setUiLanguage("fr");
  });
  afterEach(() => setUiLanguage("fr"));

  describe("interrupteur « Flowchart : tout révéler » (FLOW-03)", () => {
    it("est dans la catégorie Confort, désactivé par défaut", () => {
      const { q } = setup(base, "comfort");
      const input = q<HTMLInputElement>('input[name="flowchartRevealAll"]');
      expect(input).not.toBeNull();
      expect(input!.type).toBe("checkbox");
      expect(input!.checked).toBe(false);
      expect(input!.closest(".mh-cfg-row")!.textContent).toContain("tout révéler");
    });

    it("reflète la valeur enregistrée", () => {
      const { q } = setup({ ...base, flowchartRevealAll: true }, "comfort");
      expect(q<HTMLInputElement>('input[name="flowchartRevealAll"]')!.checked).toBe(true);
    });

    it("envoie flowchartRevealAll seul à updateSettings, à chaque changement", () => {
      const { q, commands, views } = setup(base, "comfort");
      const input = q<HTMLInputElement>('input[name="flowchartRevealAll"]')!;
      input.click();
      expect(commands.updateSettings).toHaveBeenLastCalledWith({ flowchartRevealAll: true });
      input.click();
      expect(commands.updateSettings).toHaveBeenLastCalledWith({ flowchartRevealAll: false });
      expect(commands.updateSettings).toHaveBeenCalledTimes(2);
      // La vue tenue par l'UI suit : un re-rendu (langue, onglet) ne perd pas le choix.
      input.click();
      const last = views.at(-1) as Extract<UIView, { screen: "settings" }>;
      expect(last.settings.flowchartRevealAll).toBe(true);
    });

    it("est libellé dans les trois langues", () => {
      const labels = new Map<string, string>();
      for (const lang of ["fr", "en", "ja"] as const) {
        setUiLanguage(lang);
        document.body.innerHTML = "";
        labels.set(lang, setup(base, "comfort").q('input[name="flowchartRevealAll"]')!.closest(".mh-cfg-row")!.textContent ?? "");
      }
      expect(new Set(labels.values()).size).toBe(3);
      expect(labels.get("en")).toContain("reveal everything");
    });
  });

  describe("réglages conservés", () => {
    it("un slider envoie le groupe display complet", () => {
      const { q, commands } = setup(base, "system");
      const input = q<HTMLInputElement>('input[name="fontScale"]')!;
      input.value = "1.5";
      input.dispatchEvent(new Event("input"));
      expect(commands.updateSettings).toHaveBeenCalledWith({ display: { ...base.display, fontScale: 1.5 } });
    });

    it("un choix segmenté applique l'option, marque aria-pressed et n'en garde qu'une", () => {
      const { q, qa, commands } = setup(base, "shortcuts");
      const pressed = () => qa('button[name="mouseMode"]').map((b) => b.getAttribute("aria-pressed"));
      expect(pressed()).toEqual(["true", "false"]);
      q('button[name="mouseMode"][data-value="hideThenMenu"]')!.click();
      expect(commands.updateSettings).toHaveBeenCalledWith({ display: { ...base.display, mouseMode: "hideThenMenu" } });
      expect(pressed()).toEqual(["false", "true"]);
      expect(q('button[name="mouseMode"][data-value="hideThenMenu"]')!.classList.contains("active")).toBe(true);
    });

    it("n'a pas de réglage de fenêtre ou de plein écran (jeu dans le navigateur)", () => {
      const { qa } = setup();
      expect(qa('[name="fullscreenMode"], [name="windowSize"], .mh-ui-fullscreen')).toEqual([]);
    });

    it("les curseurs du fondu changent la durée et l'opacité", () => {
      const { q, commands } = setup();
      const duration = q<HTMLInputElement>('input[name="readFadeDuration"]')!;
      expect([duration.value, duration.max, duration.step]).toEqual(["1500", "3000", "100"]);
      duration.value = "1600";
      duration.dispatchEvent(new Event("input"));
      expect(commands.updateSettings).toHaveBeenLastCalledWith({ display: { ...base.display, readFadeDuration: 1600 } });
      expect(duration.closest(".mh-cfg-row")!.textContent).toContain("1600 ms");
      const opacity = q<HTMLInputElement>('input[name="readFadeOpacity"]')!;
      expect(opacity.value).toBe("40");
      opacity.value = "41";
      opacity.dispatchEvent(new Event("input"));
      expect(commands.updateSettings).toHaveBeenLastCalledWith({
        display: { ...base.display, readFadeDuration: 1600, readFadeOpacity: 0.41 },
      });
    });

    it("une seule famille de commandes : ni radio, ni liste, ni compteur", () => {
      for (const tab of SETTINGS_TABS) {
        document.body.innerHTML = "";
        expect(setup(base, tab).qa('input[type="radio"], select, [role="spinbutton"]')).toEqual([]);
      }
    });

    it("la catégorie Son garde ses volumes et le bouton de test", () => {
      const { q, commands } = setup(base, "sound");
      const bgm = q<HTMLInputElement>('input[name="bgm"]')!;
      bgm.value = "50";
      bgm.dispatchEvent(new Event("input"));
      expect(commands.updateSettings).toHaveBeenCalledWith({ audio: { ...base.audio, bgm: 0.5 } });
      q(".mh-ui-test-se")!.click();
      expect(commands.testSe).toHaveBeenCalled();
    });

    it("la catégorie Confort règle les effets par interrupteurs", () => {
      const { q, commands } = setup(base, "comfort");
      q<HTMLInputElement>('input[name="instantEffects"]')!.click();
      expect(commands.updateSettings).toHaveBeenLastCalledWith({ display: { ...base.display, instantEffects: true } });
      expect(q('input[name="reduceMotion"][role="switch"]')).not.toBeNull();
    });

    it("la langue est dans Texte, le saut du texte non lu dans Vitesse et auto", () => {
      const text = setup();
      expect(text.qa('button[name="language"]').map((b) => b.dataset.value)).toEqual(["ja", "en", "fr"]);
      text.q('button[name="language"][data-value="en"]')!.click();
      expect(text.commands.updateSettings).toHaveBeenCalledWith({ language: "en" });
      document.body.innerHTML = "";
      const speed = setup(base, "message");
      speed.q<HTMLInputElement>('input[name="skipUnread"]')!.click();
      expect(speed.commands.updateSettings).toHaveBeenCalledWith({ skipUnread: true });
    });

    it("l'aperçu suit la taille du texte et le voile, et n'apparaît que dans Vitesse et auto", () => {
      const { q } = setup();
      const input = q<HTMLInputElement>('input[name="fontScale"]')!;
      input.value = "1.5";
      input.dispatchEvent(new Event("input"));
      expect(q(".mh-cfg-preview")!.style.getPropertyValue("--mh-cfg-scale")).toBe("1.5");
      expect(q(".mh-cfg-preview")!.hidden).toBe(true);
      q('[data-tab="message"]')!.click();
      expect(q(".mh-cfg-preview")!.hidden).toBe(false);
    });

    it("l'onglet Raccourcis : affiche uniquement les raccourcis navigateur, clavier visuel et capture", () => {
      const { q, qa, captures, commands } = setup(base, "shortcuts");
      expect(qa(".mh-ui-key")).toHaveLength(26);
      expect(q('[data-action="quit"]')).toBeNull();
      expect(q(".mh-kbd")).not.toBeNull();
      expect(q('.mh-kbd-key.is-bound[data-key="s"]')).not.toBeNull();
      q('[data-action="saveMenu"][data-index="0"]')!.click();
      expect(captures).toHaveLength(1);
      captures[0]!.apply("x");
      expect(commands.updateSettings).toHaveBeenCalledWith({ shortcuts: { ...base.shortcuts, saveMenu: ["x", "F2"] } });
      expect(q('[data-action="saveMenu"][data-index="0"]')).toBe(document.activeElement);
    });
  });

  describe("réglages par défaut", () => {
    it("demande confirmation (Non par défaut) avant de réinitialiser", async () => {
      const { q, commands, host, setAnswer } = setup();
      setAnswer(false);
      q(".mh-ui-reset")!.click();
      await Promise.resolve();
      expect(host.confirm).toHaveBeenCalledTimes(1);
      expect(commands.resetSettings).not.toHaveBeenCalled();
      setAnswer(true);
      q(".mh-ui-reset")!.click();
      await vi.waitFor(() => expect(commands.resetSettings).toHaveBeenCalledTimes(1));
    });
  });

  describe("onglets et clavier", () => {
    it("role=tablist, un onglet sélectionné, tabindex itinérant, panneau étiqueté", () => {
      const { q, qa } = setup(base, "message");
      expect(q('[role="tablist"]')).not.toBeNull();
      const tabs = qa('[role="tab"]');
      expect(tabs.map((t) => t.dataset.tab)).toEqual([...SETTINGS_TABS]);
      expect(tabs.map((t) => t.getAttribute("aria-selected"))).toEqual(["false", "true", "false", "false", "false"]);
      expect(tabs.map((t) => t.tabIndex)).toEqual([-1, 0, -1, -1, -1]);
      const panel = q('[role="tabpanel"]')!;
      expect(panel.getAttribute("aria-labelledby")).toBe(tabs[1]!.id);
    });

    it("le focus initial va sur l'onglet actif", () => {
      const { screen, q } = setup(base, "sound");
      screen.focusActiveTab();
      expect(document.activeElement).toBe(q('[data-tab="sound"]'));
    });

    it("↑ ↓ Début Fin changent de catégorie sans perdre le focus, avec rappel ; → entre dans le panneau", () => {
      const { q, tabs } = setup();
      const press = (key: string) =>
        document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      q('[data-tab="system"]')!.focus();
      press("ArrowDown");
      expect(q('[data-tab="message"]')!.getAttribute("aria-selected")).toBe("true");
      expect(document.activeElement).toBe(q('[data-tab="message"]'));
      expect(q('input[name="textSpeedUnread"]')).not.toBeNull();
      press("End");
      expect(document.activeElement).toBe(q('[data-tab="comfort"]'));
      press("ArrowDown"); // boucle
      expect(document.activeElement).toBe(q('[data-tab="system"]'));
      press("ArrowUp");
      expect(document.activeElement).toBe(q('[data-tab="comfort"]'));
      press("Home");
      expect(document.activeElement).toBe(q('[data-tab="system"]'));
      expect(tabs).toEqual(["message", "comfort", "system", "comfort", "system"]);
      press("ArrowRight");
      expect(document.activeElement).toBe(q('input[name="fontScale"]'));
    });

    it("choix segmenté : un arrêt clavier, → change la valeur, ← au premier choix revient à la catégorie", () => {
      const { q, commands } = setup(base, "shortcuts");
      const first = q<HTMLButtonElement>('button[name="mouseMode"][data-value="menu"]')!;
      const second = q<HTMLButtonElement>('button[name="mouseMode"][data-value="hideThenMenu"]')!;
      expect([first.tabIndex, second.tabIndex]).toEqual([0, -1]);
      const press = (key: string) =>
        document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      first.focus();
      press("ArrowRight");
      expect(document.activeElement).toBe(second);
      expect(commands.updateSettings).toHaveBeenLastCalledWith({ display: { ...base.display, mouseMode: "hideThenMenu" } });
      expect([first.tabIndex, second.tabIndex]).toEqual([-1, 0]);
      press("ArrowLeft");
      press("ArrowLeft");
      expect(document.activeElement).toBe(q('[data-tab="shortcuts"]'));
    });

    it("« Retour » rappelle la touche Échap", () => {
      const { q, commands } = setup();
      expect(q(".mh-cfg-kbd")!.textContent).toBe("Échap");
      q(".mh-cfg-back")!.click();
      expect(commands.closeScreen).toHaveBeenCalled();
    });

    it("n'affiche pas de doublon japonais sous les titres", () => {
      const { qa } = setup();
      expect(qa(".mh-cfg-title-deco, .mh-cfg-heading")).toEqual([]);
    });

    it("chaque panneau est un groupe nommé par son libellé (fieldset + legend)", () => {
      const { qa } = setup();
      const panels = qa("fieldset.mh-cfg-panel");
      expect(panels.length).toBeGreaterThanOrEqual(2);
      for (const p of panels) expect(p.querySelector(":scope > legend")!.textContent).not.toBe("");
    });
  });

  it("ne contient aucun libellé en dur (accentué ou japonais) dans config-screen.ts", () => {
    const source = readFileSync(resolve(__dirname, "../../../src/ui/config-screen.ts"), "utf8");
    const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    const literals = [...code.matchAll(/"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g)].map((m) => m[1] ?? m[2] ?? "");
    expect(literals.filter((s) => /[À-ÿŒœ぀-ヿ一-鿿]/.test(s))).toEqual([]);
  });
});
