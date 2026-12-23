import { bindArrowNavigation } from "./arrow-nav.js";
import { BROWSER_SHORTCUT_DEFINITIONS, cloneShortcuts, formatBinding, type ShortcutAction } from "@/core/shortcuts.js";
import type { ConfirmOptions, GameLanguage, GameSettings, PlayerCommands, UIView } from "@/ui/types.js";
import { LANGUAGE_NAMES, t, uiLocale } from "@/ui/i18n.js";
import { isApplePlatform, keyboardLayout, onKeyboardLayout } from "@/ui/keyboard-layout.js";
import "./config-screen.css";

/**
 * Écran « Réglages » (HUD-09, #200), refondu en « Catégories à gauche » (docs/PLAN_REFONTE_UI.md, Réglages A) :
 * une colonne de catégories, un panneau de réglages, un aperçu du texte en bas. Trois commandes seulement :
 * interrupteur, choix segmenté et curseur.
 *
 * Module autonome : il ne connaît pas `DomUIManager`, seulement l'interface `ConfigScreenHost`. Le modèle de
 * réglages ne change pas (`GameSettings`, migration dans `settings-store.ts`) : chaque contrôle envoie le même
 * `updateSettings` qu'avant, sauvegarde automatique à chaque changement. Habillage en CSS pur, aucun asset.
 */

/** Identifiants conservés de l'ancien écran : texte, vitesse et auto, son, commandes, confort. */
export type SettingsTab = "system" | "message" | "sound" | "shortcuts" | "comfort";

export const SETTINGS_TABS: readonly SettingsTab[] = ["system", "message", "sound", "shortcuts", "comfort"];

export interface ConfigScreenHost {
  readonly commands: PlayerCommands;
  /** Faux pendant un chargement : les contrôles ne font rien. */
  isInputEnabled(): boolean;
  confirm(message: string, options?: ConfirmOptions): Promise<boolean>;
  /** Tient la vue courante à jour (re-rendu après un changement de langue, par exemple). */
  setView(view: UIView): void;
  /** Onglet à ouvrir, et rappel quand le joueur en change (conservé d'un rendu à l'autre). */
  readonly initialTab: SettingsTab;
  /** Des voix sont installées : affiche leur volume. */
  readonly hasVoices?: boolean;
  onTabChange(tab: SettingsTab): void;
  /** Démarre la capture d'une touche (le gestionnaire clavier de l'UI la reçoit). */
  beginCapture(action: ShortcutAction, index: number, apply: (binding: string) => void): void;
}

export interface ConfigScreen {
  readonly element: HTMLElement;
  /** Donne le focus à l'onglet actif (à appeler une fois l'écran dans le DOM). */
  focusActiveTab(): void;
}

type El = HTMLElement;

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
}

let nextScreenId = 0;

/** Les durées de fondu se règlent au dixième de seconde. */
const FADE_STEP_MS = 100;

export function createConfigScreen(
  settings: Readonly<GameSettings>,
  availableLanguages: readonly GameLanguage[],
  host: ConfigScreenHost,
): ConfigScreen {
  const screenId = ++nextScreenId;
  const { commands } = host;

  // Copies locales : `Partial<GameSettings>` est superficiel, on renvoie les groupes entiers.
  const display = { ...settings.display };
  const audio = { ...settings.audio };
  const shortcuts = cloneShortcuts(settings.shortcuts);
  let language = settings.language;
  let skipUnread = settings.skipUnread;
  let revealAll = settings.flowchartRevealAll;
  let tab: SettingsTab = host.initialTab;

  const updateView = (): void => {
    host.setView({
      screen: "settings",
      settings: {
        ...settings,
        display: { ...display },
        audio: { ...audio },
        shortcuts: cloneShortcuts(shortcuts),
        language,
        skipUnread,
        flowchartRevealAll: revealAll,
      },
      availableLanguages,
    });
  };
  const pushDisplay = (): void => {
    updateView();
    applyPreview();
    commands.updateSettings({ display: { ...display } });
  };
  const pushAudio = (): void => {
    updateView();
    commands.updateSettings({ audio: { ...audio } });
  };
  const pushShortcuts = (): void => {
    updateView();
    commands.updateSettings({ shortcuts: cloneShortcuts(shortcuts) });
  };

  const reducedMotion = (): boolean =>
    typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // ── Cadre ──

  const root = h("section", "mh-cfg");
  // Écran superposé plein cadre (#211) : dialogue modal nommé par son titre.
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-modal", "true");
  root.setAttribute("aria-label", t("config.title"));

  const header = h("header", "mh-cfg-header");
  const title = h("h2", "mh-cfg-title", t("config.title"));
  header.append(title);

  const tabs = h("nav", "mh-cfg-tabs");
  tabs.setAttribute("role", "tablist");
  tabs.setAttribute("aria-label", t("config.tabsLabel"));
  tabs.setAttribute("aria-orientation", "vertical");
  const tabLabels: Record<SettingsTab, string> = {
    system: t("config.tab.system"),
    message: t("config.tab.message"),
    sound: t("config.tab.sound"),
    shortcuts: t("config.tab.shortcuts"),
    comfort: t("config.tab.comfort"),
  };
  const body = h("div", "mh-cfg-body");
  body.setAttribute("role", "tabpanel");

  const tabButtons = new Map<SettingsTab, HTMLButtonElement>();
  for (const id of SETTINGS_TABS) {
    const b = h("button", "mh-ui-tab mh-cfg-tab", tabLabels[id]);
    b.type = "button";
    b.id = `mh-cfg-${screenId}-tab-${id}`;
    b.dataset.tab = id;
    b.setAttribute("role", "tab");
    b.addEventListener("click", () => {
      if (host.isInputEnabled()) selectTab(id);
    });
    tabButtons.set(id, b);
    tabs.appendChild(b);
  }
  // Clavier : ↑ ↓ Début Fin changent de catégorie, → entre dans le panneau. En portrait, la liste est
  // horizontale : ← → changent de catégorie et ↓ entre dans le panneau.
  tabs.addEventListener("keydown", (e) => {
    const portrait = typeof window.matchMedia === "function" && window.matchMedia("(orientation: portrait)").matches;
    const focused = (e.target as HTMLElement).dataset.tab as SettingsTab | undefined;
    const index = SETTINGS_TABS.indexOf(focused ?? tab);
    const count = SETTINGS_TABS.length;
    let next = -1;
    let enter = false;
    if (e.key === (portrait ? "ArrowRight" : "ArrowDown")) next = (index + 1) % count;
    else if (e.key === (portrait ? "ArrowLeft" : "ArrowUp")) next = (index + count - 1) % count;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = count - 1;
    else if (e.key === (portrait ? "ArrowDown" : "ArrowRight")) enter = true;
    else if (e.key !== (portrait ? "ArrowUp" : "ArrowLeft")) return;
    e.preventDefault();
    e.stopPropagation();
    if (!host.isInputEnabled()) return;
    if (enter) {
      if (focused) selectTab(focused);
      body.querySelector<HTMLElement>("button:not([tabindex='-1']), input")?.focus();
    } else if (next >= 0) {
      selectTab(SETTINGS_TABS[next]!);
      tabButtons.get(tab)?.focus();
    }
  });

  // ← depuis un interrupteur ou le bouton de test ramène à la catégorie.
  body.addEventListener("keydown", (e) => {
    const target = e.target as HTMLElement;
    if (e.key !== "ArrowLeft" || !target.matches(".mh-cfg-switch, .mh-cfg-button")) return;
    e.preventDefault();
    e.stopPropagation();
    tabButtons.get(tab)?.focus();
  });

  const footer = h("footer", "mh-cfg-footer");
  const back = h("button", "mh-ui-back mh-cfg-back", t("common.back"));
  back.type = "button";
  back.addEventListener("click", () => {
    if (host.isInputEnabled()) commands.closeScreen();
  });
  const reset = h("button", "mh-ui-reset mh-cfg-reset", t("config.reset"));
  reset.type = "button";
  reset.addEventListener("click", () => {
    if (!host.isInputEnabled()) return;
    // Action destructrice : « Non » est présélectionné.
    void host.confirm(t("config.resetConfirm")).then((ok) => {
      if (ok && host.isInputEnabled()) commands.resetSettings();
    });
  });
  footer.append(reset, back, h("kbd", "mh-cfg-kbd", t("config.escapeKey")));

  // ── Aperçu : le texte tel qu'il sera lu ; un clic (ou Entrée) rejoue le fondu du texte déjà lu. ──

  const preview = h("div", "mh-cfg-preview");
  preview.tabIndex = 0;
  preview.setAttribute("role", "group");
  preview.setAttribute("aria-label", t("config.preview.label"));
  preview.title = t("config.preview.hint");
  const previewRead = h("p", "mh-cfg-preview-line mh-cfg-preview-read", t("config.preview.read"));
  const currentText = t("config.preview.current");
  const typed = h("span", "");
  const pending = h("span", "", "");
  pending.style.visibility = "hidden"; // réserve la place : la ligne ne bouge pas pendant la frappe
  typed.textContent = currentText;
  const previewCurrent = h("p", "mh-cfg-preview-line");
  previewCurrent.append(typed, pending);
  preview.append(previewRead, previewCurrent);
  // Frappe de la ligne en cours à la vitesse réglée (ms par caractère), comme en jeu.
  let typing: ReturnType<typeof setInterval> | undefined;
  let typingSpeed = display.instantUnreadPage ? 0 : display.textSpeedUnread;
  function typePreview(speed: number): void {
    typingSpeed = speed;
    clearInterval(typing);
    const chars = [...currentText];
    const start = Date.now();
    const show = (): void => {
      const count = speed > 0 ? Math.min(chars.length, Math.floor((Date.now() - start) / speed)) : chars.length;
      typed.textContent = chars.slice(0, count).join("");
      pending.textContent = chars.slice(count).join("");
      if (count >= chars.length) clearInterval(typing);
    };
    if (speed > 0) typing = setInterval(show, Math.max(16, speed));
    show();
  }
  const readOpacity = (): number => (display.readFade ? display.readFadeOpacity : 1);
  function applyPreview(): void {
    preview.style.setProperty("--mh-cfg-scale", String(display.fontScale));
    preview.style.setProperty("--mh-cfg-veil", String(display.textboxOpacity));
    preview.style.fontFamily = display.fontFamily;
    previewRead.style.transition = "none";
    previewRead.style.opacity = String(readOpacity());
  }
  const replay = (): void => {
    if (reducedMotion()) return applyPreview();
    previewRead.style.transition = "none";
    previewRead.style.opacity = "1";
    void previewRead.offsetWidth; // fige l'état de départ avant d'animer
    previewRead.style.transition = `opacity ${display.readFadeDuration}ms linear`;
    previewRead.style.opacity = String(readOpacity());
  };
  preview.addEventListener("click", () => {
    replay();
    typePreview(typingSpeed);
  });
  preview.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      e.stopPropagation();
      replay();
      typePreview(typingSpeed);
    }
  });
  applyPreview();

  const main = h("div", "mh-cfg-main");
  main.append(body, preview);
  root.append(header, tabs, main, footer);
  // La disposition réelle arrive après coup (`getLayoutMap`, ou première frappe) : redessiner.
  const unsubscribeLayout = onKeyboardLayout(() => {
    if (!root.isConnected) return unsubscribeLayout();
    if (tab === "shortcuts") renderTab();
  });
  bindArrowNavigation(root, () => host.isInputEnabled());

  function selectTab(id: SettingsTab): void {
    if (tab === id) return;
    tab = id;
    host.onTabChange(id);
    updateView();
    renderTab();
    for (const column of body.children) column.classList.add("mh-cfg-reveal");
  }

  // ── Constructeurs de contrôles ──

  const guard = (fn: () => void) => (): void => {
    if (host.isInputEnabled()) fn();
  };

  /** Groupe de réglages : le titre est la `legend` d'un `fieldset`. */
  const panel = (parent: El, label: string, cls = ""): El => {
    const f = h("fieldset", `mh-cfg-panel ${cls}`.trim());
    f.appendChild(h("legend", "mh-cfg-legend", label));
    const inner = h("div", "mh-cfg-panel-body");
    f.appendChild(inner);
    parent.appendChild(f);
    return inner;
  };

  const row = (parent: El, label: string, cls = ""): El => {
    const r = h("div", `mh-cfg-row ${cls}`.trim());
    r.appendChild(h("span", "mh-cfg-label", label));
    parent.appendChild(r);
    return r;
  };

  /** Choix segmenté : un seul arrêt clavier, ← → changent la valeur. */
  const segmented = <T extends string>(
    parent: El,
    label: string,
    name: string,
    options: readonly { value: T; label: string }[],
    value: T,
    onChange: (v: T) => void,
  ): void => {
    const r = row(parent, label);
    const group = h("div", "mh-cfg-segments");
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", label);
    const buttons: HTMLButtonElement[] = [];
    const mark = (selected: string): void => {
      const stop = buttons.find((b) => b.dataset.value === selected) ?? buttons[0];
      for (const b of buttons) {
        const on = b.dataset.value === selected;
        b.classList.toggle("active", on);
        b.setAttribute("aria-pressed", String(on));
        b.tabIndex = b === stop ? 0 : -1;
      }
    };
    for (const option of options) {
      const b = h("button", "mh-cfg-segment", option.label);
      b.type = "button";
      b.name = name;
      b.dataset.value = option.value;
      b.addEventListener(
        "click",
        guard(() => {
          mark(option.value);
          onChange(option.value);
        }),
      );
      buttons.push(b);
      group.appendChild(b);
    }
    group.addEventListener("keydown", (e) => {
      if ((e.key !== "ArrowLeft" && e.key !== "ArrowRight") || e.altKey || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      e.stopPropagation();
      const left = e.key === "ArrowLeft";
      const next = buttons[buttons.indexOf(e.target as HTMLButtonElement) + (left ? -1 : 1)];
      if (next) {
        next.focus();
        next.click();
      } else if (left) tabButtons.get(tab)?.focus();
    });
    mark(value);
    r.appendChild(group);
  };

  /** Interrupteur (case native). */
  const check = (parent: El, label: string, name: string, value: boolean, onChange: (v: boolean) => void): void => {
    const r = h("label", "mh-cfg-row mh-cfg-row-check");
    const input = h("input", "mh-cfg-switch");
    input.type = "checkbox";
    input.name = name;
    input.checked = value;
    input.setAttribute("role", "switch");
    input.addEventListener("change", guard(() => onChange(input.checked)));
    r.append(h("span", "mh-cfg-label", label), input);
    parent.appendChild(r);
  };

  /** Curseur, sa valeur à droite ; `--mh-cfg-p` remplit la piste. */
  const slider = (
    parent: El,
    label: string,
    name: string,
    min: number,
    max: number,
    step: number,
    value: number,
    onInput: (v: number) => void,
    format: (v: number) => string,
  ): void => {
    const r = row(parent, label, "mh-cfg-row-slider");
    const output = h("span", "mh-cfg-value", format(value));
    const input = h("input");
    input.type = "range";
    input.name = name;
    input.setAttribute("aria-label", label);
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(value);
    const fill = (): void => input.style.setProperty("--mh-cfg-p", `${((Number(input.value) - min) / (max - min)) * 100}%`);
    const show = (v: number): void => {
      output.textContent = format(v);
      input.setAttribute("aria-valuetext", format(v));
      fill();
    };
    show(Number(input.value));
    input.addEventListener("input", () => {
      if (!host.isInputEnabled()) return;
      const v = Number(input.value);
      show(v);
      onInput(v);
    });
    const track = h("div", "mh-cfg-range");
    track.append(input, output);
    r.appendChild(track);
  };

  const keyRow = (parent: El, id: ShortcutAction, label: string, onChanged: () => void): void => {
    const r = h("div", "mh-cfg-keyrow");
    r.appendChild(h("span", "mh-cfg-label", label));
    const keys = h("div", "mh-cfg-keys");
    for (let index = 0; index < 2; index++) {
      const bound = shortcuts[id][index] ?? "";
      const b = h("button", bound ? "mh-ui-key mh-cfg-key" : "mh-ui-key mh-cfg-key is-empty", formatBinding(bound));
      b.type = "button";
      b.dataset.action = id;
      b.dataset.index = String(index);
      b.addEventListener(
        "click",
        guard(() => {
          host.beginCapture(id, index, (binding) => {
            shortcuts[id][index] = binding;
            pushShortcuts();
            onChanged();
          });
          b.textContent = t("config.shortcuts.capturing");
          b.classList.remove("is-empty");
          b.classList.add("capturing");
        }),
      );
      keys.appendChild(b);
    }
    r.appendChild(keys);
    parent.appendChild(r);
  };

  const fmtMs = (v: number): string => t("config.unit.ms", { value: v });
  const fmtPercent = (v: number): string => t("config.unit.percent", { value: v });
  const fmtMsPerChar = (v: number): string => t("config.unit.msPerChar", { value: v });

  // ── Contenu des catégories ──

  /** Texte : boîte, police, langue, apparition. */
  function renderSystem(col: El): void {
    const layout = panel(col, t("config.box.section"));
    slider(layout, t("config.box.fontScale"), "fontScale", 0.5, 2, 0.1, display.fontScale, (v) => {
      display.fontScale = v;
      pushDisplay();
    }, (v) => t("config.unit.times", { value: v.toFixed(1) }));
    slider(layout, t("config.box.opacity"), "textboxOpacity", 0, 1, 0.05, display.textboxOpacity, (v) => {
      display.textboxOpacity = v;
      pushDisplay();
    }, (v) => fmtPercent(Math.round(v * 100)));
    segmented(layout, t("config.font.family"), "fontFamily", [
      { value: "", label: t("config.font.default") },
      { value: '"Hiragino Mincho ProN", "Yu Mincho", "Noto Serif JP", serif', label: t("config.font.serifJa") },
      { value: '"Noto Sans JP", "Hiragino Sans", sans-serif', label: t("config.font.sansSerif") },
      { value: "monospace", label: t("config.font.monospace") },
    ], display.fontFamily, (v) => {
      display.fontFamily = v;
      pushDisplay();
    });
    segmented(
      layout,
      t("config.language.label"),
      "language",
      availableLanguages.map((value) => ({ value, label: LANGUAGE_NAMES[value] })),
      language,
      (v) => {
        language = v;
        updateView();
        commands.updateSettings({ language: v });
      },
    );

    const text = panel(col, t("config.textFx.section"));
    check(text, t("config.textFx.display"), "textAnimation", display.textAnimation === "fade", (v) => {
      display.textAnimation = v ? "fade" : "none";
      pushDisplay();
    });
    check(text, t("config.textFx.read"), "readFade", display.readFade, (v) => {
      display.readFade = v;
      pushDisplay();
      replay();
    });
    slider(text, t("config.textFx.fadeDuration"), "readFadeDuration", 0, 3000, FADE_STEP_MS, display.readFadeDuration, (v) => {
      display.readFadeDuration = v;
      pushDisplay();
      replay();
    }, fmtMs);
    slider(text, t("config.textFx.readOpacity"), "readFadeOpacity", 0, 100, 1, Math.round(display.readFadeOpacity * 100), (v) => {
      display.readFadeOpacity = v / 100;
      pushDisplay();
      replay();
    }, fmtPercent);
  }

  /** Vitesse et auto : affichage, lecture automatique, saut. */
  function renderMessage(col: El): void {
    const unread = panel(col, t("config.unread.section"));
    slider(unread, t("config.speed"), "textSpeedUnread", 0, 100, 1, display.textSpeedUnread, (v) => {
      display.textSpeedUnread = v;
      pushDisplay();
      typePreview(display.instantUnreadPage ? 0 : v);
    }, fmtMsPerChar);
    check(unread, t("config.wholePage"), "instantUnreadPage", display.instantUnreadPage, (v) => {
      display.instantUnreadPage = v;
      pushDisplay();
      typePreview(v ? 0 : display.textSpeedUnread);
    });

    const read = panel(col, t("config.read.section"));
    slider(read, t("config.speed"), "textSpeedRead", 0, 100, 1, display.textSpeedRead, (v) => {
      display.textSpeedRead = v;
      pushDisplay();
      typePreview(display.instantReadPage ? 0 : v);
    }, fmtMsPerChar);
    check(read, t("config.wholePage"), "instantReadPage", display.instantReadPage, (v) => {
      display.instantReadPage = v;
      pushDisplay();
      typePreview(v ? 0 : display.textSpeedRead);
    });

    const auto = panel(col, t("config.auto.section"));
    slider(auto, t("config.auto.pageDelay"), "autoPageDelay", 0, 6000, 100, display.autoPageDelay, (v) => {
      display.autoPageDelay = v;
      pushDisplay();
    }, fmtMs);
    slider(auto, t("config.auto.lineDelay"), "autoLineDelay", 0, 6000, 100, display.autoLineDelay, (v) => {
      display.autoLineDelay = v;
      pushDisplay();
    }, fmtMs);
    segmented(auto, t("config.auto.click"), "autoClick", [
      { value: "skip", label: t("config.auto.clickSkip") },
      { value: "cancel", label: t("config.auto.clickCancel") },
    ], display.autoClick, (v) => {
      display.autoClick = v;
      pushDisplay();
    });

    const skipping = panel(col, t("config.skip.section"));
    check(skipping, t("config.skip.autoSkipRead"), "autoSkipRead", display.autoSkipRead, (v) => {
      display.autoSkipRead = v;
      pushDisplay();
    });
    check(skipping, t("config.skip.confirm"), "autoSkipConfirm", display.autoSkipConfirm, (v) => {
      display.autoSkipConfirm = v;
      pushDisplay();
    });
    segmented(skipping, t("config.skip.scope"), "fastForwardScope", [
      { value: "all", label: t("config.skip.scopeAll") },
      { value: "read", label: t("config.skip.scopeRead") },
    ], display.fastForwardScope, (v) => {
      display.fastForwardScope = v;
      pushDisplay();
    });
    check(skipping, t("config.skip.skipUnread"), "skipUnread", skipUnread, (v) => {
      skipUnread = v;
      updateView();
      commands.updateSettings({ skipUnread: v });
    });
  }

  function renderSound(col: El): void {
    const volumeBlock = (
      title: string,
      volumeName: "bgm" | "se" | "system",
      muteName: "bgmMuted" | "seMuted" | "systemMuted",
      withTest: boolean,
    ): void => {
      const p = panel(col, title);
      slider(p, t("config.sound.volume"), volumeName, 0, 100, 5, Math.round(audio[volumeName] * 100), (v) => {
        audio[volumeName] = v / 100;
        pushAudio();
      }, fmtPercent);
      check(p, t("config.sound.mute"), muteName, audio[muteName], (v) => {
        audio[muteName] = v;
        pushAudio();
      });
      if (withTest) {
        const r = h("div", "mh-cfg-row mh-cfg-row-action");
        const b = h("button", "mh-cfg-button mh-ui-test-se", t("config.sound.test"));
        b.type = "button";
        b.addEventListener("click", guard(() => commands.testSe()));
        r.appendChild(b);
        p.appendChild(r);
      }
    };
    volumeBlock(t("config.sound.bgm"), "bgm", "bgmMuted", false);
    volumeBlock(t("config.sound.se"), "se", "seMuted", true);
    if (host.hasVoices) {
      const voice = panel(col, t("config.sound.voice"));
      slider(voice, t("config.sound.volume"), "voice", 0, 100, 5, Math.round(audio.voice * 100), (v) => {
        audio.voice = v / 100;
        pushAudio();
      }, fmtPercent);
    }
    volumeBlock(t("config.sound.system"), "system", "systemMuted", false);
  }

  /** Confort : effets, animations et flowchart. */
  function renderComfort(col: El): void {
    const effects = panel(col, t("config.effects.section"));
    const effect = (
      key:
        | "config.effects.instant"
        | "config.effects.stopAnimations"
        | "config.effects.clearText"
        | "config.effects.special"
        | "config.effects.reduceMotion",
      name: "instantEffects" | "stopAnimations" | "clearTextOnPageChange" | "specialEffects" | "reduceMotion",
    ): void => {
      check(effects, t(key), name, display[name], (v) => {
        display[name] = v;
        pushDisplay();
      });
    };
    effect("config.effects.instant", "instantEffects");
    effect("config.effects.stopAnimations", "stopAnimations");
    effect("config.effects.clearText", "clearTextOnPageChange");
    effect("config.effects.special", "specialEffects");
    // Réduction des animations de l'interface (#99) : accessibilité/choix joueur, en plus de l'OS.
    effect("config.effects.reduceMotion", "reduceMotion");

    const flow = panel(col, t("config.flowchart.section"));
    check(flow, t("config.flowchart.revealAll"), "flowchartRevealAll", revealAll, (v) => {
      revealAll = v;
      updateView();
      commands.updateSettings({ flowchartRevealAll: v });
    });
  }

  /** Commandes : souris, avance rapide, raccourcis. */
  function renderShortcuts(col: El): void {
    const mouse = panel(col, t("config.mouse.section"));
    segmented(mouse, t("config.mouse.rightClick"), "mouseMode", [
      { value: "menu", label: t("config.mouse.menu") },
      { value: "hideThenMenu", label: t("config.mouse.hideThenMenu") },
    ], display.mouseMode, (v) => {
      display.mouseMode = v;
      pushDisplay();
    });
    check(mouse, t("config.mouse.autoHideCursor"), "autoHideCursor", display.autoHideCursor, (v) => {
      display.autoHideCursor = v;
      pushDisplay();
    });
    segmented(mouse, t("config.skip.fastKey"), "fastForwardKey", [
      { value: "enter", label: t("config.skip.keyEnter") },
      { value: "shift", label: t("config.skip.keyShift") },
      { value: "ctrl", label: t("config.skip.keyCtrl") },
    ], display.fastForwardKey, (v) => {
      display.fastForwardKey = v;
      pushDisplay();
      // Le clavier dessiné reflète la touche choisie.
      renderTab(`[name="fastForwardKey"][data-value="${v}"]`);
    });

    const keys = panel(col, t("config.shortcuts.section"), "mh-cfg-panel-wide");
    keys.appendChild(h("p", "mh-cfg-hint", t("config.shortcuts.hint")));

    const layout = keyboardLayout();
    const mac = isApplePlatform();
    const french = uiLocale().toLowerCase().startsWith("fr");
    const word = (fr: string, other: string): string => (french ? fr : other);
    type KeyRole = "alpha" | "mod" | "space" | "arrow";
    type GridKeySpec = {
      code: string;
      label: string;
      col: number;
      colSpan: number;
      row: number;
      role?: KeyRole;
      homing?: boolean;
    };

    const rowOf = (row: number, startCol: number, keys: Array<[string, string, number?, KeyRole?, boolean?]>): GridKeySpec[] => {
      const out: GridKeySpec[] = [];
      let c = startCol;
      for (const [code, label, span = 4, role = "alpha", homing = false] of keys) {
        out.push({ code, label, col: c, colSpan: span, row, role, homing });
        c += span;
      }
      return out;
    };

    // Clavier compact 75 % (format 65 % + rangée F groupée par 4) : 16u = 64 quarts d'unité, 6 rangées décalées.
    // Les caractères viennent de la disposition détectée ; `code` est ce que les raccourcis enregistrent.
    const chars = (codes: readonly string[]): Array<[string, string]> =>
      codes.map((code) => {
        const char = layout.char(code);
        return [char, char.toUpperCase()];
      });
    const letters = (list: string): string[] => [...list].map((c) => `Key${c}`);
    const bottom: Array<[string, string, number?, KeyRole?, boolean?]> = mac
      ? [
          ["Fn", "fn", 4, "mod"],
          ["Control", "⌃", 4, "mod"],
          ["Alt", "⌥", 4, "mod"],
          ["Meta", "⌘", 5, "mod"],
          ["Space", word("Espace", "Space"), 25, "space"],
          ["Meta", "⌘", 5, "mod"],
          ["AltGraph", "⌥", 5, "mod"],
        ]
      : [
          ["Control", "Ctrl", 5, "mod"],
          ["Meta", "⊞", 5, "mod"],
          ["Alt", "Alt", 5, "mod"],
          ["Space", word("Espace", "Space"), 25, "space"],
          ["AltGraph", layout.family === "qwerty" ? "Alt" : "AltGr", 4, "mod"],
          ["Fn", "Fn", 4, "mod"],
          ["Control", "Ctrl", 4, "mod"],
        ];
    // La touche à gauche de Z n'existe que sur les claviers ISO (AZERTY, QWERTZ).
    const iso = layout.family !== "qwerty";
    const kbdKeys: GridKeySpec[] = [
      // Rangée 1 (F-row) : Esc (1u) + 0.5u + F1–F4 + 0.25u + F5–F8 + 0.25u + F9–F12 + 0.5u + Suppr (1.5u) = 64
      { code: "Escape", label: "Esc", col: 1, colSpan: 4, row: 1, role: "mod" },
      ...rowOf(1, 7, [["F1", "F1", 4, "mod"], ["F2", "F2", 4, "mod"], ["F3", "F3", 4, "mod"], ["F4", "F4", 4, "mod"]]),
      ...rowOf(1, 24, [["F5", "F5", 4, "alpha"], ["F6", "F6", 4, "alpha"], ["F7", "F7", 4, "alpha"], ["F8", "F8", 4, "alpha"]]),
      ...rowOf(1, 41, [["F9", "F9", 4, "mod"], ["F10", "F10", 4, "mod"], ["F11", "F11", 4, "mod"], ["F12", "F12", 4, "mod"]]),
      { code: "Delete", label: mac ? "⌦" : word("Suppr", "Del"), col: 59, colSpan: 6, row: 1, role: "mod" },
      // Rangée chiffres : 13 × 1u + ⌫ (2u) + ↖ (1u) = 64
      ...rowOf(3, 1, [
        ...chars(["Backquote"]),
        ...[..."1234567890"].map((d): [string, string] => [d, d]),
        ...chars(["Minus", "Equal"]),
        ["Backspace", "⌫", 8, "mod"],
        ["Home", "↖", 4, "mod"],
      ]),
      // Rangée haute : Tab 1.5u + 12 × 1u + 1.5u + Pg↑ 1u = 64
      ...rowOf(4, 1, [
        ["Tab", "⇥", 6, "mod"],
        ...chars([...letters("QWERTYUIOP"), "BracketLeft", "BracketRight"]),
        [layout.char("Backslash"), layout.char("Backslash").toUpperCase(), 6],
        ["PageUp", "Pg↑", 4, "mod"],
      ]),
      // Rangée de repos : Verr. maj 1.75u + 11 × 1u (repères F et J) + Entrée 2.25u + Pg↓ 1u = 64
      ...rowOf(5, 1, [
        ["CapsLock", "⇪", 7, "mod"],
        ...chars([...letters("ASDFGHJKL"), "Semicolon", "Quote"]).map(
          ([code, label], i): [string, string, number, KeyRole, boolean] => [code, label, 4, "alpha", i === 3 || i === 6],
        ),
        ["Enter", "↵", 9, "mod"],
        ["PageDown", "Pg↓", 4, "mod"],
      ]),
      // Rangée basse : Maj (2.25u, ou 1.25u + touche ISO) + 10 × 1u + Maj droit 1.75u + ↑ + Fin = 64
      ...rowOf(6, 1, [
        ["Shift", "⇧", iso ? 5 : 9, "mod"],
        ...chars([...(iso ? ["IntlBackslash"] : []), ...letters("ZXCVBNM"), "Comma", "Period", "Slash"]),
        ["Shift", mac ? "⇧" : word("Maj", "Shift"), 7, "mod"],
        ["ArrowUp", "↑", 4, "arrow"],
        ["End", word("Fin", "End"), 4, "mod"],
      ]),
      // Espace et flèches en T inversé
      ...rowOf(7, 1, [...bottom, ["ArrowLeft", "←", 4, "arrow"], ["ArrowDown", "↓", 4, "arrow"], ["ArrowRight", "→", 4, "arrow"]]),
    ];

    type KeyBindingInfo = {
      action?: ShortcutAction;
      shortLabel: string;
      fullLabel: string;
      kind: "bound" | "fixed";
    };
    const keyMap = new Map<string, KeyBindingInfo>();
    // Touches fixes du jeu dans le navigateur (avancer, retour arrière, avance rapide maintenue).
    keyMap.set("Space", { shortLabel: t("shortcut.short.advance"), fullLabel: t("config.shortcuts.fixed.advance"), kind: "fixed" });
    keyMap.set("Enter", { shortLabel: t("shortcut.short.advance"), fullLabel: t("config.shortcuts.fixed.advance"), kind: "fixed" });
    keyMap.set("ArrowLeft", { shortLabel: t("shortcut.short.rollback"), fullLabel: t("config.shortcuts.fixed.rollback"), kind: "fixed" });
    const fastKey = display.fastForwardKey === "ctrl" ? "Control" : display.fastForwardKey === "shift" ? "Shift" : null;
    if (fastKey) {
      keyMap.set(fastKey, { shortLabel: t("shortcut.short.fastForward"), fullLabel: t("config.shortcuts.fixed.fastForward"), kind: "fixed" });
    }
    if (display.fastForwardKey !== "ctrl") {
      keyMap.set("Control", { shortLabel: t("shortcut.short.fastForward"), fullLabel: t("config.shortcuts.fixed.fastForward"), kind: "fixed" });
    }

    // Raccourcis configurables effectifs dans le navigateur (prioritaires sur le clavier).
    type ShortKey = `shortcut.short.${Exclude<ShortcutAction, "quit">}`;
    for (const def of BROWSER_SHORTCUT_DEFINITIONS) {
      const actionId = def.id as Exclude<ShortcutAction, "quit">;
      const shortLabel = t(`shortcut.short.${actionId}` as ShortKey);
      const fullLabel = t(`shortcut.${def.id}`);
      for (const binding of shortcuts[def.id] ?? []) {
        if (!binding) continue;
        const baseKey = binding.split("+").pop() ?? "";
        if (!baseKey) continue;
        keyMap.set(baseKey, { action: def.id, shortLabel, fullLabel, kind: "bound" });
      }
    }

    const inspector = h("p", "mh-kbd-inspector", t("config.shortcuts.kbdHint"));
    const kbd = h("div", "mh-kbd");
    kbd.setAttribute("role", "group");
    kbd.setAttribute("aria-label", t("config.shortcuts.kbdLabel"));
    const plate = h("div", "mh-kbd-plate");
    kbd.appendChild(plate);
    const kbdElsByAction = new Map<ShortcutAction, HTMLElement[]>();
    const rowElsByAction = new Map<ShortcutAction, HTMLElement>();

    const highlightAction = (action: ShortcutAction | null, customText?: string): void => {
      for (const list of kbdElsByAction.values()) {
        for (const el of list) el.classList.remove("is-highlight");
      }
      for (const row of rowElsByAction.values()) row.classList.remove("is-highlight");
      if (action) {
        for (const el of kbdElsByAction.get(action) ?? []) el.classList.add("is-highlight");
        rowElsByAction.get(action)?.classList.add("is-highlight");
        const bound = (shortcuts[action] ?? []).filter(Boolean).map(formatBinding).join(" / ");
        inspector.textContent = bound ? `${bound} — ${t(`shortcut.${action}`)}` : t(`shortcut.${action}`);
      } else if (customText) {
        inspector.textContent = customText;
      } else {
        inspector.textContent = t("config.shortcuts.kbdHint");
      }
    };

    for (const spec of kbdKeys) {
      const info = keyMap.get(spec.code);
      const roleClass = spec.role && spec.role !== "alpha" ? ` is-${spec.role}` : "";
      const cap = h(info?.action ? "button" : "div", `mh-kbd-key${roleClass}`);
      if (cap instanceof HTMLButtonElement) cap.type = "button";
      cap.dataset.key = spec.code;
      if (spec.homing) cap.dataset.homing = "true";
      cap.style.gridColumn = `${spec.col} / span ${spec.colSpan}`;
      cap.style.gridRow = String(spec.row);

      const face = h("span", "mh-kbd-face");
      face.appendChild(h("span", "mh-kbd-cap", spec.label));
      if (info) {
        cap.classList.add(info.kind === "bound" ? "is-bound" : "is-fixed");
        face.appendChild(h("span", "mh-kbd-tag", info.shortLabel));
        cap.title = `${spec.label} — ${info.fullLabel}`;
        if (info.action) {
          const action = info.action;
          cap.dataset.kbdAction = action;
          kbdElsByAction.set(action, [...(kbdElsByAction.get(action) ?? []), cap]);
          cap.addEventListener("pointerenter", () => highlightAction(action));
          cap.addEventListener("focus", () => highlightAction(action));
          cap.addEventListener("click", () => {
            const btn = grid.querySelector<HTMLButtonElement>(`[data-action="${action}"][data-index="0"]`);
            btn?.click();
          });
        } else {
          cap.addEventListener("pointerenter", () => highlightAction(null, `${spec.label} — ${info.fullLabel}`));
        }
        cap.addEventListener("pointerleave", () => highlightAction(null));
        cap.addEventListener("blur", () => highlightAction(null));
      }
      cap.appendChild(face);
      plate.appendChild(cap);
    }

    const grid = h("div", "mh-cfg-keygrid");
    for (const definition of BROWSER_SHORTCUT_DEFINITIONS) {
      keyRow(grid, definition.id, t(`shortcut.${definition.id}`), () => renderTab(`[data-action="${definition.id}"]`));
      const lastRow = grid.lastElementChild as HTMLElement | null;
      if (lastRow) {
        rowElsByAction.set(definition.id, lastRow);
        lastRow.addEventListener("pointerenter", () => highlightAction(definition.id));
        lastRow.addEventListener("pointerleave", () => highlightAction(null));
      }
    }
    keys.append(kbd, inspector, grid);
  }

  /** Reconstruit le corps pour l'onglet courant ; `refocus` redonne le focus à un contrôle (après une capture). */
  function renderTab(refocus?: string): void {
    for (const [id, b] of tabButtons) {
      const on = id === tab;
      b.classList.toggle("active", on);
      b.setAttribute("aria-selected", String(on));
      b.tabIndex = on ? 0 : -1;
    }
    body.setAttribute("aria-labelledby", `mh-cfg-${screenId}-tab-${tab}`);
    body.dataset.panel = tab;
    const scroll = (body.firstElementChild as El | null)?.scrollTop ?? 0;
    const col = h("div", "mh-cfg-col");
    // Firefox met les zones défilantes dans l'ordre de tabulation : les contrôles suffisent.
    col.tabIndex = -1;
    const render = { system: renderSystem, message: renderMessage, sound: renderSound, shortcuts: renderShortcuts, comfort: renderComfort };
    render[tab](col);
    body.replaceChildren(col);
    preview.hidden = tab !== "message";
    if (tab === "message") typePreview(typingSpeed);
    root.dataset.category = tab;
    if (refocus) col.scrollTop = scroll;
    if (refocus) body.querySelector<HTMLElement>(refocus)?.focus();
  }

  renderTab();

  return {
    element: root,
    focusActiveTab: () => tabButtons.get(tab)?.focus({ preventScroll: true }),
  };
}
