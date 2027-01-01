/**
 * Sprites composés (#426) : expressions `|x` et corrections de position du moteur d'origine
 * (`data/override/compositionlayer.tjs`), à partir de `sprite-meta.json` (généré depuis les tags TLG
 * de l'utilisateur par `npm run assets:sprite-meta`).
 *
 * - Placement : `left = center − w/2 − centerCorrect`, `top = vcenter − h/2 − verticalCorrect`,
 *   soit une ancre image `(w/2 + centerCorrect, h/2 + verticalCorrect)` posée sur `(center, vcenter)`.
 * - Expression : la case `names.indexOf(partie)` de la bande `<base>-mono` est **copiée** (alpha
 *   compris, comme `copyRect`) en `(left, top)` sur l'image de base.
 */
import { storageKey } from "@/core/storage-key.js";

export type MonoStrip = { left: number; top: number; width: number; height: number; names: string[] };

export type SpriteMetaEntry = {
  centerCorrect?: number;
  verticalCorrect?: number;
  groundLevel?: number;
  monoList?: string[];
  mono?: MonoStrip;
};

export type SpriteMetaManifest = {
  version: 1;
  generatedAt?: string;
  sprites: Record<string, SpriteMetaEntry>;
};

export type SpriteMetaTable = Record<string, SpriteMetaEntry>;

export function spriteMetaFor(table: SpriteMetaTable | undefined, storage: string): SpriteMetaEntry | null {
  if (!table) return null;
  return table[storageKey(storage)] ?? null;
}

/**
 * Ancre moteur exacte (px dans l'image) si les corrections sont connues, sinon null
 * (le renderer garde alors ses ancres de repli).
 */
export function metaAnchor(
  meta: SpriteMetaEntry | null,
  size: { width: number; height: number },
): { x: number; y: number } | null {
  if (!meta || (meta.centerCorrect === undefined && meta.verticalCorrect === undefined)) return null;
  return {
    x: size.width / 2 + (meta.centerCorrect ?? 0),
    y: size.height / 2 + (meta.verticalCorrect ?? 0),
  };
}

/**
 * Case de la bande `-mono` à copier pour ces parties (la dernière partie connue l'emporte, comme le
 * moteur qui les applique dans l'ordre). Null si aucune partie n'est une expression connue ou si
 * c'est l'expression par défaut (case 0, déjà présente sur l'image de base).
 */
export function monoFrameFor(meta: SpriteMetaEntry | null, parts: readonly string[] | undefined): number | null {
  if (!meta?.mono || !parts || parts.length === 0) return null;
  let frame: number | null = null;
  for (const part of parts) {
    const idx = meta.mono.names.indexOf(part);
    if (idx > 0) frame = idx;
  }
  return frame;
}

/** Clé de cache d'une composition (image de base + case d'expression). */
export function compositionKey(storage: string, frame: number): string {
  return `${storageKey(storage)}#${frame}`;
}

type LoadImage = (url: string) => Promise<HTMLImageElement>;

function defaultLoadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = "async";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`image introuvable : ${url}`));
    img.src = url;
  });
}

/**
 * Compose et met en cache les images d'expression (URL `blob:`), bornées en nombre (LRU).
 * `request` est idempotent : la première demande lance la composition, `onReady` est appelé une fois
 * l'URL disponible.
 */
export class SpriteComposer {
  private readonly ready = new Map<string, string>();
  private readonly pending = new Map<string, Promise<string | null>>();

  constructor(
    private readonly maxEntries = 64,
    private readonly loadImage: LoadImage = defaultLoadImage,
  ) {}

  get(key: string): string | undefined {
    const url = this.ready.get(key);
    if (url !== undefined) {
      // LRU : remet l'entrée en fin d'ordre d'insertion.
      this.ready.delete(key);
      this.ready.set(key, url);
    }
    return url;
  }

  request(key: string, baseUrl: string, monoUrl: string, strip: MonoStrip, frame: number, onReady: () => void): void {
    if (this.ready.has(key) || this.pending.has(key)) return;
    const job = this.compose(baseUrl, monoUrl, strip, frame)
      .then((url) => {
        this.pending.delete(key);
        if (url) {
          this.ready.set(key, url);
          this.evict();
          onReady();
        }
        return url;
      })
      .catch((error) => {
        console.debug("Composition du sprite impossible", error instanceof Error ? error.name : "Erreur");
        this.pending.delete(key);
        return null;
      });
    this.pending.set(key, job);
  }

  private evict(): void {
    while (this.ready.size > this.maxEntries) {
      const oldest = this.ready.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      const url = this.ready.get(oldest);
      this.ready.delete(oldest);
      if (url) URL.revokeObjectURL(url);
    }
  }

  private async compose(baseUrl: string, monoUrl: string, strip: MonoStrip, frame: number): Promise<string | null> {
    const [base, mono] = await Promise.all([this.loadImage(baseUrl), this.loadImage(monoUrl)]);
    const canvas = document.createElement("canvas");
    canvas.width = base.naturalWidth;
    canvas.height = base.naturalHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(base, 0, 0);
    // copyRect du moteur : remplace les pixels (alpha compris) de la zone du visage.
    ctx.clearRect(strip.left, strip.top, strip.width, strip.height);
    ctx.drawImage(mono, frame * strip.width, 0, strip.width, strip.height, strip.left, strip.top, strip.width, strip.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    return blob ? URL.createObjectURL(blob) : null;
  }
}
