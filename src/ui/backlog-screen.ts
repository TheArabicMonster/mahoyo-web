import { t } from "@/ui/i18n.js";
import type { BacklogEntry, PlayerCommands } from "@/ui/types.js";
import "./backlog-screen.css";

/**
 * Écran d'historique plein cadre (HUD-12 / #201, docs/ANALYSE_HUD_ORIGINAL.md §2.6, écart E13 ;
 * docs/DESIGN.md §9.7).
 *
 * Composant autonome : il ne connaît pas `DomUIManager`. Il reçoit les entrées (texte des pages déjà
 * lues, voix de la page si elles sont installées) et les commandes `closeScreen` et `replayVoices`, et rend :
 * « Page de livre » (maquette, alternative A) :
 * - un titre, et les deux boutons de défilement (haut, bas) à droite ;
 * - une colonne centrée `<ol>` dans la police du jeu, pages anciennes estompées, barre native fine
 *   (molette, tactile et clavier restent ceux du navigateur) ;
 * - en pied, l'aide de défilement et « Retour » avec son rappel Échap.
 * Le fond (`mh-ui-night`, habillé par theme.css) est posé par `syncNightDemo` sur le conteneur.
 *
 * Le retour arrière (rollback) n'est pas touché : l'historique ne fait qu'afficher le texte.
 * Échap est géré par `DomUIManager` (comme pour tous les écrans superposés), pas ici.
 */

export interface BacklogScreenDeps {
  /** Texte des pages déjà lues, de la plus ancienne à la plus récente. */
  readonly entries: readonly BacklogEntry[];
  readonly commands: Pick<PlayerCommands, "closeScreen" | "replayVoices">;
}

export interface BacklogScreen {
  readonly element: HTMLElement;
  /** À appeler une fois l'élément dans le document : défile jusqu'à la dernière page et donne le focus à la liste. */
  mount(): void;
}

/** Part de la hauteur visible parcourue par `PageUp` / `PageDown` (un peu moins d'une page : le contexte reste lisible). */
export const PAGE_SCROLL_RATIO = 0.9;
/** Nombre de lignes parcourues par `↑` / `↓`. */
export const ARROW_SCROLL_LINES = 3;

let nextId = 0;

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
}

const ICONS = {
  up: "M6 15l6-6 6 6",
  down: "M6 9l6 6 6-6",
  close: "M14 6l-6 6 6 6",
  voice: "M4 10v4h3l5 4V6L7 10zM15 9a4 4 0 0 1 0 6M17.5 6.5a8 8 0 0 1 0 11",
} as const;

/** Bouton « icône + libellé » : le texte visible est le nom accessible, l'icône est décorative. */
function actionButton(kind: keyof typeof ICONS, label: string, cls = ""): HTMLButtonElement {
  const btn = h("button", `mh-bl-action mh-bl-${kind}${cls}`);
  btn.type = "button";
  btn.dataset.action = kind;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "mh-bl-icon");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", ICONS[kind]);
  svg.appendChild(path);
  btn.append(svg, h("span", "mh-bl-label", label));
  return btn;
}

export function createBacklogScreen(deps: BacklogScreenDeps): BacklogScreen {
  const id = `mh-bl-${nextId++}`;
  const root = h("section", "mh-bl");
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-modal", "true");
  root.setAttribute("aria-labelledby", `${id}-title`);

  // ── En-tête : titre et boutons de défilement ──
  const header = h("header", "mh-bl-header");
  const title = h("h2", "mh-bl-title", t("history.title"));
  title.id = `${id}-title`;
  const up = actionButton("up", t("history.scrollUp"));
  const down = actionButton("down", t("history.scrollDown"));
  const controls = h("div", "mh-bl-controls");
  controls.append(up, down);
  header.append(title, controls);

  // ── Liste : zone défilante focusable (clavier), `<ol>` nommée ──
  const scroll = h("div", "mh-bl-scroll");
  scroll.tabIndex = 0;
  scroll.setAttribute("role", "region");
  scroll.setAttribute("aria-labelledby", `${id}-title`);
  const list = h("ol", "mh-bl-list");
  list.setAttribute("role", "list");
  list.setAttribute("aria-label", t("history.listLabel"));
  const voiceButtons: HTMLButtonElement[] = [];
  for (const entry of deps.entries) {
    const li = h("li", "mh-bl-entry", entry.text);
    const { voices } = entry;
    if (voices && voices.length > 0) {
      const replay = actionButton("voice", t("history.replayVoice"));
      replay.addEventListener("click", () => deps.commands.replayVoices?.(voices));
      voiceButtons.push(replay);
      li.prepend(replay);
    }
    list.appendChild(li);
  }
  scroll.appendChild(list);

  // ── Pied : aide de défilement et retour ──
  const footer = h("footer", "mh-bl-footer");
  const hint = h("span", "mh-bl-hint", t("history.hint"));
  const close = actionButton("close", t("common.back"), " mh-ui-back");
  close.setAttribute("aria-keyshortcuts", "Escape");
  const esc = h("kbd", "mh-bl-kbd", t("key.escape"));
  esc.setAttribute("aria-hidden", "true");
  footer.append(hint, close, esc);

  root.append(header, scroll, footer);

  // ── Défilement ──
  const lineStep = (): number => {
    const px = parseFloat(getComputedStyle(list).lineHeight);
    return Number.isFinite(px) && px > 0 ? px : 50;
  };
  const pageStep = (): number => Math.max(1, Math.round(scroll.clientHeight * PAGE_SCROLL_RATIO));
  const scrollBy = (dy: number): void => {
    scroll.scrollTop += dy;
  };

  down.addEventListener("click", () => scrollBy(pageStep()));
  up.addEventListener("click", () => scrollBy(-pageStep()));
  close.addEventListener("click", () => deps.commands.closeScreen());

  const focusables: HTMLElement[] = [up, down, scroll, ...voiceButtons, close];
  root.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    switch (e.key) {
      case "PageDown":
        e.preventDefault();
        scrollBy(pageStep());
        break;
      case "PageUp":
        e.preventDefault();
        scrollBy(-pageStep());
        break;
      case "ArrowDown":
        e.preventDefault();
        scrollBy(lineStep() * ARROW_SCROLL_LINES);
        break;
      case "ArrowUp":
        e.preventDefault();
        scrollBy(-lineStep() * ARROW_SCROLL_LINES);
        break;
      case "Home":
        e.preventDefault();
        scroll.scrollTop = 0;
        break;
      case "End":
        e.preventDefault();
        scroll.scrollTop = scroll.scrollHeight;
        break;
      case "Tab": {
        // Piège de focus : l'écran est modal, Tab boucle entre les boutons et la liste, dans l'ordre de l'écran.
        const i = focusables.indexOf(document.activeElement as HTMLElement);
        const next = e.shiftKey ? (i <= 0 ? focusables.length - 1 : i - 1) : i === focusables.length - 1 ? 0 : i + 1;
        e.preventDefault();
        focusables[next]!.focus();
        break;
      }
    }
  });

  return {
    element: root,
    mount() {
      // Dernier texte lu en bas, visible par défaut. Pas de défilement animé à l'ouverture.
      scroll.style.scrollBehavior = "auto";
      scroll.scrollTop = scroll.scrollHeight;
      scroll.style.removeProperty("scroll-behavior");
      scroll.focus({ preventScroll: true });
    },
  };
}
