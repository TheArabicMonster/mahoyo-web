/**
 * Images propres à une traduction (`lang/<langue>/images.json`), installées par `npm run translation`.
 *
 * Deux usages :
 * - image **absente** du jeu d'origine mais appelée par les scripts traduits : toujours active ;
 * - **variante traduite** d'une image existante (titre de chapitre, carte…) : active seulement quand
 *   cette langue est choisie.
 */
import { foldKey } from "./asset-manifest.js";
import { storageKey } from "./storage-key.js";
import type { SpriteMetaEntry } from "@/renderer/sprite-compose.js";

export type LanguageImage = {
  /** URL relative au dossier d'assets (`lang/fr/image/<clé>.webp`). */
  url: string;
  width: number;
  height: number;
  /** Variante traduite d'une image du manifest (réservée à la langue). */
  replaces?: boolean;
  /** Métadonnées de composition (ancre, visages) d'un sprite absent du jeu d'origine. */
  meta?: SpriteMetaEntry;
};

export type LanguageImages = {
  version: 1;
  language: string;
  /** Clé `storageKey` → image. */
  images: Record<string, LanguageImage>;
};

/** Valide un fichier désérialisé ; `null` si la forme est incorrecte. */
export function parseLanguageImages(data: unknown): LanguageImages | null {
  if (typeof data !== "object" || data === null) return null;
  const d = data as Partial<LanguageImages>;
  if (d.version !== 1 || typeof d.language !== "string" || typeof d.images !== "object" || d.images === null) return null;
  const images: Record<string, LanguageImage> = {};
  for (const [key, image] of Object.entries(d.images)) {
    if (typeof image?.url === "string" && image.width > 0 && image.height > 0) images[key] = image;
  }
  return { version: 1, language: d.language, images };
}

export type LanguageImageLookup = (storage: string, language: string) => LanguageImage | null;

/** Recherche exacte (clé repliée) dans les images de toutes les langues installées. */
export function createLanguageImageLookup(sets: readonly LanguageImages[]): LanguageImageLookup {
  const byKey = new Map<string, { language: string; image: LanguageImage }[]>();
  for (const { language, images } of sets) {
    for (const [key, image] of Object.entries(images)) {
      const folded = foldKey(key);
      byKey.set(folded, [...(byKey.get(folded) ?? []), { language, image }]);
    }
  }
  return (storage, language) => {
    const candidates = byKey.get(foldKey(storageKey(storage)));
    if (!candidates) return null;
    const own = candidates.find((candidate) => candidate.language === language);
    return (own ?? candidates.find((candidate) => !candidate.image.replaces))?.image ?? null;
  };
}
