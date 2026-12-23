#!/usr/bin/env tsx
/**
 * Complète `sprite-meta.json` pour les sprites sans tags de position (voir `sprite-align-lib.ts`).
 * À lancer après `assets:sprite-meta`. Nécessite `dwebp` (paquet webp).
 *
 * Usage : npm run assets:sprite-align -- [--assets public/assets]
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { estimateCorrections, toGray, type Gray } from "./sprite-align-lib.js";
import type { SpriteMetaManifest } from "./sprite-meta-lib.js";

const flag = process.argv.indexOf("--assets");
const assets = resolve(flag >= 0 ? (process.argv[flag + 1] ?? "public/assets") : "public/assets");
const metaPath = join(assets, "sprite-meta.json");
const manifest = JSON.parse(readFileSync(metaPath, "utf-8")) as SpriteMetaManifest;
const images = new Map(
  Object.entries(
    (JSON.parse(readFileSync(join(assets, "asset-manifest.json"), "utf-8")) as { images: Record<string, { url: string }> })
      .images,
  ).map(([name, image]) => [name.normalize("NFC"), image.url]),
);

const cache = new Map<string, Gray | null>();
function load(name: string): Gray | null {
  if (cache.has(name)) return cache.get(name)!;
  const url = images.get(name.normalize("NFC"));
  const path = url ? join(assets, url.replace(/^\/?(assets\/)?/, "")) : "";
  let gray: Gray | null = null;
  if (path.endsWith(".webp") && existsSync(path)) {
    // PAM : en-tête texte terminé par « ENDHDR », puis les octets RGBA.
    const pam = execFileSync("dwebp", ["-quiet", path, "-pam", "-o", "-"], { maxBuffer: 1 << 28 });
    const start = pam.indexOf("ENDHDR\n") + 7;
    const header = pam.subarray(0, start).toString("latin1");
    const width = Number(/WIDTH (\d+)/.exec(header)?.[1]);
    const height = Number(/HEIGHT (\d+)/.exec(header)?.[1]);
    if (/DEPTH 4/.test(header)) gray = toGray(width, height, pam.subarray(start));
  }
  cache.set(name, gray);
  return gray;
}

const done = estimateCorrections(manifest.sprites, load);
writeFileSync(metaPath, JSON.stringify(manifest), "utf-8");
console.log(`[assets:sprite-align] ${done.length} positions estimées`);
