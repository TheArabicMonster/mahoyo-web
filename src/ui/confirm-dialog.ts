import "./confirm-dialog.css";
import { lastInputModality } from "./focus-modality.js";
import { t, type MessageKey } from "./i18n.js";
import type { ConfirmAction } from "./types.js";

/**
 * Boîte de confirmation (HUD-05, #190), en « bandeau bas » (maquette, alternative B).
 *
 * Composant autonome : il ne connaît pas `DomUIManager`. Quand l'appelant désigne
 * l'action confirmée (`action`), les boutons reçoivent des libellés qui disent ce qu'ils font.
 * Habillage en CSS pur (`confirm-dialog.css`, tokens `--mh-theme-*`), aucune image du jeu.
 *
 * Clavier (écouteur `keydown` posé sur le document, en phase de capture, tant que la boîte est ouverte) :
 * - `Entrée` valide le bouton sélectionné (celui qui a le focus ; à l'ouverture, le bouton par défaut) ;
 * - `Échap` répond Non (rappelé à côté du bouton de droite) ;
 * - `←` sélectionne Oui (à gauche), `→` sélectionne Non (à droite) ;
 * - `Tab` / `Maj+Tab` bouclent entre les deux boutons ; le focus ne peut pas sortir de la boîte.
 * Les touches traitées sont arrêtées (`stopImmediatePropagation`) pour ne pas déclencher les raccourcis du jeu.
 */

/** Bouton présélectionné à l'ouverture. */
export type ConfirmDefault = "yes" | "no";

export interface ConfirmDialogOptions {
  /** Question posée (déjà traduite). Sert aussi de nom accessible à la boîte. */
  message: string;
  /** Action confirmée : fixe les libellés et l'icône. Absente : Oui / Non. */
  action?: ConfirmAction;
  /** Libellés imposés par l'appelant ; prioritaires sur ceux de l'action. */
  yesLabel?: string;
  noLabel?: string;
  /**
   * Bouton présélectionné. `"no"` (défaut) pour une action destructrice (retour au titre, suppression,
   * écrasement) ; `"yes"` pour une action sans perte (charger).
   */
  defaultButton?: ConfirmDefault;
}

export interface ConfirmDialog {
  /** Racine ajoutée au parent (voile qui bloque les clics hors de la boîte). */
  readonly element: HTMLElement;
  /** Résolu une seule fois : `true` pour Oui, `false` pour Non, Échap ou fermeture forcée. */
  readonly result: Promise<boolean>;
  /** Ferme la boîte avec cette réponse. Sans effet si elle est déjà fermée. */
  close(value: boolean): void;
}

interface Action {
  yes: MessageKey;
  no: MessageKey;
  icon: string;
}

const ICON_BACK = "M14 6l-6 6 6 6";
const ICON_CHECK = "M5 12l5 5 9-10";
const ICON_REPLAY = "M5 12a7 7 0 107-7H7M10 2L7 5l3 3";

/** `t` sans paramètres : aucune des clés ci-dessous n'en attend. */
const label = t as (key: MessageKey) => string;

const ACTIONS: Readonly<Record<ConfirmAction, Action>> = {
  returnToTitle: { yes: "confirm.action.quit", no: "confirm.action.stay", icon: "M4 11l8-7 8 7M6 10v10h12V10" },
  overwriteSave: { yes: "confirm.action.overwrite", no: "common.back", icon: "M5 4h11l3 3v13H5zM8 4v5h7V4M8 20v-6h8v6" },
  deleteSave: { yes: "confirm.action.delete", no: "common.back", icon: "M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13" },
  load: { yes: "confirm.action.load", no: "common.back", icon: "M4 7h6l2 2h8v10H4zM12 17v-5M9.5 14.5L12 12l2.5 2.5" },
  skipRead: { yes: "confirm.action.skip", no: "confirm.action.read", icon: "M4 6l8 6-8 6zM12 6l8 6-8 6z" },
  reset: { yes: "confirm.action.reset", no: "common.back", icon: ICON_REPLAY },
  replay: { yes: "confirm.action.replay", no: "common.back", icon: ICON_REPLAY },
};

function icon(d: string): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "mh-ui-confirm-icon");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", d);
  svg.appendChild(path);
  return svg;
}

let nextId = 0;
/** Boîtes ouvertes, la plus récente en dernier : seule celle-ci capte le clavier et le focus. */
const openStack: symbol[] = [];

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = cls;
  return node;
}

/** Ouvre la boîte dans `parent` et donne le focus au bouton par défaut. */
export function openConfirmDialog(parent: HTMLElement, options: ConfirmDialogOptions): ConfirmDialog {
  const defaultButton: ConfirmDefault = options.defaultButton ?? "no";
  const id = `mh-confirm-${++nextId}`;
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;

  const root = el("div", "mh-ui-confirm");
  const box = el("div", "mh-ui-confirm-box");
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-modal", "true");
  box.setAttribute("aria-labelledby", `${id}-message`);

  // La question en titre, la conséquence en dessous ; le texte reste entier pour le nom accessible.
  const message = el("p", "mh-ui-confirm-message");
  message.id = `${id}-message`;
  const [, question = options.message, space = "", detail = ""] = /^(.*?[?？])(\s*)([\s\S]*)$/.exec(options.message) ?? [];
  const questionEl = el("span", "mh-ui-confirm-question");
  questionEl.textContent = question;
  message.append(questionEl, space);
  if (detail) {
    const detailEl = el("span", "mh-ui-confirm-detail");
    detailEl.textContent = detail;
    message.appendChild(detailEl);
  }

  const action = options.action ? ACTIONS[options.action] : undefined;
  const yesLabel = options.yesLabel ?? label(action?.yes ?? "common.yes");
  const noLabel = options.noLabel ?? label(action?.no ?? "common.no");

  const row = el("div", "mh-ui-confirm-row");
  const makeButton = (cls: string, label: string, value: boolean, glyph: string): HTMLButtonElement => {
    const btn = el("button", `mh-ui-confirm-pill ${cls}`);
    btn.type = "button";
    const text = el("span", "mh-ui-confirm-label");
    text.textContent = label;
    btn.append(icon(glyph), text);
    btn.addEventListener("click", () => close(value));
    btn.addEventListener("focus", () => {
      current = btn;
    });
    // Survol : la sélection suit la souris (une seule pastille « allumée », comme à l'origine).
    btn.addEventListener("pointerenter", (event) => {
      if (event.pointerType !== "touch" && lastInputModality() !== "keyboard") btn.focus();
    });
    return btn;
  };
  // Sans perte : action mise en avant ; destructrice : teinte d'alerte.
  const tone = defaultButton === "yes" ? "is-primary" : "is-danger";
  const yes = makeButton(`mh-ui-confirm-yes ${tone}`, yesLabel, true, action?.icon ?? ICON_CHECK);
  const no = makeButton("mh-ui-confirm-no", noLabel, false, ICON_BACK);
  no.setAttribute("aria-keyshortcuts", "Escape");
  const esc = el("kbd", "mh-ui-confirm-kbd");
  esc.textContent = t("key.escape");
  esc.setAttribute("aria-hidden", "true");
  row.append(yes, no, esc);
  box.append(message, row);
  root.appendChild(box);

  let settle!: (value: boolean) => void;
  const result = new Promise<boolean>((resolve) => {
    settle = resolve;
  });
  let closed = false;

  const buttons = [yes, no];
  const preselected = defaultButton === "yes" ? yes : no;
  const token = Symbol(id);
  /** Bouton sélectionné : le dernier à avoir reçu le focus (à l'ouverture, le bouton par défaut). */
  let current: HTMLButtonElement = preselected;
  const selected = (): HTMLButtonElement => current;

  function close(value: boolean): void {
    if (closed) return;
    closed = true;
    openStack.splice(openStack.indexOf(token), 1);
    document.removeEventListener("keydown", onKeyDown, true);
    document.removeEventListener("focusin", onFocusIn, true);
    root.remove();
    if (previousFocus?.isConnected) previousFocus.focus();
    settle(value);
  }

  function onKeyDown(e: KeyboardEvent): void {
    if (openStack[openStack.length - 1] !== token) return;
    switch (e.key) {
      case "Escape":
        e.preventDefault();
        e.stopImmediatePropagation();
        close(false);
        return;
      case "Enter":
        e.preventDefault();
        e.stopImmediatePropagation();
        // Une touche maintenue depuis l'écran précédent ne doit pas répondre à la place du joueur.
        if (!e.repeat) close(selected() === yes);
        return;
      case "ArrowUp":
      case "ArrowDown":
      case "ArrowLeft":
      case "ArrowRight":
        e.preventDefault();
        e.stopImmediatePropagation();
        (e.key === "ArrowLeft" || e.key === "ArrowUp" ? yes : no).focus();
        return;
      case "Tab": {
        e.preventDefault();
        e.stopImmediatePropagation();
        const step = e.shiftKey ? -1 : 1;
        const index = buttons.indexOf(selected());
        buttons[(index + step + buttons.length) % buttons.length]!.focus();
        return;
      }
    }
  }

  /** Piège de focus : si le focus s'échappe (clic hors boîte, script), on le ramène sur la sélection. */
  function onFocusIn(e: FocusEvent): void {
    if (openStack[openStack.length - 1] !== token) return;
    if (e.target instanceof Node && !root.contains(e.target)) selected().focus();
  }

  // Un clic sur le fond ne doit pas retirer le focus de la boîte.
  root.addEventListener("mousedown", (e) => {
    if (e.target === root) e.preventDefault();
  });

  parent.appendChild(root);
  openStack.push(token);
  document.addEventListener("keydown", onKeyDown, true);
  document.addEventListener("focusin", onFocusIn, true);
  preselected.focus();

  return { element: root, result, close };
}
