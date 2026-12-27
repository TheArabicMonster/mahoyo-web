/**
 * Écran de sauvegarde et de chargement (HUD-10 / #196, docs/ANALYSE_HUD_ORIGINAL.md §2.3 et §2.7).
 *
 * « Liste et aperçu » (maquette UI, alternative B) : à gauche 8 emplacements par page (15 pages), à droite l'aperçu
 * de l'emplacement choisi avec son commentaire et ses actions. Chaque `article` porte sa ligne et son détail ; la CSS
 * n'affiche que le détail de l'emplacement choisi (à droite en paysage, sous la ligne en portrait).
 * Choisir : clic, flèches ou focus clavier ; le simple survol ne change pas l'aperçu.
 *
 * Le module ne connaît ni le player ni le stockage : il reçoit les emplacements (`setSlots`) et appelle les
 * commandes injectées. Chaque rafraîchissement ne reconstruit que les fiches modifiées, pour conserver le focus et
 * ne pas perdre un clic qui suit la saisie d'un commentaire.
 *
 * Confirmations (HUD-05) : *Charger* demande confirmation ici, *Oui* présélectionné (aucune perte). L'écrasement et la
 * suppression sont confirmés par le player (`save`, `deleteSave`), *Non* présélectionné, et refusés sur un emplacement
 * verrouillé : le bouton *Supprimer* est alors désactivé et *Sauvegarder* explique le refus par un message.
 */
import { getUiLanguage, t } from "./i18n.js";
import { chapterLabel } from "./chapter-label.js";
import {
  clampPage,
  formatSaveDate,
  isSpecialSlot,
  paginate,
  SAVE_COMMENT_MAX_LENGTH,
  SAVE_NAME_MAX_LENGTH,
  SAVE_SLOTS_PER_PAGE,
  SAVE_SLOTS_PER_PAGE_PORTRAIT,
  pageCountFor,
} from "./save-pages.js";
import type { ConfirmOptions, PlayerCommands, SaveSlot, SlotId } from "./types.js";
import "./save-load-screen.css";

export type SaveLoadMode = "save" | "load";

/** Export et import JSON des sauvegardes (WEB-03, #198) ; absents : les deux boutons ne sont pas affichés. */
export interface SaveTransferActions {
  /** Télécharge le fichier d'export ; renvoie le message à afficher. */
  export(): Promise<string>;
  /** Ouvre le sélecteur de fichier puis importe ; null si le joueur annule. `imported` : au moins un emplacement écrit. */
  import(): Promise<{ message: string; imported: boolean } | null>;
}

/** Délai avant le rechargement de la page qui suit un import (laisse lire le message). */
export const RELOAD_AFTER_IMPORT_MS = 2200;

export interface SaveLoadDeps {
  mode: SaveLoadMode;
  commands: Pick<PlayerCommands, "save" | "load" | "deleteSave" | "updateSave" | "closeScreen" | "prefetchTarget">;
  confirm(message: string, options?: ConfirmOptions): Promise<boolean>;
  toast(message: string): void;
  transfer?: SaveTransferActions;
  /** Rechargement de la page après un import (la progression fusionnée n'est lue qu'au démarrage). */
  reload?: () => void;
  /** Faux pendant un chargement : les boutons n'agissent plus. */
  isInputEnabled(): boolean;
}

type SlotData = NonNullable<SaveSlot["data"]>;
type El = HTMLElement;

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
}

/** Nom affiché d'un emplacement ("Slot 3", "Sauvegarde rapide"…). */
export function slotName(id: SlotId): string {
  if (id === "quick") return t("slot.quick");
  if (id === "auto") return t("slot.auto");
  return t("slot.numbered", { n: id });
}

function badgeLabel(id: "auto" | "quick"): string {
  return id === "auto" ? t("slot.badgeAuto") : t("slot.badgeQuick");
}

/** Résumé comparable d'une fiche : deux fiches de même signature se dessinent à l'identique. */
function signature(slot: SaveSlot): string {
  const d = slot.data;
  return JSON.stringify([
    slot.id,
    d && [d.timestamp, d.customName ?? "", d.sceneTitle ?? "", d.scriptFile, d.comment ?? "", d.locked === true, d.thumbnailUrl ?? ""],
  ]);
}

function copySlot(slot: SaveSlot): SaveSlot {
  return { id: slot.id, data: slot.data ? { ...slot.data } : null };
}

const ICONS = {
  back: "M14 6l-6 6 6 6",
  lock: "M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 017 0v3",
  rename: "M4 16 16 4l4 4L8 20H4z M13 7l4 4",
  delete: "M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13",
} as const;

function icon(name: keyof typeof ICONS): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("class", `mh-sl-icon mh-sl-icon-${name}`);
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", ICONS[name]);
  svg.appendChild(path);
  return svg;
}

/** Titre affiché d'une sauvegarde : chapitre traduit, jamais un nom de fichier. */
export function sceneLabel(d: Pick<SlotData, "scriptFile" | "sceneTitle">): string {
  const raw = d.sceneTitle || d.scriptFile;
  if (raw && !/\.ks$/i.test(raw)) return chapterLabel(raw);
  // Sans titre : le numéro de chapitre est en tête du nom de script (`1-2.ks`, `5a-4.ks`).
  const chapter = /^(\d+)[a-z]?-\d+\.ks$/i.exec(d.scriptFile ?? "")?.[1];
  return chapter ? chapterLabel(`\u7b2c${chapter}\u7ae0`) : t("slot.untitled");
}

/** Image d'une sauvegarde ; sur un écran uni, le texte où le joueur s'est arrêté. */
function picture(cls: string, d: SlotData | null): El {
  const box = h("div", cls);
  if (!d) return box;
  if (d.thumbnailUrl) {
    const img = h("img");
    img.src = d.thumbnailUrl;
    img.alt = "";
    img.decoding = "async";
    box.appendChild(img);
  }
  const bg = d.stage?.scene?.bg;
  if ((bg === "black" || bg === "white") && !d.stage?.scene?.sprites?.length && d.previewText?.trim()) {
    const text = h("p", "mh-sl-thumb-text", d.previewText.trim());
    text.dataset.bg = bg;
    box.appendChild(text);
  }
  return box;
}

export class SaveLoadScreen {
  readonly element: El;
  readonly mode: SaveLoadMode;

  private readonly deps: SaveLoadDeps;
  private readonly header: El;
  private readonly grid: El;
  private readonly pager: El;
  private readonly status: El;
  private readonly back: HTMLButtonElement;
  private readonly transfer: El;
  private readonly escHint: El;

  /** Disposition portrait (#210) : 4 fiches par page, 30 pages. */
  private readonly portrait: boolean;
  private readonly perPage: number;
  private readonly pageCount: number;
  private pages: SaveSlot[][] = [];
  private cards: El[] = [];
  private sigs: string[] = [];
  private page = 1;
  private cursor = 0;
  private started = false;
  private renderedPage = 0;
  private renderedLang = "";

  constructor(deps: SaveLoadDeps) {
    this.deps = deps;
    this.mode = deps.mode;
    // #210 : en portrait, 4 fiches par page (le paysage en montre 8, sur 15 pages).
    this.portrait =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(orientation: portrait)").matches;
    this.perPage = this.portrait ? SAVE_SLOTS_PER_PAGE_PORTRAIT : SAVE_SLOTS_PER_PAGE;
    this.pageCount = pageCountFor(this.perPage);
    this.pages = paginate([], this.perPage);
    this.element = h("section", `mh-sl mh-sl-${deps.mode}`);
    // Écran superposé plein cadre (#211) : dialogue modal nommé par `aria-label` (posé au rendu).
    this.element.setAttribute("role", "dialog");
    this.element.setAttribute("aria-modal", "true");
    this.header = h("header", "mh-sl-header");
    this.grid = h("div", "mh-sl-grid");
    this.grid.setAttribute("role", "group");
    this.pager = h("nav", "mh-sl-pager");
    this.status = h("p", "mh-sl-sr");
    this.status.setAttribute("role", "status");
    this.back = this.makeButton("mh-sl-back", () => deps.commands.closeScreen());
    this.back.dataset.focusKey = "back";
    this.escHint = h("kbd", "mh-sl-esc");
    const foot = h("div", "mh-sl-foot");
    foot.append(this.back, this.escHint);
    this.transfer = h("div", "mh-sl-transfer");
    this.element.append(this.header, this.transfer, this.grid, this.pager, foot, this.status);
    this.element.addEventListener("keydown", (e) => this.onKeyDown(e));
    this.element.addEventListener("focusin", (e) => this.onFocusIn(e));
  }

  /** Page affichée (1 à 15). */
  get currentPage(): number {
    return this.page;
  }

  /** Remplace les emplacements affichés (appelé à chaque `show` de la vue, y compris après une action). */
  setSlots(slots: readonly SaveSlot[]): void {
    this.pages = paginate(slots, this.perPage).map((p) => p.map(copySlot));
    if (!this.started) {
      this.started = true;
      // En lecture, l'aperçu s'ouvre sur la sauvegarde la plus récente de la page.
      if (this.deps.mode === "load") {
        let best = 0;
        (this.pages[0] ?? []).forEach((s, i) => {
          if (s.data && s.data.timestamp > best) {
            best = s.data.timestamp;
            this.cursor = i;
          }
        });
      }
    }
    this.sync();
  }

  goToPage(page: number, focusKey?: string): void {
    const next = clampPage(page, this.perPage);
    if (next === this.page && this.renderedPage === next) return;
    this.page = next;
    this.sync(focusKey);
  }

  // ── Rendu ──

  private sync(forceFocusKey?: string): void {
    const focusKey = forceFocusKey ?? this.activeFocusKey();
    const lang = getUiLanguage();
    if (lang !== this.renderedLang) {
      this.renderedLang = lang;
      this.renderHeader();
      this.back.replaceChildren(icon("back"), t("common.back"));
      this.escHint.textContent = t("slot.escKey");
      this.renderedPage = 0; // le sélecteur et les fiches se redessinent dans la nouvelle langue
    }
    if (this.renderedPage !== this.page) {
      this.renderedPage = this.page;
      this.sigs = [];
      this.renderPager();
      this.status.textContent = t("slots.pageStatus", { n: this.page, total: this.pageCount });
      this.grid.setAttribute("aria-label", t("slots.pageStatus", { n: this.page, total: this.pageCount }));
    }
    const slots = this.pages[this.page - 1] ?? [];
    for (let i = 0; i < this.perPage; i++) {
      const slot = slots[i];
      if (!slot) continue;
      const sig = signature(slot);
      const old = this.cards[i];
      if (old && this.sigs[i] === sig) continue;
      const card = this.renderCard(slot, i);
      if (old) old.replaceWith(card);
      else this.grid.appendChild(card);
      this.cards[i] = card;
      this.sigs[i] = sig;
    }
    if (focusKey && !this.element.contains(document.activeElement)) this.focusKey(focusKey);
  }

  private renderHeader(): void {
    const key = this.mode === "save" ? "slots.saveTitle" : "slots.loadTitle";
    const title = h("h2", "mh-sl-title", t(key));
    this.header.replaceChildren(title);
    this.element.setAttribute("aria-label", t(key));
    this.renderTransfer();
  }

  /** Boutons Exporter / Importer (fichier JSON), seulement si le store sait les servir. */
  private renderTransfer(): void {
    const actions = this.deps.transfer;
    if (!actions) return;
    const exportBtn = this.makeButton("mh-sl-btn mh-sl-export", () => void this.runExport(actions), t("slots.export"));
    exportBtn.dataset.focusKey = "export";
    const importBtn = this.makeButton("mh-sl-btn mh-sl-import", () => void this.runImport(actions), t("slots.import"));
    importBtn.dataset.focusKey = "import";
    this.transfer.replaceChildren(exportBtn, importBtn);
  }

  private async runExport(actions: SaveTransferActions): Promise<void> {
    try {
      this.deps.toast(await actions.export());
    } catch {
      this.deps.toast(t("toast.saveFailed"));
    }
  }

  private async runImport(actions: SaveTransferActions): Promise<void> {
    try {
      const result = await actions.import();
      if (!result) return;
      this.deps.toast(result.message);
      if (result.imported) setTimeout(() => (this.deps.reload ?? (() => window.location.reload()))(), RELOAD_AFTER_IMPORT_MS);
    } catch {
      this.deps.toast(t("toast.saveFailed"));
    }
  }

  private renderPager(): void {
    this.pager.setAttribute("aria-label", t("slots.pagesLabel"));
    const list = h("ol", "mh-sl-pages");
    for (let n = 1; n <= this.pageCount; n++) {
      const li = h("li");
      const btn = this.makeButton("mh-sl-page", () => this.goToPage(n, `page-${n}`), String(n));
      btn.setAttribute("aria-label", t("slots.pageAria", { n }));
      btn.dataset.focusKey = `page-${n}`;
      if (n === this.page) btn.setAttribute("aria-current", "page");
      li.appendChild(btn);
      list.appendChild(li);
    }
    this.pager.replaceChildren(list);
  }

  private renderCard(slot: SaveSlot, index: number): El {
    const d = slot.data;
    const name = slotName(slot.id);
    const card = h("article", "mh-sl-card");
    card.dataset.slot = String(slot.id);
    card.dataset.focusKey = `card-${index}`;
    card.setAttribute(
      "aria-label",
      d
        ? t("slot.ariaFilled", { name, title: d.customName || sceneLabel(d), date: formatSaveDate(d.timestamp) })
        : t("slot.ariaEmpty", { name }),
    );
    if (isSpecialSlot(slot.id)) card.classList.add("mh-sl-card--special", `mh-sl-card--${slot.id}`);
    if (!d) card.classList.add("mh-sl-card--empty");
    if (!d && this.mode === "save") card.classList.add("mh-sl-card--saveable");
    if (d?.locked) card.classList.add("mh-sl-card--locked");
    this.markSelected(card, index === this.cursor);
    card.addEventListener("click", (e) => {
      this.setCursor(index);
      // En portrait le détail s'ouvre sous la ligne : il est amené à l'écran.
      if (this.portrait && e.target instanceof Element && e.target.closest(".mh-sl-row")) {
        card.scrollIntoView?.({ block: "nearest" });
      }
    });
    card.addEventListener("dblclick", (e) => {
      if (e.target instanceof Element && e.target.closest(".mh-sl-row") && this.deps.isInputEnabled()) {
        void this.primaryAction(slot);
      }
    });

    const nameEl = isSpecialSlot(slot.id)
      ? h("span", "mh-sl-name mh-sl-badge", badgeLabel(slot.id))
      : h("span", "mh-sl-name", name);
    if (isSpecialSlot(slot.id)) nameEl.title = name;

    const row = h("div", "mh-sl-row");
    const info = h("div", "mh-sl-info");
    row.append(picture("mh-sl-thumb", d), info);
    const detail = h("div", "mh-sl-detail");
    const preview = picture("mh-sl-preview", d);
    card.append(row, detail);

    if (!d) {
      // Même repère en lecture et en écriture, sans action de chargement fictive.
      if (this.mode === "load" && !isSpecialSlot(slot.id)) nameEl.textContent = t("slot.ariaEmpty", { name });
      info.appendChild(nameEl);
      detail.classList.add("mh-sl-detail--empty");
      detail.appendChild(preview);
      if (this.mode === "save") detail.appendChild(this.makeActions(slot, index));
      return card;
    }

    const scene = h("h3", "mh-sl-scene", d.customName || sceneLabel(d));
    scene.title = scene.textContent ?? "";
    const meta = h("p", "mh-sl-date");
    const time = h("time", undefined, formatSaveDate(d.timestamp));
    time.dateTime = new Date(d.timestamp).toISOString();
    meta.append(nameEl, time);
    info.append(scene, meta);
    const lockMark = h("span", "mh-sl-lockmark");
    lockMark.appendChild(icon("lock"));
    row.appendChild(lockMark);

    const head = h("div", "mh-sl-head");
    head.append(this.makeName(slot, index, card, scene), h("span", "mh-sl-detail-date", formatSaveDate(d.timestamp)));
    detail.append(
      preview,
      head,
      h("p", "mh-sl-excerpt", d.previewText?.trim() ?? ""),
      this.makeComment(slot, index),
      this.makeActions(slot, index),
    );
    if (this.mode === "load" && this.deps.commands.prefetchTarget) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const arm = () => {
        if (timer !== undefined) clearTimeout(timer);
        timer = setTimeout(() => {
          timer = undefined;
          this.deps.commands.prefetchTarget?.({ file: d.scriptFile, scene: d.stage.scene });
        }, 120);
      };
      const cancel = () => {
        if (timer !== undefined) {
          clearTimeout(timer);
          timer = undefined;
        }
      };
      card.addEventListener("pointerenter", arm);
      card.addEventListener("focusin", arm);
      card.addEventListener("pointerleave", cancel);
    }
    return card;
  }

  private makeName(slot: SaveSlot, index: number, card: El, scene: El): El {
    const d = slot.data as SlotData;
    const chapter = sceneLabel(d);
    const name = slotName(slot.id);
    const label = h("label", "mh-sl-rename");
    label.title = t("slot.rename", { name });
    const input = h("input", "mh-sl-detail-title");
    input.type = "text";
    input.autocomplete = "off";
    input.maxLength = SAVE_NAME_MAX_LENGTH;
    input.placeholder = chapter;
    input.value = d.customName ?? "";
    input.dataset.focusKey = `card-${index}:name`;
    input.setAttribute("aria-label", label.title);
    input.addEventListener("focus", () => input.select());
    input.addEventListener("keydown", (event) => {
      if (event.isComposing || !["Escape", "Enter"].includes(event.key)) return;
      event.stopPropagation();
      event.preventDefault();
      if (event.key === "Escape") input.value = d.customName ?? "";
      card.focus();
    });
    input.addEventListener("change", () => {
      const value = input.value.trim().slice(0, SAVE_NAME_MAX_LENGTH);
      input.value = value;
      if (value === (d.customName ?? "")) return;
      d.customName = value;
      scene.textContent = scene.title = value || chapter;
      card.setAttribute("aria-label", t("slot.ariaFilled", { name, title: scene.title, date: formatSaveDate(d.timestamp) }));
      this.sigs[index] = signature(slot);
      void this.deps.commands.updateSave(slot.id, { customName: value });
    });
    label.append(icon("rename"), input);
    return label;
  }

  private makeComment(slot: SaveSlot, index: number): HTMLInputElement {
    const d = slot.data as SlotData;
    const input = h("input", "mh-sl-comment");
    input.type = "text";
    input.maxLength = SAVE_COMMENT_MAX_LENGTH;
    input.value = d.comment ?? "";
    input.placeholder = t("slot.commentPlaceholder");
    input.autocomplete = "off";
    input.spellcheck = false;
    input.setAttribute("aria-label", t("slot.commentAria", { name: slotName(slot.id) }));
    input.dataset.focusKey = `card-${index}:comment`;
    input.addEventListener("change", () => {
      const value = input.value.trim().slice(0, SAVE_COMMENT_MAX_LENGTH);
      input.value = value;
      if (value === (d.comment ?? "")) return;
      d.comment = value;
      this.sigs[index] = signature(slot); // le rafraîchissement du player ne reconstruit pas la fiche
      void this.deps.commands.updateSave(slot.id, { comment: value });
    });
    input.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      // Échap annule la saisie en cours et rend le focus à la fiche ; l'écran reste ouvert.
      e.stopPropagation();
      input.value = d.comment ?? "";
      this.cards[index]?.focus();
    });
    return input;
  }

  private makeLock(slot: SaveSlot, index: number): El {
    const d = slot.data as SlotData;
    const label = h("label", "mh-sl-lock");
    const box = h("input");
    box.type = "checkbox";
    box.checked = d.locked === true;
    box.dataset.focusKey = `card-${index}:lock`;
    box.setAttribute("aria-label", t("slot.lockAria", { name: slotName(slot.id) }));
    box.addEventListener("change", () => {
      d.locked = box.checked;
      this.sigs[index] = signature(slot);
      this.applyLock(this.cards[index], d.locked);
      void this.deps.commands.updateSave(slot.id, { locked: box.checked });
    });
    label.append(box, icon("lock"), h("span", "mh-sl-lock-text", t(box.checked ? "slot.locked" : "slot.lock")));
    return label;
  }

  /** État dépendant du verrou : suppression désactivée, sauvegarde par-dessus refusée. */
  private applyLock(card: El | undefined, locked: boolean): void {
    if (!card) return;
    card.classList.toggle("mh-sl-card--locked", locked);
    const text = card.querySelector(".mh-sl-lock-text");
    if (text) text.textContent = t(locked ? "slot.locked" : "slot.lock");
    const del = card.querySelector<HTMLButtonElement>(".mh-sl-delete");
    if (del) del.disabled = locked;
    const save = card.querySelector<HTMLButtonElement>(".mh-sl-save");
    if (save) save.setAttribute("aria-disabled", locked ? "true" : "false");
  }

  private makeActions(slot: SaveSlot, index: number): El {
    const d = slot.data;
    const name = slotName(slot.id);
    const row = h("div", "mh-sl-actions");
    const label = this.mode === "save" ? t("slot.save") : t("slot.load");
    const main = this.makeButton(
      `mh-sl-btn mh-sl-primary ${this.mode === "save" ? "mh-sl-save" : "mh-sl-load"}`,
      () => void this.primaryAction(slot),
      label,
    );
    main.setAttribute("aria-label", t("slot.actionAria", { action: label, name }));
    main.dataset.focusKey = `card-${index}:main`;
    if (this.mode === "save" && d?.locked) main.setAttribute("aria-disabled", "true");
    row.appendChild(main);
    if (d) {
      const del = this.makeButton("mh-sl-btn mh-sl-delete", () => void this.deps.commands.deleteSave(slot.id));
      del.append(icon("delete"), t("slot.delete"));
      del.setAttribute("aria-label", t("slot.actionAria", { action: t("slot.delete"), name }));
      del.dataset.focusKey = `card-${index}:delete`;
      del.disabled = d.locked === true;
      row.append(this.makeLock(slot, index), del);
    }
    return row;
  }

  private makeButton(cls: string, onClick: () => void, text?: string): HTMLButtonElement {
    const btn = h("button", cls, text);
    btn.type = "button";
    btn.addEventListener("click", () => {
      if (this.deps.isInputEnabled()) onClick();
    });
    return btn;
  }

  // ── Actions ──

  /** Action principale d'une fiche : charger (avec confirmation) ou sauvegarder. */
  private async primaryAction(slot: SaveSlot): Promise<void> {
    const name = slotName(slot.id);
    if (this.mode === "load") {
      if (!slot.data) return;
      // Charger ne perd rien d'enregistré : *Oui* est présélectionné (HUD-05).
      if (await this.deps.confirm(t("slot.confirmLoad", { name }), { defaultButton: "yes" })) {
        await this.deps.commands.load(slot.id);
      }
      return;
    }
    if (slot.data?.locked) {
      this.deps.toast(t("toast.slotLockedOverwrite"));
      return;
    }
    // L'éventuelle confirmation d'écrasement (Non par défaut) est demandée par le player.
    await this.deps.commands.save(slot.id);
  }

  // ── Clavier et focus ──

  private onFocusIn(e: FocusEvent): void {
    const card = e.target instanceof Element ? e.target.closest<El>(".mh-sl-card") : null;
    if (!card) return;
    // Un clic maintenu donne le focus avant de sélectionner : l'aperçu ne change qu'au clic.
    if (e.target === card && !document.documentElement.dataset.mhKeyboard && card.matches(":hover")) return;
    const index = this.cards.indexOf(card);
    if (index >= 0) this.setCursor(index);
  }

  private setCursor(index: number): void {
    this.cursor = index;
    this.cards.forEach((c, i) => this.markSelected(c, i === index));
  }

  private markSelected(card: El, selected: boolean): void {
    card.tabIndex = selected ? 0 : -1;
    card.classList.toggle("mh-sl-card--selected", selected);
    if (selected) card.setAttribute("aria-current", "true");
    else card.removeAttribute("aria-current");
  }

  private onKeyDown(e: KeyboardEvent): void {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    const target = e.target instanceof HTMLElement ? e.target : null;
    if (!target || (target instanceof HTMLInputElement && target.type === "text")) return;
    const onCard = target.classList.contains("mh-sl-card");
    const inPager = this.pager.contains(target);

    if (e.key === "PageUp" || e.key === "PageDown") {
      e.preventDefault();
      const next = clampPage(this.page + (e.key === "PageDown" ? 1 : -1), this.perPage);
      this.goToPage(next, inPager ? `page-${next}` : `card-${this.cursor}`);
      return;
    }
    if (inPager && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      e.preventDefault();
      const next = clampPage(this.page + (e.key === "ArrowRight" ? 1 : -1), this.perPage);
      this.goToPage(next, `page-${next}`);
      return;
    }
    if (onCard && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      const next = this.cards.indexOf(target) + (e.key === "ArrowDown" ? 1 : -1);
      if (next < 0 || next >= this.perPage) return;
      this.setCursor(next);
      this.cards[next]?.focus();
      return;
    }
    if (onCard && e.key === "ArrowRight") {
      // De la liste vers l'aperçu : l'action principale.
      e.preventDefault();
      this.setCursor(this.cards.indexOf(target));
      target.querySelector<HTMLElement>(".mh-sl-primary")?.focus();
      return;
    }
    if (e.key === "ArrowLeft" && target.classList.contains("mh-sl-primary")) {
      e.preventDefault();
      target.closest<HTMLElement>(".mh-sl-card")?.focus();
      return;
    }
    if (onCard && e.key === "Enter") {
      e.preventDefault();
      const slot = this.pages[this.page - 1]?.[this.cards.indexOf(target)];
      if (slot && this.deps.isInputEnabled()) void this.primaryAction(slot);
    }
  }

  private activeFocusKey(): string | undefined {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || !this.element.contains(active)) return undefined;
    return active.dataset.focusKey;
  }

  /** Redonne le focus à l'élément portant cette clé, ou à défaut à sa fiche. */
  private focusKey(key: string): void {
    const find = (k: string): HTMLElement | null =>
      [...this.element.querySelectorAll<HTMLElement>("[data-focus-key]")].find((el) => el.dataset.focusKey === k) ?? null;
    const target = find(key) ?? find(key.split(":")[0]!);
    target?.focus({ preventScroll: true });
    // Sur téléphone les dernières pages dépassent la zone visible du sélecteur.
    if (target && this.pager.contains(target)) {
      target.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    }
  }
}

export function createSaveLoadScreen(deps: SaveLoadDeps): SaveLoadScreen {
  return new SaveLoadScreen(deps);
}
