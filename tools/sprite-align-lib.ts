/**
 * Estime le placement des sprites composés dont le TLG n'a pas de tags (`centerCorrect`,
 * `verticalCorrect`) : la même pose dans une autre tenue a le même visage, donc aligner les deux
 * visages donne la correction manquante. Une valeur estimée est marquée `estimated`.
 */
import type { SpriteMetaEntry } from "./sprite-meta-lib.js";

export type Gray = { width: number; height: number; data: Float32Array };

/** Image RGBA → niveaux de gris pondérés par l'opacité. */
export function toGray(width: number, height: number, rgba: Uint8Array): Gray {
  const data = new Float32Array(width * height);
  for (let i = 0; i < data.length; i++) {
    const p = i * 4;
    data[i] = ((0.299 * rgba[p]! + 0.587 * rgba[p + 1]! + 0.114 * rgba[p + 2]!) * rgba[p + 3]!) / 255;
  }
  return { width, height, data };
}

function shrink(image: Gray, factor: number): Gray {
  const width = Math.floor(image.width / factor);
  const height = Math.floor(image.height / factor);
  const data = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0;
      for (let j = 0; j < factor; j++) {
        for (let i = 0; i < factor; i++) sum += image.data[(y * factor + j) * image.width + x * factor + i]!;
      }
      data[y * width + x] = sum / (factor * factor);
    }
  }
  return { width, height, data };
}

/** Corrélation normalisée du gabarit posé en (ox, oy) ; hors image = 0. */
function correlation(image: Gray, template: Gray, ox: number, oy: number): number {
  let si = 0, sii = 0, st = 0, stt = 0, sit = 0;
  for (let y = 0; y < template.height; y++) {
    const iy = oy + y;
    for (let x = 0; x < template.width; x++) {
      const ix = ox + x;
      const a = ix >= 0 && iy >= 0 && ix < image.width && iy < image.height ? image.data[iy * image.width + ix]! : 0;
      const b = template.data[y * template.width + x]!;
      si += a; sii += a * a; st += b; stt += b * b; sit += a * b;
    }
  }
  const n = template.data.length;
  const denominator = Math.sqrt((sii - (si * si) / n) * (stt - (st * st) / n));
  return denominator > 1e-6 ? (sit - (si * st) / n) / denominator : 0;
}

function best(image: Gray, template: Gray, x0: number, x1: number, y0: number, y1: number) {
  let found = { x: x0, y: y0, score: -1 };
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const score = correlation(image, template, x, y);
      if (score > found.score) found = { x, y, score };
    }
  }
  return found;
}

/** Zone du visage : un carré sous le sommet de la silhouette. */
export function headBox(image: Gray): { x: number; y: number; size: number } | null {
  let top = -1;
  for (let i = 0; i < image.data.length && top < 0; i++) if (image.data[i]! > 8) top = Math.floor(i / image.width);
  if (top < 0) return null;
  const size = Math.floor(Math.min(image.height - top, image.width) * 0.22);
  if (size < 8) return null;
  const columns: number[] = [];
  for (let y = top; y < Math.min(image.height, top + size * 2); y++) {
    for (let x = 0; x < image.width; x++) if (image.data[y * image.width + x]! > 8) columns.push(x);
  }
  columns.sort((a, b) => a - b);
  const x = Math.max(0, columns[columns.length >> 1]! - (size >> 1));
  return { x, y: top + Math.floor(size / 6), size };
}

/** Décalage (dx, dy) du visage de `reference` dans `target`, avec son score (1 = identique). */
export function alignHeads(reference: Gray, target: Gray): { dx: number; dy: number; score: number } | null {
  const box = headBox(reference);
  if (!box) return null;
  const { x, y, size } = box;
  const data = new Float32Array(size * size);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) data[j * size + i] = reference.data[(y + j) * reference.width + x + i] ?? 0;
  }
  const template = { width: size, height: size, data };
  // Recherche grossière sur une image réduite, puis au pixel près autour du meilleur point.
  const factor = Math.max(1, Math.floor(size / 24));
  const small = shrink(target, factor);
  const smallTemplate = shrink(template, factor);
  const margin = smallTemplate.width;
  const coarse = best(small, smallTemplate, -margin, small.width, -margin, small.height);
  const cx = coarse.x * factor;
  const cy = coarse.y * factor;
  const fine = best(target, template, cx - factor, cx + factor, cy - factor, cy + factor);
  return { dx: fine.x - x, dy: fine.y - y, score: fine.score };
}

/** Clé « personnage + pose + distance » : `青子制服06a(近)` et `青子私服a06a(近)` la partagent. */
export function poseKey(name: string): string | null {
  const match = /(\d+[a-z]?)\((.)\)$/.exec(name);
  return match ? `${name.slice(0, 2)}|${match[1]}|${match[2]}` : null;
}

const MIN_SCORE = 0.97;
const MAX_REFERENCES = 5;

/** Complète les entrées sans correction à partir des mêmes poses connues ; retourne les noms estimés. */
export function estimateCorrections(
  sprites: Record<string, SpriteMetaEntry>,
  load: (name: string) => Gray | null,
): string[] {
  const measured = new Map<string, string[]>();
  for (const [name, entry] of Object.entries(sprites)) {
    const key = poseKey(name);
    if (!key || entry.estimated || entry.centerCorrect === undefined || entry.verticalCorrect === undefined) continue;
    const names = measured.get(key);
    if (names) names.push(name);
    else measured.set(key, [name]);
  }
  for (const names of measured.values()) {
    names.sort();
    if (names.length > MAX_REFERENCES) names.length = MAX_REFERENCES;
  }
  const done: string[] = [];
  for (const [name, entry] of Object.entries(sprites)) {
    if (entry.centerCorrect !== undefined || entry.verticalCorrect !== undefined) continue;
    const key = poseKey(name);
    const references = key ? measured.get(key) ?? [] : [];
    if (references.length === 0) continue;
    const target = load(name);
    if (!target) continue;
    const votes = new Map<string, number>();
    for (const referenceName of references) {
      const reference = load(referenceName);
      const found = reference && alignHeads(reference, target);
      if (!reference || !found || found.score < MIN_SCORE) continue;
      const known = sprites[referenceName]!;
      const cc = Math.round(known.centerCorrect! + found.dx - (target.width - reference.width) / 2);
      const vc = Math.round(known.verticalCorrect! + found.dy - (target.height - reference.height) / 2);
      votes.set(`${cc},${vc}`, (votes.get(`${cc},${vc}`) ?? 0) + 1);
    }
    const winner = [...votes].sort((a, b) => b[1] - a[1])[0];
    if (!winner) continue;
    const [cc, vc] = winner[0].split(",").map(Number) as [number, number];
    Object.assign(entry, { centerCorrect: cc, verticalCorrect: vc, estimated: true });
    done.push(name);
  }
  return done;
}
