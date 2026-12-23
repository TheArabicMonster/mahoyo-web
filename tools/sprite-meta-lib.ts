/**
 * Métadonnées des sprites composés (#426), lues dans les **tags des fichiers TLG** de l'utilisateur.
 *
 * Le moteur d'origine (`data/override/compositionlayer.tjs`) compose un sprite à partir de :
 * - l'image de base (`山城01(近)`) dont les tags donnent `monoList` (noms des expressions),
 *   `centerCorrect`, `verticalCorrect` et `groundLevel` ;
 * - la bande `<base>-mono` (`山城01(近)-mono`) dont les tags donnent `left`, `top`, `width`,
 *   `height` et `names` : la case `i` (largeur `width`) est l'expression `names[i]`, la case 0 étant
 *   l'expression par défaut. Le moteur la **copie** (sans fusion) en `(left, top)` sur la base.
 *
 * Placement moteur : `left = center − w/2 − centerCorrect`, `top = vcenter − h/2 − verticalCorrect`.
 *
 * Format des tags (section `tags` du conteneur `TLG0.0\0sds`) : suite de `n:nom=m:valeur,`.
 * Les fichiers extraits des archives peuvent rester chiffrés par XOR d'un octet ; la clé peut
 * changer en cours de fichier. La section `tags` est donc localisée par un motif invariant au XOR
 * (différences entre octets consécutifs de « tags ») puis déchiffrée avec sa propre clé.
 *
 * Aucune donnée n'est versionnée : le fichier `sprite-meta.json` est généré dans les assets locaux.
 */
import { storageKey } from "../src/core/storage-key.js";

export type MonoStrip = {
  /** Position de collage de l'expression sur l'image de base (px). */
  left: number;
  top: number;
  /** Taille d'une case de la bande. */
  width: number;
  height: number;
  /** Nom de l'expression de chaque case (case 0 = défaut, nom vide). */
  names: string[];
};

export type SpriteMetaEntry = {
  centerCorrect?: number;
  verticalCorrect?: number;
  groundLevel?: number;
  monoList?: string[];
  mono?: MonoStrip;
  /** Corrections déduites par `sprite-align` : le TLG n'a pas de tags. */
  estimated?: boolean;
};

export type SpriteMetaManifest = {
  version: 1;
  generatedAt: string;
  /** Clé `storageKey` de l'image de base → métadonnées. */
  sprites: Record<string, SpriteMetaEntry>;
};

const SDS_MAGIC = [0x54, 0x4c, 0x47, 0x30, 0x2e, 0x30, 0x00, 0x73, 0x64, 0x73, 0x1a]; // "TLG0.0\0sds\x1a"
const TAGS = [0x74, 0x61, 0x67, 0x73]; // "tags"

function u32le(bytes: Uint8Array, at: number, key: number): number {
  return (
    ((bytes[at]! ^ key) |
      ((bytes[at + 1]! ^ key) << 8) |
      ((bytes[at + 2]! ^ key) << 16) |
      ((bytes[at + 3]! ^ key) << 24)) >>>
    0
  );
}

/** Clé XOR majoritaire de l'en-tête (0 pour un fichier en clair) ; null si ce n'est pas un TLG0.0. */
function headerKey(buf: Uint8Array): number | null {
  if (buf.length < 15) return null;
  const votes = new Map<number, number>();
  for (let i = 0; i < SDS_MAGIC.length; i++) {
    const k = buf[i]! ^ SDS_MAGIC[i]!;
    votes.set(k, (votes.get(k) ?? 0) + 1);
  }
  let best = -1;
  let count = 0;
  for (const [k, n] of votes) {
    if (n > count) {
      best = k;
      count = n;
    }
  }
  return count >= 8 ? best : null;
}

/** Vrai si « tags » (sous une clé XOR quelconque) commence en `p` et que la section finit en fin de fichier. */
function tagsAt(buf: Uint8Array, p: number): number | null {
  if (p < 0 || p + 8 > buf.length) return null;
  const key = buf[p]! ^ TAGS[0]!;
  for (let i = 1; i < 4; i++) if ((buf[p + i]! ^ key) !== TAGS[i]) return null;
  const len = u32le(buf, p + 4, key);
  return p + 8 + len === buf.length ? key : null;
}

/**
 * Extrait les octets bruts (déchiffrés) de la section `tags` d'un TLG (`TLG0.0\0sds`), en clair ou
 * chiffré par XOR. Retourne null si le fichier n'a pas de tags lisibles.
 */
export function readTlgTagsBytes(buf: Uint8Array): Uint8Array | null {
  const key = headerKey(buf);
  if (key === null) return null;
  let p = 15 + u32le(buf, 11, key);
  let tagKey = tagsAt(buf, p);
  if (tagKey === null) {
    // Taille altérée : recherche de la section en fin de fichier (elle fait quelques centaines d'octets).
    const floor = Math.max(15, buf.length - 65536);
    for (p = buf.length - 8; p >= floor; p--) {
      tagKey = tagsAt(buf, p);
      if (tagKey !== null) break;
    }
    if (tagKey === null) return null;
  }
  const len = u32le(buf, p + 4, tagKey);
  const body = new Uint8Array(len);
  for (let i = 0; i < len; i++) body[i] = buf[p + 8 + i]! ^ tagKey;
  return body;
}

/**
 * Analyse `n:nom=m:valeur,` où `n`/`m` sont des longueurs **en octets** (Shift-JIS).
 * Retourne null si la section est malformée (octet altéré par le chiffrement, par exemple).
 */
export function parseKagTags(bytes: Uint8Array): Record<string, string> | null {
  const decoder = new TextDecoder("shift_jis");
  const out: Record<string, string> = {};
  let i = 0;
  const readLen = (): number | null => {
    let n = 0;
    let digits = 0;
    while (i < bytes.length && bytes[i]! >= 0x30 && bytes[i]! <= 0x39) {
      n = n * 10 + (bytes[i]! - 0x30);
      i++;
      digits++;
    }
    if (digits === 0 || bytes[i] !== 0x3a /* : */) return null;
    i++;
    return n;
  };
  while (i < bytes.length) {
    const nameLen = readLen();
    if (nameLen === null || i + nameLen > bytes.length) return null;
    const name = decoder.decode(bytes.subarray(i, i + nameLen));
    i += nameLen;
    if (bytes[i] !== 0x3d /* = */) return null;
    i++;
    const valueLen = readLen();
    if (valueLen === null || i + valueLen > bytes.length) return null;
    const value = decoder.decode(bytes.subarray(i, i + valueLen));
    i += valueLen;
    if (bytes[i] !== 0x2c /* , */) return null;
    i++;
    out[name] = value;
  }
  return out;
}

function num(value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

function list(value: string | undefined): string[] | undefined {
  if (value === undefined) return undefined;
  const items = value.split("@").map((s) => s.trim());
  return items.some((s) => s !== "") ? items : undefined;
}

/**
 * Construit le manifeste à partir des tags de chaque fichier (`nom de fichier sans extension → tags`).
 * Les bandes `-mono` sont rattachées à leur image de base.
 */
export function buildSpriteMeta(
  tagsByName: ReadonlyMap<string, Record<string, string>>,
  generatedAt = new Date().toISOString(),
): SpriteMetaManifest {
  const sprites: Record<string, SpriteMetaEntry> = {};
  const entryFor = (base: string): SpriteMetaEntry => (sprites[storageKey(base)] ??= {});

  for (const [name, tags] of tagsByName) {
    if (/-mono$/i.test(name)) {
      const left = num(tags.left);
      const top = num(tags.top);
      const width = num(tags.width);
      const height = num(tags.height);
      const names = tags.names !== undefined ? tags.names.split("@").map((s) => s.trim()) : undefined;
      if (left === undefined || top === undefined || !width || !height || !names) continue;
      entryFor(name.replace(/-mono$/i, "")).mono = { left, top, width, height, names };
      continue;
    }
    const entry: SpriteMetaEntry = {};
    const cc = num(tags.centerCorrect);
    const vc = num(tags.verticalCorrect);
    const gl = num(tags.groundLevel);
    const monoList = list(tags.monoList);
    if (cc !== undefined) entry.centerCorrect = cc;
    if (vc !== undefined) entry.verticalCorrect = vc;
    if (gl !== undefined) entry.groundLevel = gl;
    if (monoList) entry.monoList = monoList;
    if (Object.keys(entry).length > 0) Object.assign(entryFor(name), entry);
  }
  return { version: 1, generatedAt, sprites };
}
