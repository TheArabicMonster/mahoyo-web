/**
 * Contrat UI : écrans hors jeu, entrées utilisateur et commandes vers le player.
 */
import type { Ms, StageSnapshot } from "@/kag/events.js";
import type { ShortcutBindings } from "@/core/shortcuts.js";
import type { StoryGraph } from "@/core/story-graph.js";
import type { AudioSettings, DisplaySettings, MouseMode } from "@/renderer/types.js";

// ── Réglages et état du player ──

export type GameLanguage = "ja" | "en" | "fr";

export type GameSettings = {
  display: DisplaySettings;
  audio: AudioSettings;
  /** false = le skip s'arrête sur le texte non lu. */
  skipUnread: boolean;
  language: GameLanguage;
  shortcuts: ShortcutBindings;
  /**
   * Flowchart : true = révèle tous les nœuds (désactive l'anti-spoiler).
   * Défaut false : seules les scènes visitées sont dévoilées.
   */
  flowchartRevealAll: boolean;
};

export type PlayMode = "normal" | "auto" | "skip";

/** État du player poussé vers l'UI. */
export type PlayerStatus = {
  mode: PlayMode;
  inGame: boolean;
  userHidden: boolean;
  canRollback: boolean;
  /** Menu rapide verrouillé par le script (@lockquickmenu) : pas de sauvegarde ni de chargement. */
  quickMenuLocked: boolean;
  /** `@store enabled=false` : sauvegarde et chargement désactivés par le script (défaut true). */
  saveLoadEnabled: boolean;
  /** Avance automatique suspendue par le script (@pauseautomode) ; `mode` reste le choix du joueur. */
  autoPaused: boolean;
  /** Comportement du clic droit (menu direct ou masquer puis menu). */
  mouseMode: MouseMode;
  /** Masquer le curseur après inactivité. */
  autoHideCursor: boolean;
  /** Touche d'avance rapide choisie. */
  fastForwardKey: "enter" | "shift" | "ctrl";
  /** Portée de l'avance rapide (#382) : `all` ou pages déjà lues (`read`). */
  fastForwardScope?: "all" | "read";
  /** Le skip passe aussi le texte non lu (`GameSettings.skipUnread`). */
  skipUnread?: boolean;
  /** La page courante a-t-elle déjà été lue ? (portée `read`, #382) */
  pageRead?: boolean;
  /** Raccourcis actifs, poussés avec le statut pour être disponibles en jeu. */
  shortcuts: ShortcutBindings;
};

export type SlotId = number | "quick" | "auto";

// ── Commandes UI → player ──

/**
 * Commandes que l'UI peut envoyer au player.
 *
 * Le player DOIT appeler `audio.unlock()` de façon synchrone dans les handlers
 * `advance`, `startScript` et `load` pour respecter la politique autoplay.
 */
/** Cible de préchargement prédictif sur intention UI (survol Titre, Flowchart, Charger). */
export type PrefetchTarget =
  | { file: string; label?: string; scene?: StageSnapshot["scene"] }
  | { slot: SlotId };

export interface PlayerCommands {
  /** Clic, Espace, Entrée. Le player décide : hurry, avancer, ou rien. */
  advance(): void;
  /** Avance rapide (touche maintenue) ; true si l'appui a été consommé. */
  hurryText(): boolean;
  setMode(mode: PlayMode): void;
  toggleUserHide(): void;
  rollback(): void;
  choose(index: number): void;

  // Navigation
  startScript(file: string, label?: string): void;
  openScreen(screen: OverlayScreen): void;
  closeScreen(): void;
  returnToTitle(): void;

  // Sauvegardes
  save(slot: SlotId): Promise<void>;
  load(slot: SlotId): Promise<void>;
  deleteSave(slot: SlotId): Promise<void>;
  /**
   * Met à jour le commentaire et/ou le verrou d'un emplacement (HUD-10, #196), y compris verrouillé
   * (c'est ainsi qu'on le déverrouille), puis rafraîchit l'écran de sauvegarde/chargement.
   */
  updateSave(slot: SlotId, patch: SaveMetaUpdate): Promise<void>;

  // Système
  updateSettings(patch: Partial<GameSettings>): void;
  resetSettings(): void;
  toggleFullscreen(): void;
  /** Rejoue à la suite les voix d'une page de l'historique. */
  replayVoices?(voices: readonly string[]): void;
  /** Joue un bip de test au volume SE courant. */
  testSe(): void;
  /** Coupe ou relance la musique du titre (la galerie sonore a son propre lecteur). */
  setTitleMusic?(on: boolean): void;
  /** Préchargement opportuniste sur intention UI (survol / focus Titre, Flowchart, Charger). */
  prefetchTarget?(target: PrefetchTarget): void;
}

// ── Données affichées ──

export type ScriptSummary = {
  id: string;
  label: string;
  file: string;
  arc: string;
};

/** Arête de choix prise : scripts uniquement, jamais le libellé de l'option. */
export type TakenChoice = { from: string; to: string };

/**
 * Progression par scène (script) pour le flowchart. Persistée dans `mahoyo.story-progress`.
 * Données anciennes ou partielles : les champs absents valent vide.
 */
export type StoryProgress = {
  /** Scripts ouverts au moins une fois. */
  visited: readonly string[];
  /** Scripts lus jusqu'au `@return`. */
  finished: readonly string[];
  /** Arêtes de choix prises (script d'origine -> script cible). */
  choices: readonly TakenChoice[];
  /** Scripts terminaux (fins) atteints. */
  endings: readonly string[];
};

/** Métadonnées d'un emplacement modifiables par le joueur (commentaire, verrou). */
export type SaveMetaUpdate = { customName?: string; comment?: string; locked?: boolean };

export type SaveSlot = {
  id: SlotId;
  /** null = slot vide. */
  data: {
    scriptFile: string;
    timestamp: number;
    previewText: string;
    thumbnailUrl: string | null;
    stage: StageSnapshot;
    /** Titre de scène de la fiche (absent : nom du fichier de script). Ajout optionnel (HUD-10, #196). */
    sceneTitle?: string;
    /** Commentaire du joueur (absent : aucun). */
    comment?: string;
    /** Nom choisi par le joueur, indépendant du chapitre. */
    customName?: string;
    /** Emplacement verrouillé : écrasement et suppression refusés (absent : non). */
    locked?: boolean;
  } | null;
};

/** Ce que le menu « Pause » rappelle de la partie en cours. */
export type PauseInfo = {
  /** Image de la scène sans texte (URL `data:`), ou `null` si la capture a échoué. */
  image: Promise<string | null>;
  scriptFile: string;
  sceneTitle?: string;
  /** Dernière page de texte lue. */
  quote: string;
  /** Pages de lecture terminées sur le parcours principal. */
  storyPages?: { read: number; total: number };
  /** Pages lues dans les scènes du chapitre courant. */
  chapterPages?: { read: number; total: number };
  /** Pages de texte lues / total de la scène active. */
  pages?: { read: number; total: number };
};

export type BacklogEntry = {
  text: string;
  /** Voix installées de la page, dans l'ordre de lecture (absent = rien à réécouter). */
  voices?: readonly string[];
};

// ── Écrans ──

export type OverlayScreen = "pause" | "save" | "load" | "settings" | "backlog" | "flowchart";

/** Vue déclarative : l'UI affiche exactement ce qu'on lui donne. */
export type UIView =
  | {
      screen: "title";
      scripts: readonly ScriptSummary[];
      hasContinue: boolean;
      /** Reprise automatique, rappelée sous « Continuer ». */
      resume?: { scriptFile: string; sceneTitle?: string; timestamp: number };
      /**
       * `ScriptSummary.id` des chapitres déverrouillés pour Extra > Archive (règle : `unlockedChapterIds`).
       * Absent : tous les chapitres sont proposés.
       */
      unlockedChapters?: readonly string[];
      /** Réglages rapides en haut à droite (son coupé, langue). Absent : pas de commandes. */
      quick?: { audio: GameSettings["audio"]; language: GameLanguage; languages: readonly GameLanguage[] };
    }
  | { screen: "game" }
  | { screen: "pause"; info?: PauseInfo }
  | { screen: "save" | "load"; slots: readonly SaveSlot[] }
  | { screen: "settings"; settings: Readonly<GameSettings>; availableLanguages: readonly GameLanguage[] }
  | { screen: "backlog"; entries: readonly BacklogEntry[] }
  | {
      screen: "flowchart";
      /** Chapitres (titres des groupes) ; `id` = `story-chain.json.chapters[].id`. */
      scripts: readonly ScriptSummary[];
      /** Identifiant du script en cours (nom sans extension, minuscules) ; null au titre. */
      currentScript: string | null;
      /** Progression par scène (cumulative, indépendante de la sauvegarde chargée). */
      story: StoryProgress;
      /**
       * Graphe de scénario (`story-graph.json`, local et jamais commité). Absent ou `null` : l'écran
       * affiche un état vide (utilisateur sans assets, CI).
       */
      graph?: StoryGraph | null;
      /** `GameSettings.flowchartRevealAll` : true = tout révéler. Absent = anti-spoiler actif. */
      revealAll?: boolean;
      /** URL de la vignette d'une clé d'image du manifeste (`GraphNode.thumb`), ou `null` si absente. */
      thumbnail?: (key: string) => string | null;
    };

/** Action confirmée : la boîte en tire les libellés et l'icône de ses deux boutons. */
export type ConfirmAction = "returnToTitle" | "overwriteSave" | "deleteSave" | "load" | "skipRead" | "reset" | "replay";

/** Options de `UIManager.confirm` (HUD-05, #190). */
export interface ConfirmOptions {
  /**
   * Bouton présélectionné : `"no"` (défaut) pour une action destructrice (retour au titre, suppression,
   * écrasement), `"yes"` pour une action sans perte (charger).
   */
  defaultButton?: "yes" | "no";
  /** Absente : boutons génériques Oui / Non. */
  action?: ConfirmAction;
}

export interface ToastAction {
  /** Libellé explicite du bouton d'action affiché dans le toast. */
  label: string;
  /** Déclenché au clic sur le bouton avant fermeture du toast. */
  onClick: () => void;
}

export interface UIManager {
  /** Commandes injectées une seule fois. Installe aussi les listeners clavier et souris. */
  init(root: HTMLElement, commands: PlayerCommands): void;

  show(view: UIView): void;

  /** Mise à jour des indicateurs (auto, skip, rollback…). */
  setStatus(status: Readonly<PlayerStatus>): void;

  /** Affiche les choix. La sélection passe par `commands.choose`. */
  showChoices(options: readonly string[]): void;
  hideChoices(): void;

  /** Boîte de confirmation. Sans option, *Non* est présélectionné (actions destructrices). */
  confirm(message: string, options?: ConfirmOptions): Promise<boolean>;
  toast(message: string, duration?: Ms, action?: ToastAction): void;

  /** Bloque les entrées (chargement en cours). */
  setInputEnabled(enabled: boolean): void;

  dispose(): void;
}
