/**
 * Images livrées avec une traduction : images absentes du jeu d'origine et variantes traduites.
 *
 * Seules les images appelées par les scripts installés sont converties, dans
 * `lang/<langue>/image/`, avec un index `lang/<langue>/images.json` lu par le player
 * (`src/core/language-images.ts`). Les images du jeu ne sont jamais modifiées.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { basename, extname, join } from "path";
import { foldKey } from "../src/core/asset-manifest.js";
import type { AssetManifest } from "../src/core/asset-manifest.js";
import { readImageSize } from "../src/core/image-dimensions.js";
import type { LanguageImages } from "../src/core/language-images.js";
import { storageKey } from "../src/core/storage-key.js";
import { buildSpriteMeta, parseKagTags, readTlgTagsBytes } from "./sprite-meta-lib.js";
import { decodeTlg, encodePng } from "./tlg-decode.js";
import { encodePngToWebp, type WebpEncoderKind } from "./webp.js";

export const IMAGE_EXTENSIONS = /\.(tlg|png|jpe?g)$/i;

const imageKey = (path: string): string => foldKey(storageKey(basename(path)));

/** Clés repliées de toutes les valeurs d'attributs des commandes d'un script (sur-ensemble des images). */
export function referencedKeys(scripts: Iterable<string>): Set<string> {
  const keys = new Set<string>();
  for (const text of scripts) {
    for (const line of text.split(/\r?\n/)) {
      const commands = line.startsWith("@") ? [line] : (line.match(/\[[^\]]+\]/g) ?? []);
      for (const command of commands) {
        for (const [, value] of command.matchAll(/=\s*("[^"]*"|'[^']*'|[^\s\]]+)/g)) {
          const key = foldKey(storageKey(value!));
          if (key) keys.add(key);
        }
      }
    }
  }
  return keys;
}

/** Garde les images appelées par les scripts et les bandes d'expression `-mono` de ces images. */
export function selectReferencedImages(paths: readonly string[], references: ReadonlySet<string>): string[] {
  return paths.filter((path) => {
    if (!IMAGE_EXTENSIONS.test(path)) return false;
    const key = imageKey(path);
    return references.has(key) || references.has(key.replace(/-mono$/, ""));
  });
}

export type LanguageImagesReport = {
  index: LanguageImages;
  /** Images absentes du jeu d'origine. */
  added: number;
  /** Variantes traduites d'images du jeu. */
  replaced: number;
  failed: { file: string; reason: string }[];
};

/** Convertit les images retenues et écrit `images.json`. */
export async function installLanguageImages(options: {
  language: string;
  files: readonly string[];
  /** Dossier `lang/<langue>` de l'installation. */
  outDir: string;
  manifest: AssetManifest;
  encoder: WebpEncoderKind | null;
}): Promise<LanguageImagesReport> {
  const { language, files, outDir, manifest, encoder } = options;
  const existing = new Set(Object.keys(manifest.images).map(foldKey));
  const imageDir = join(outDir, "image");
  rmSync(imageDir, { recursive: true, force: true });
  mkdirSync(imageDir, { recursive: true });

  const index: LanguageImages = { version: 1, language, images: {} };
  const tags = new Map<string, Record<string, string>>();
  const failed: LanguageImagesReport["failed"] = [];
  let added = 0;
  let replaced = 0;

  // Deux formats pour une même image : le TLG prime (transparence).
  const byKey = new Map<string, string>();
  for (const file of files) {
    const key = storageKey(basename(file));
    if (!byKey.has(key) || /\.tlg$/i.test(file)) byKey.set(key, file);
  }

  for (const [key, file] of byKey) {
    const name = basename(file);
    try {
      const data = readFileSync(file);
      let output: string;
      let size: { width: number; height: number } | null;
      if (/\.tlg$/i.test(name)) {
        const image = decodeTlg(data);
        size = { width: image.width, height: image.height };
        const png = encodePng(image.width, image.height, image.rgba);
        output = `${key}.${encoder ? "webp" : "png"}`;
        if (encoder) await encodePngToWebp(png, join(imageDir, output), { lossless: true, quality: 100 }, encoder);
        else writeFileSync(join(imageDir, output), png);
      } else {
        size = readImageSize(data);
        if (!size) throw new Error("dimensions illisibles");
        output = `${key}${extname(name).toLowerCase()}`;
        copyFileSync(file, join(imageDir, output));
      }
      const replaces = existing.has(foldKey(key));
      index.images[key] = { url: `lang/${language}/image/${output}`, ...size, ...(replaces ? { replaces } : {}) };
      if (replaces) {
        replaced++;
        continue;
      }
      added++;
      const bytes = readTlgTagsBytes(data);
      const parsed = bytes && parseKagTags(bytes);
      if (parsed) tags.set(name.replace(/\.[^.]+$/, ""), parsed);
    } catch (err) {
      failed.push({ file: name, reason: err instanceof Error ? err.message : String(err) });
    }
  }

  for (const [key, meta] of Object.entries(buildSpriteMeta(tags).sprites)) {
    const image = index.images[key];
    if (image) image.meta = meta;
  }
  writeFileSync(join(outDir, "images.json"), JSON.stringify(index, null, 2), "utf-8");
  return { index, added, replaced, failed };
}

/** Manifest complété par les images d'une langue (contrôle des ressources manquantes). */
export function withLanguageImages(manifest: AssetManifest, index: LanguageImages): AssetManifest {
  const images = { ...manifest.images };
  for (const [key, { url }] of Object.entries(index.images)) images[key] ??= { url, source: url, kind: "image" };
  return { ...manifest, images };
}

/** Lit l'index déjà installé, s'il existe. */
export function readInstalledLanguageImages(outDir: string): LanguageImages | null {
  const path = join(outDir, "images.json");
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf-8")) as LanguageImages) : null;
}
