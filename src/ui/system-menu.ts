import { formatBinding, isFunctionKey, type ShortcutAction } from "@/core/shortcuts.js";
import { t, uiLocale, type MessageKey } from "@/ui/i18n.js";
import { NIGHT_CLASS, NIGHT_VEIL_CLASS } from "@/ui/night.js";
import type { PauseInfo, PlayerCommands, PlayerStatus } from "@/ui/types.js";
import "./system-menu.css";

/**
 * Menu système plein cadre (clic droit), HUD-06 / #194 (docs/ANALYSE_HUD_ORIGINAL.md §2.5, écart E7 ;
 * docs/DESIGN.md §2.2, §4, §6, §7).
 *
 * Composant autonome : il ne connaît pas `DomUIManager`. Il reçoit les commandes du player et deux
 * rappels (confirmation de retour au titre, interrupteur d'entrées) et rend :
 * - un en-tête « SYSTÈME » (+ ligne japonaise décorative) ;
 * - une colonne de boutons construite depuis `SYSTEM_MENU_ENTRIES` ;
 * - « Back » en bas à droite.
 * Le voile bleu nuit (`mh-ui-night mh-ui-night-veil`) est posé sur le conteneur par `syncSystemMenuVeil`.
 */

/** Identifiants d'entrées, dans l'ordre d'affichage (docs/ANALYSE_HUD_ORIGINAL.md §2.5, sans `exitgame`). */
export type SystemMenuEntryId =
  | "save"
  | "load"
  | "config"
  | "auto"
  | "skip"
  | "backlog"
  | "flowchart"
  | "graphic"
  | "fullscreen"
  | "title";

/** Ce que les actions peuvent faire : commandes du player, état courant, confirmation du retour au titre. */
export interface SystemMenuContext {
  readonly commands: PlayerCommands;
  /** État courant du player (lu au moment du clic, pas au rendu). */
  readonly getStatus: () => Readonly<PlayerStatus>;
  /** Demande confirmation (Non par défaut) puis retourne au titre. */
  readonly confirmReturnToTitle: () => void;
}

export interface SystemMenuEntry {
  readonly id: SystemMenuEntryId;
  /** Clé de libellé sans paramètre (`systemMenu.entry.*`). */
  readonly labelKey: Extract<MessageKey, `systemMenu.entry.${string}`>;
  /** Verrouillée par `@lockquickmenu` (sauvegarde et chargement). */
  readonly lockedByQuickMenu?: boolean;
  /** Bascule : l'état courant (`aria-pressed`) vient de `PlayerStatus`. */
  readonly pressed?: (status: Readonly<PlayerStatus>) => boolean;
  readonly run: (ctx: SystemMenuContext) => void;
}

/** Ferme le menu puis exécute l'action : le jeu reprend avec le nouveau mode ou le texte masqué. */
function thenResume(ctx: SystemMenuContext, action: () => void): void {
  action();
  ctx.commands.closeScreen();
}

/**
 * Entrées du menu, dans l'ordre. Insérer ou retirer une entrée = une ligne ici (plus son libellé dans
 * le dictionnaire). `exitgame` n'existe pas (décision 3 du propriétaire) ; `flowchart` ouvre l'écran
 * intégré (FLOW-05/06/07, branchement FLOW-08 / #207), entre `backlog` et `graphic`.
 */
export const SYSTEM_MENU_ENTRIES: readonly SystemMenuEntry[] = [
  { id: "save", labelKey: "systemMenu.entry.save", lockedByQuickMenu: true, run: (c) => c.commands.openScreen("save") },
  { id: "load", labelKey: "systemMenu.entry.load", lockedByQuickMenu: true, run: (c) => c.commands.openScreen("load") },
  { id: "backlog", labelKey: "systemMenu.entry.backlog", run: (c) => c.commands.openScreen("backlog") },
  { id: "flowchart", labelKey: "systemMenu.entry.flowchart", run: (c) => c.commands.openScreen("flowchart") },
  { id: "config", labelKey: "systemMenu.entry.config", run: (c) => c.commands.openScreen("settings") },
  {
    id: "auto",
    labelKey: "systemMenu.entry.auto",
    pressed: (s) => s.mode === "auto",
    run: (c) => thenResume(c, () => c.commands.setMode(c.getStatus().mode === "auto" ? "normal" : "auto")),
  },
  {
    id: "skip",
    labelKey: "systemMenu.entry.skip",
    pressed: (s) => s.mode === "skip",
    run: (c) => thenResume(c, () => c.commands.setMode(c.getStatus().mode === "skip" ? "normal" : "skip")),
  },
  { id: "graphic", labelKey: "systemMenu.entry.graphic", run: (c) => thenResume(c, () => c.commands.toggleUserHide()) },
  {
    id: "fullscreen",
    labelKey: "systemMenu.entry.fullscreen",
    pressed: () => typeof document !== "undefined" && Boolean(document.fullscreenElement),
    run: (c) => c.commands.toggleFullscreen(),
  },
  { id: "title", labelKey: "systemMenu.entry.title", run: (c) => c.confirmReturnToTitle() },
];

const MENU_KEYS: Record<SystemMenuEntryId | "resume" | "back", ShortcutAction> = {
  resume: "menu", back: "menu", save: "saveMenu", load: "loadMenu", backlog: "history",
  config: "options", auto: "auto", skip: "advanceRead", graphic: "hideText",
  fullscreen: "fullscreen", flowchart: "flowchart", title: "returnTitle",
};

const SELECTOR_BUTTONS = "button:not(:disabled)";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Pictogrammes des actions secondaires (traits, `currentColor`). */
const ICONS: Partial<Record<SystemMenuEntryId, string>> = {
  flowchart: "M4 4h6v5H4zM14 15h6v5h-6zM7 9v8.5h7",
  config: "M4 7h9M17 7h3M4 17h3M11 17h9M15 4.8v4.4M9 14.8v4.4",
  auto: "M8 5l11 7-11 7z",
  skip: "M4 6l8 6-8 6zM13 6l8 6-8 6z",
  graphic: "M3 12c4-7 14-7 18 0-4 7-14 7-18 0zM4 4l16 16",
  fullscreen: "M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5",
  title: "M4 11l8-7 8 7M6 10v10h12V10",
};
const BACK_ICON = "M15 5l-7 7 7 7";

function icon(path: string): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("class", "mh-sysmenu-icon");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const line = document.createElementNS(ns, "path");
  line.setAttribute("d", path);
  svg.appendChild(line);
  return svg;
}

/** Entrées affichées en grand ; les autres vont dans la grille secondaire, « title » en pied d'écran. */
const PRIMARY: ReadonlySet<SystemMenuEntryId> = new Set(["save", "load", "backlog"]);

/** Image d'interface du fond (clé du manifeste). */
export const PAUSE_ASSET_KEYS: readonly string[] = ["c_background"];

export type PauseSummary = PauseInfo & { readonly label: string };

/** Durée du fondu du texte avant le dézoom (même valeur dans la feuille de style). */
const TEXT_FADE_MS = 150;

/** Fiche de gauche : la scène (qui dézoome depuis le plein cadre), le chapitre, la dernière page. */
function renderSummary(root: HTMLElement, info: PauseSummary, animate: boolean): void {
  const shot = el("div", "mh-sysmenu-shot");
  shot.setAttribute("aria-hidden", "true");
  const image = el("img", "mh-sysmenu-image");
  image.alt = "";
  shot.appendChild(image);

  const caption = el("div", "mh-sysmenu-summary");
  const chapter = el("p", "mh-sysmenu-chapter", info.label);
  caption.appendChild(chapter);
  if (info.quote) caption.appendChild(el("p", "mh-sysmenu-quote", info.quote));
  const progress = (key: "systemMenu.storyPages" | "systemMenu.chapterPages" | "systemMenu.pages", read: number, total: number) => {
    if (!total) return;
    const row = el("div", "mh-sysmenu-progress");
    const locale = uiLocale();
    const text = t(key, { read: read.toLocaleString(locale), total: total.toLocaleString(locale) });
    const state = read <= 0 ? " is-empty" : read >= total ? " is-full" : "";
    // Filet de lumière : nappe, trait pâle, halo, fil incandescent et tête, du plus lointain au plus proche.
    const bar = el("div", `mh-sysmenu-bar${state}`);
    bar.setAttribute("role", "progressbar");
    bar.setAttribute("aria-label", text);
    bar.setAttribute("aria-valuemin", "0");
    bar.setAttribute("aria-valuemax", String(total));
    bar.setAttribute("aria-valuenow", String(read));
    bar.style.setProperty("--p", String(read / total));
    for (const layer of ["aura", "track", "halo", "core", "spark"]) bar.appendChild(el("i", `mh-sysmenu-${layer}`));
    // Le nombre lu est mis en valeur sans changer la phrase traduite.
    const count = el("span", "mh-sysmenu-count");
    const [before = "", after = ""] = t(key, { read: "\u0000", total: total.toLocaleString(locale) }).split("\u0000");
    count.append(before, el("b", "mh-sysmenu-read", read.toLocaleString(locale)), after);
    const detail = key !== "systemMenu.pages"
      ? t("systemMenu.percent", { n: (100 * read / total).toLocaleString(locale, { maximumFractionDigits: 2 }) })
      : t("systemMenu.remaining", { n: total - read });
    row.append(bar, count, el("span", "mh-sysmenu-remaining", detail));
    caption.appendChild(row);
  };
  if (info.storyPages) progress("systemMenu.storyPages", info.storyPages.read, info.storyPages.total);
  if (info.chapterPages) progress("systemMenu.chapterPages", info.chapterPages.read, info.chapterPages.total);
  if (info.pages) progress("systemMenu.pages", info.pages.read, info.pages.total);
  root.append(shot, caption);

  // Le dézoom part quand l'image est prête ; sans image, le menu s'affiche directement.
  // Au retour d'un sous-menu, la scène est déjà en retrait.
  if (!animate) {
    // Garder le fond bleu derrière la vignette tant que ses pixels ne sont pas disponibles.
    shot.classList.add("is-returning", "is-pending");
    image.addEventListener("load", () => shot.classList.remove("is-pending"), { once: true });
    void info.image.then((url) => { if (url) image.src = url; });
    return;
  }
  root.classList.add("is-waiting");
  const ready = (zoom: boolean) => {
    root.classList.remove("is-waiting");
    if (zoom) root.classList.add("is-zooming");
  };
  // Le texte de la scène s'efface d'abord (voir la feuille de style) ; la photo, qui n'en a pas, le relaie.
  const textGone = new Promise<void>((resolve) => setTimeout(resolve, TEXT_FADE_MS));
  void info.image.then((url) => {
    if (!url) return ready(false);
    image.src = url;
    const decoded = typeof image.decode === "function" ? image.decode() : Promise.resolve();
    return Promise.all([decoded, textGone])
      .then(() => ready(true))
      .catch(() => ready(false));
  });
}

/**
 * Construit le menu. `isEnabled` permet à l'appelant de suspendre les clics (chargement en cours).
 * Les états dépendant de `PlayerStatus` (verrou, auto, skip) sont posés par `syncSystemMenu`.
 */
export function renderSystemMenu(
  ctx: SystemMenuContext,
  isEnabled: () => boolean = () => true,
  info?: PauseSummary,
  animate = true,
): HTMLElement {
  const root = el("section", "mh-sysmenu");
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-modal", "true");

  const header = el("h2", "mh-sysmenu-head");
  header.id = "mh-sysmenu-title";
  header.appendChild(el("span", "mh-sysmenu-title", t("systemMenu.title")));
  root.setAttribute("aria-labelledby", header.id);
  root.appendChild(header);
  if (info) renderSummary(root, info, animate);

  const button = (cls: string, id: keyof typeof MENU_KEYS, label: string, run: () => void): HTMLButtonElement => {
    const btn = el("button", cls, label);
    btn.type = "button";
    btn.dataset.entry = id;
    btn.dataset.shortcut = MENU_KEYS[id];
    const hint = el("kbd", "mh-sysmenu-key");
    hint.setAttribute("aria-hidden", "true");
    btn.appendChild(hint);
    btn.addEventListener("click", () => {
      if (isEnabled()) run();
    });
    return btn;
  };
  const resume = () => ctx.commands.closeScreen();

  // Listes de boutons (pas de role="menu" : DESIGN §10), Tab les parcourt jusqu'au pied d'écran.
  const main = el("ul", "mh-sysmenu-list mh-sysmenu-main");
  const more = el("ul", "mh-sysmenu-list mh-sysmenu-more");
  const item = (list: HTMLElement, btn: HTMLElement) => {
    const li = el("li", "mh-sysmenu-item");
    li.appendChild(btn);
    list.appendChild(li);
  };
  item(main, button("mh-sysmenu-entry", "resume", t("systemMenu.resume"), resume));
  let leave: HTMLButtonElement | null = null;
  for (const entry of SYSTEM_MENU_ENTRIES) {
    const btn = button("mh-sysmenu-entry", entry.id, t(entry.labelKey), () => entry.run(ctx));
    if (entry.lockedByQuickMenu) btn.dataset.quickMenu = entry.id;
    const path = ICONS[entry.id];
    if (path) btn.prepend(icon(path));
    if (entry.id === "title") leave = btn;
    else item(PRIMARY.has(entry.id) ? main : more, btn);
  }
  root.append(main, more);
  if (leave) root.appendChild(leave);
  const back = button("mh-sysmenu-back", "back", t("systemMenu.resume"), resume);
  back.prepend(icon(BACK_ICON));
  root.appendChild(back);

  root.addEventListener("keydown", (e) => onMenuKeyDown(root, e));
  syncSystemMenu(root, ctx.getStatus());
  return root;
}

/**
 * Met à jour l'état des entrées depuis `PlayerStatus` sans redessiner (verrou du menu rapide,
 * bascules auto et skip). Sans effet si `root` ne contient pas de menu.
 */
export function syncSystemMenu(root: ParentNode, status: Readonly<PlayerStatus>): void {
  for (const btn of root.querySelectorAll<HTMLButtonElement>("button[data-shortcut]")) {
    const action = btn.dataset.shortcut as ShortcutAction;
    const keys = action === "menu" ? ["Escape"] : status.shortcuts?.[action] ?? [];
    const active = keys.filter((key) => key && !isFunctionKey(key));
    const hint = btn.querySelector("kbd")!;
    const text = active.map((key) => key === "Escape" ? t("slot.escKey") : formatBinding(key)).join(" / ");
    if (hint.dataset.keys !== text) hint.dataset.keys = text;
    if (active.length) btn.setAttribute("aria-keyshortcuts", active.join(" ").replaceAll("Ctrl+", "Control+"));
    else btn.removeAttribute("aria-keyshortcuts");
  }
  for (const entry of SYSTEM_MENU_ENTRIES) {
    const btn = root.querySelector<HTMLButtonElement>(`.mh-sysmenu-entry[data-entry="${entry.id}"]`);
    if (!btn) continue;
    if (entry.lockedByQuickMenu) {
      // Verrou du menu rapide (@lockquickmenu) ou sauvegarde/chargement coupés (@store).
      btn.disabled = status.quickMenuLocked || !status.saveLoadEnabled;
      btn.title = !status.saveLoadEnabled
        ? t("systemMenu.saveLoadDisabled")
        : status.quickMenuLocked
          ? t("systemMenu.quickMenuLocked")
          : "";
    }
    if (entry.pressed) {
      const on = entry.pressed(status);
      btn.setAttribute("aria-pressed", String(on));
      btn.classList.toggle("is-active", on);
    }
  }
}

/** Durée du retour au jeu : le dézoom inversé puis le raccord avec la scène (voir la feuille de style). */
const LEAVE_MS = 850;

/**
 * Retour au jeu : la scène reprend le plein cadre avant que le menu disparaisse. Renvoie `false` quand
 * il n'y a rien à animer (pas d'image, mouvement réduit) : l'appelant retire alors le menu lui-même.
 */
export function leaveSystemMenu(slot: HTMLElement, done: () => void): boolean {
  const root = slot.querySelector<HTMLElement>(".mh-sysmenu");
  if (!root?.querySelector(".mh-sysmenu-image[src]") || root.classList.contains("is-waiting") || root.querySelector(".mh-sysmenu-shot.is-pending")) return false;
  const reduced =
    document.documentElement.dataset.reduceMotion === "true" ||
    (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce), (orientation: portrait)").matches);
  if (reduced) return false;
  if (document.activeElement instanceof HTMLElement && root.contains(document.activeElement)) document.activeElement.blur();
  // Le menu qui s'efface ne doit plus rien recevoir (ni clic, ni touche, ni lecteur d'écran).
  root.setAttribute("inert", "");
  root.setAttribute("aria-hidden", "true");
  root.classList.remove("is-zooming");
  root.classList.add("is-leaving");
  setTimeout(() => {
    root.remove();
    done();
  }, LEAVE_MS);
  return true;
}

/** Pose (ou retire) le voile bleu nuit sur le slot : seulement quand il contient le menu. */
export function syncSystemMenuVeil(slot: HTMLElement): void {
  const filled = slot.childElementCount > 0;
  slot.classList.toggle(NIGHT_CLASS, filled);
  slot.classList.toggle(NIGHT_VEIL_CLASS, filled);
}

/** Donne le focus à la première entrée utilisable (ou à « Back » si tout est désactivé). */
export function focusSystemMenu(root: ParentNode): void {
  const first = root.querySelector<HTMLButtonElement>(`.mh-sysmenu-entry:not(:disabled), .mh-sysmenu-back`);
  first?.focus();
}

/**
 * Voisin latéral : la colonne principale est à gauche de la grille à deux colonnes. Les rangs se
 * correspondent ; au bord, le focus ne bouge pas.
 */
function sideNeighbour(root: HTMLElement, from: Element | null, right: boolean): HTMLButtonElement | null {
  const main = [...root.querySelectorAll<HTMLButtonElement>(`.mh-sysmenu-main ${SELECTOR_BUTTONS}`)];
  const more = [...root.querySelectorAll<HTMLButtonElement>(`.mh-sysmenu-more ${SELECTOR_BUTTONS}`)];
  const inMain = main.indexOf(from as HTMLButtonElement);
  if (inMain !== -1) return right ? (more[Math.min(inMain * 2, more.length - 2)] ?? null) : null;
  const i = more.indexOf(from as HTMLButtonElement);
  if (i === -1) return null;
  if (right) return i % 2 === 0 ? (more[i + 1] ?? null) : null;
  return i % 2 === 1 ? more[i - 1]! : (main[Math.min(i / 2, main.length - 1)] ?? null);
}

/**
 * Haut et bas dans la grille : on reste dans sa colonne. Au-delà du premier ou du dernier rang, on sort
 * de la grille (liste principale au-dessus, « Écran titre » en dessous). `null` hors de la grille.
 */
function verticalNeighbour(buttons: readonly HTMLButtonElement[], from: Element | null, down: boolean): HTMLButtonElement | null {
  const more = buttons.filter((b) => b.closest(".mh-sysmenu-more"));
  const i = more.indexOf(from as HTMLButtonElement);
  if (i === -1) return null;
  const same = more[i + (down ? 2 : -2)];
  if (same) return same;
  return buttons[down ? buttons.indexOf(more[more.length - 1]!) + 1 : buttons.indexOf(more[0]!) - 1] ?? null;
}

/** Piège de focus (Tab boucle) et navigation par flèches, Début/Fin. */
function onMenuKeyDown(root: HTMLElement, e: KeyboardEvent): void {
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  const buttons = [...root.querySelectorAll<HTMLButtonElement>(SELECTOR_BUTTONS)];
  if (buttons.length === 0) return;
  const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
  const last = buttons.length - 1;
  let next: number | null = null;
  switch (e.key) {
    case "Tab":
      if (index === -1) next = e.shiftKey ? last : 0;
      else if (e.shiftKey && index === 0) next = last;
      else if (!e.shiftKey && index === last) next = 0;
      break;
    case "ArrowLeft":
    case "ArrowRight": {
      // Même au bord, la flèche reste dans le menu (elle ne recule pas la lecture derrière lui).
      e.preventDefault();
      e.stopPropagation();
      sideNeighbour(root, document.activeElement, e.key === "ArrowRight")?.focus();
      return;
    }
    case "ArrowDown":
    case "ArrowUp": {
      const down = e.key === "ArrowDown";
      const target = verticalNeighbour(buttons, document.activeElement, down);
      if (target) next = buttons.indexOf(target);
      else if (down) next = index === -1 || index === last ? 0 : index + 1;
      else next = index <= 0 ? last : index - 1;
      break;
    }
    case "Home":
      next = 0;
      break;
    case "End":
      next = last;
      break;
  }
  if (next === null) return;
  e.preventDefault();
  e.stopPropagation();
  buttons[next]!.focus();
}
