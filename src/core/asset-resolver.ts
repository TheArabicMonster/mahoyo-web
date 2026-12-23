/**
 * Résolution des URLs d'assets à partir des références logiques KAG.
 *
 * Les scripts KAG utilisent des noms d'assets sans extension et avec une casse
 * variable. Cette couche normalise les clés (via `storageKey`) et résout
 * l'URL finale.
 *
 * Deux modes :
 * - **Sans manifest** : convention de dossiers (`/assets/bg/<key>.webp`, etc.).
 *   Utilisé par la démo et les scripts non traités par le pipeline.
 * - **Avec manifest** : le manifest généré par le pipeline mappe les clés
 *   vers les URLs réelles. Permet de gérer les extensions variables
 *   (`.webp`, `.png`, `.ogg`, `.wav`) et les assets dans des dossiers
 *   non standard.
 */

import { isSolidColor, storageKey } from "./storage-key.js";
import { createLanguageImageLookup, type LanguageImages } from "./language-images.js";
import type { VoiceTable } from "./voice-index.js";
import type {
  AssetKind,
  AssetManifest,
} from "./asset-manifest.js";
import {
  foldKey,
  listAudio,
  listImages,
  lookupAudio as lookupAud,
  lookupImage as lookupImg,
  lookupImageThumb as lookupThumb,
  lookupScenario as lookupScn,
} from "./asset-manifest.js";

/** Entrée d'image résolue : clé du manifeste, URL complète (baseUrl comprise), kind et source. */
export type ResolvedImageEntry = {
  key: string;
  url: string;
  kind: AssetKind;
  source: string;
};

/** Entrée audio résolue (galerie sonore, HUD-16 / #209) : URL complète et métadonnées utilisateur. */
export type ResolvedAudioEntry = {
  key: string;
  url: string;
  kind: AssetKind;
  source: string;
  title?: string;
  composer?: string;
};

export type AssetResolver = {
  /** Résout une image de background. */
  background(storage: string): string;
  /** Résout une image de sprite / layer. */
  image(storage: string): string;
  /** Résout une image de rule pour les transitions. */
  rule(storage: string): string;
  /**
   * Résout une image d'interface (cadre, fond, illustration de titre…) : l'URL complète si la clé
   * figure au manifest, sinon `null`. Sans manifest, aucune convention de dossier n'est tentée :
   * une image d'interface est facultative, son absence est normale (repli CSS) et ne déclenche
   * ni avertissement ni requête (#189).
   */
  uiImage(key: string): string | null;
  /** Miniature légère dédiée (ex. Flowchart `thumbs/…webp`), repli sur `uiImage(key)`. */
  thumbnail?(key: string): string | null;
  /**
   * Toutes les images du manifeste, avec leur URL résolue (galerie CG, HUD-15 / #208).
   * Sans manifeste : liste vide (le repli par convention ne permet pas de lister les fichiers).
   */
  imageEntries(): readonly ResolvedImageEntry[];
  /**
   * Tous les sons du manifeste, avec leur URL résolue et leurs métadonnées utilisateur
   * (galerie sonore, HUD-16 / #209). Sans manifeste : liste vide.
   */
  audioEntries(): readonly ResolvedAudioEntry[];
  /** L'audio `storage` est-il présent dans le manifeste ? (faux = ne pas précharger, #394) */
  hasAudio(storage: string): boolean;
  /** Des voix sont-elles installées (`npm run voices`) ? */
  hasVoices?(): boolean;
  /** Langue du jeu : active les variantes traduites des images de cette langue. */
  setLanguage?(language: string): void;
  /** Taille native d'une image de langue ; `null` pour une image du manifest. */
  imageSize?(storage: string): { width: number; height: number } | null;
  /** Taille connue de l'audio dans le manifeste, en octets (`null` si inconnue). */
  audioSize(storage: string): number | null;
  /** Résout un fichier BGM. */
  bgm(storage: string): string;
  /** Résout un fichier SE. */
  se(storage: string): string;
  /** Résout un fichier de script .ks. */
  scenario(storage: string): string;
  /** Résout un fichier de script .ks dans une langue traduite. */
  translatedScenario(storage: string, language: string): string;
  /** URL de l'index d'une langue (`lang/<language>/index.json`). */
  languageIndex(language: string): string;
  /** URL de la table d'enchaînement des scripts (`story-chain.json`). */
  chain(): string;
  /** URL du graphe de scénario du flowchart (`story-graph.json`, généré par `npm run chain`). */
  graph(): string;
  /** URL des libellés de choix traduits du flowchart (`lang/<language>/choices.json`, facultatif). */
  choiceLabels(language: string): string;
  /** URL des timelines d'animation extraites des scripts (`timelines.json`). */
  timelines(): string;
  /**
   * Signale qu'un asset est introuvable (échec de chargement constaté côté
   * navigateur). Un seul avertissement par asset, quel que soit le nombre
   * d'appels (#143).
   */
  reportMissing(kind: MissingAssetKind, storage: string): void;
};

/** Type d'asset pour les avertissements d'assets absents. */
export type MissingAssetKind = "image" | "audio";

export type AssetResolverOptions = {
  /** Chemin de base pour tous les assets (défaut: "/assets"). */
  baseUrl: string;
  /** Manifest optionnel généré par le pipeline. */
  manifest?: AssetManifest;
  /** Images propres aux traductions installées (`lang/<langue>/images.json`). */
  languageImages?: readonly LanguageImages[];
  /** Voix installées par l'utilisateur (`voices.json`). */
  voices?: VoiceTable | null;
  /**
   * Appelé une seule fois par asset absent (défaut : `console.warn`), pour ne pas inonder la
   * console à chaque étape (#143).
   */
  onMissing?: (kind: MissingAssetKind, key: string) => void;
};

export function createAssetResolver(options: Partial<AssetResolverOptions> = {}): AssetResolver {
  const baseUrl = options.baseUrl ?? "/assets";
  const manifest = options.manifest;
  const languageImage = createLanguageImageLookup(options.languageImages ?? []);
  const voices = options.voices;
  let language = "";
  const reported = new Set<string>();
  const onMissing =
    options.onMissing ??
    ((kind: MissingAssetKind, key: string) => {
      console.warn(`Asset introuvable (${kind === "image" ? "image" : "audio"}) : ${key}`);
    });

  function reportMissing(kind: MissingAssetKind, storage: string): void {
    const key = storageKey(storage);
    if (key === "") return;
    if (kind === "image" && isSolidColor(storage)) return;
    const id = `${kind}:${key}`;
    if (reported.has(id)) return;
    reported.add(id);
    onMissing(kind, key);
  }

  /**
   * Résout une clé via le manifest, ou retombe sur la convention de dossiers.
   *
   * Les couleurs unies (`black`, `white`, `red`…) passent aussi par le manifest : le pipeline
   * en génère un fichier (`bg/white.png`). Les ignorer menait à `bg/white.webp`, inexistant :
   * le fond blanc d'un flash s'affichait noir (#134).
   */
  function resolveImage(storage: string, kind: "bg" | "image" | "rule", ext: string): string {
    const key = storageKey(storage);
    // Image propre à la traduction : exacte, donc avant les replis approchés du manifest.
    const translated = languageImage(storage, language);
    if (translated) return `${baseUrl}/${translated.url}`;
    // Puis le manifest.
    const url = lookupImg(manifest, key);
    if (url) return `${baseUrl}/${url}`;
    // Absent du manifest : un seul avertissement, puis repli par convention.
    if (manifest) reportMissing("image", storage);
    return `${baseUrl}/${kind}/${key}.${ext}`;
  }

  /**
   * Repli audio ordonné (#354), sans ambiguïté :
   * 1. clé exacte (casse comprise, telle que fournie) ;
   * 2. extension audio retirée (`.ogg`, `.wav`, `.mp3`, `.opus`) ;
   * 3. casse/NFKC/espaces (comme les images), en comptant les correspondances : une seule → OK,
   *    plusieurs → on **ne choisit pas au hasard** (absence signalée, exact prioritaire car testé
   *    avant).
   * Les clés de manifeste portant elles-mêmes une extension audio sont également rapprochées.
   */
  function resolveAudioUrl(storage: string): string | null {
    const voice = voices?.get(storageKey(storage));
    if (voice) return voice;
    if (!manifest) return null;
    const audio = manifest.audio;
    const raw = storage.trim().replace(/^["']|["']$/g, "");
    const stripExt = (value: string): string => value.replace(/\.(ogg|wav|mp3|opus)$/i, "");

    // 1–2. Clé exacte, puis extension retirée.
    for (const attempt of [raw, stripExt(raw)]) {
      if (audio[attempt]?.url) return audio[attempt]!.url;
    }

    // 3. Repli casse/NFKC/espaces, avec comptage des candidats.
    const wanted = new Set([foldKey(raw), foldKey(stripExt(raw))]);
    const matches: { key: string; url: string }[] = [];
    for (const [key, entry] of Object.entries(audio)) {
      if (!entry?.url) continue;
      const folded = foldKey(key);
      const foldedNoExt = foldKey(stripExt(key));
      if (wanted.has(folded) || wanted.has(foldedNoExt)) matches.push({ key, url: entry.url });
    }
    if (matches.length === 1) return matches[0]!.url;
    if (matches.length > 1) {
      // Ambiguïté : priorité à l'exact, déjà testée ci-dessus ; on ne choisit pas au hasard et
      // l'appelant signale l'absence (un seul avertissement via `reportMissing`).
      return null;
    }
    return null;
  }

  function resolveAudio(storage: string, kind: "bgm" | "se", ext: string): string {
    const key = storageKey(storage);
    const url = resolveAudioUrl(storage);
    if (url) return `${baseUrl}/${url}`;
    if (manifest) reportMissing("audio", storage);
    return `${baseUrl}/${kind}/${key}.${ext}`;
  }

  return {
    background(storage: string): string {
      return resolveImage(storage, "bg", "webp");
    },
    image(storage: string): string {
      return resolveImage(storage, "image", "webp");
    },
    rule(storage: string): string {
      return resolveImage(storage, "rule", "png");
    },
    hasVoices(): boolean {
      return (voices?.size ?? 0) > 0;
    },
    setLanguage(value: string): void {
      language = value;
    },
    imageSize(storage: string): { width: number; height: number } | null {
      const image = languageImage(storage, language);
      return image && { width: image.width, height: image.height };
    },
    hasAudio(storage: string): boolean {
      if (voices?.has(storageKey(storage))) return true;
      if (!manifest) return true; // sans manifeste, on ne peut pas savoir : convention
      return lookupAud(manifest, storageKey(storage)) !== null;
    },
    audioSize(storage: string): number | null {
      if (!manifest) return null;
      const entry = manifest.audio[storageKey(storage)];
      return typeof entry?.size === "number" ? entry.size : null;
    },
    bgm(storage: string): string {
      return resolveAudio(storage, "bgm", "ogg");
    },
    se(storage: string): string {
      return resolveAudio(storage, "se", "ogg");
    },
    uiImage(key: string): string | null {
      const url = lookupImg(manifest, storageKey(key));
      return url ? `${baseUrl}/${url}` : null;
    },
    thumbnail(key: string): string | null {
      const k = storageKey(key);
      const thumb = lookupThumb(manifest, k);
      if (thumb) return `${baseUrl}/${thumb}`;
      const url = lookupImg(manifest, k);
      return url ? `${baseUrl}/${url}` : null;
    },
    imageEntries(): ResolvedImageEntry[] {
      // Aucune URL sans manifeste : on ne peut pas lister les fichiers par convention.
      return listImages(manifest).map((entry) => ({ ...entry, url: `${baseUrl}/${entry.url}` }));
    },
    audioEntries(): ResolvedAudioEntry[] {
      return listAudio(manifest).map((entry) => ({ ...entry, url: `${baseUrl}/${entry.url}` }));
    },
    scenario(storage: string): string {
      const key = storageKey(storage);
      const url = lookupScn(manifest, key);
      if (url) return `${baseUrl}/${url}`;
      // Sans manifest, on garde le .ks.
      return `${baseUrl}/scenario/${key}.ks`;
    },
    translatedScenario(storage: string, language: string): string {
      const key = storageKey(storage);
      // Sans manifest, on garde le .ks.
      return `${baseUrl}/lang/${language}/scenario/${key}.ks`;
    },
    languageIndex(language: string): string {
      return `${baseUrl}/lang/${language}/index.json`;
    },
    chain(): string {
      return `${baseUrl}/story-chain.json`;
    },
    graph(): string {
      return `${baseUrl}/story-graph.json`;
    },
    choiceLabels(language: string): string {
      return `${baseUrl}/lang/${language}/choices.json`;
    },
    timelines(): string {
      return `${baseUrl}/timelines.json`;
    },
    reportMissing,
  };
}
