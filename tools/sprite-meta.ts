/**
 * Génère `sprite-meta.json` (#426) : expressions et corrections de position des sprites composés,
 * lues dans les tags des fichiers `.tlg` de l'utilisateur (archive `fg.xp3` extraite).
 *
 * Usage : `npm run assets:sprite-meta -- --tlg-dir <dossier des .tlg> [--assets public/assets]`
 *
 * Le fichier est écrit dans le dossier d'assets local (jamais versionné). Le player le charge au
 * démarrage ; en son absence, il garde ses ancres de repli et l'expression par défaut.
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import { buildSpriteMeta, parseKagTags, readTlgTagsBytes } from "./sprite-meta-lib.js";

function listTlg(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...listTlg(path));
    else if (extname(entry).toLowerCase() === ".tlg") out.push(path);
  }
  return out;
}

function main(): void {
  const argv = process.argv.slice(2);
  let tlgDir = "";
  let assetsDir = resolve("public/assets");
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--tlg-dir") tlgDir = resolve(argv[++i] ?? "");
    else if (argv[i] === "--assets") assetsDir = resolve(argv[++i] ?? assetsDir);
  }
  if (!tlgDir) {
    console.error("Usage : npm run assets:sprite-meta -- --tlg-dir <dossier des .tlg> [--assets public/assets]");
    process.exit(2);
  }

  const tags = new Map<string, Record<string, string>>();
  const unreadable: string[] = [];
  let withoutTags = 0;
  const files = listTlg(tlgDir);
  for (const file of files) {
    const bytes = readTlgTagsBytes(readFileSync(file));
    if (bytes === null) {
      withoutTags++;
      continue;
    }
    const parsed = parseKagTags(bytes);
    if (!parsed) {
      unreadable.push(basename(file));
      continue;
    }
    tags.set(basename(file, extname(file)), parsed);
  }

  const manifest = buildSpriteMeta(tags);
  writeFileSync(join(assetsDir, "sprite-meta.json"), JSON.stringify(manifest), "utf-8");
  const withMono = Object.values(manifest.sprites).filter((e) => e.mono && e.monoList).length;
  console.log(
    `[assets:sprite-meta] ${files.length} TLG lus, ${tags.size} avec tags, ${withoutTags} sans tags, ` +
      `${unreadable.length} illisibles → ${Object.keys(manifest.sprites).length} sprites (${withMono} avec expressions)`,
  );
  if (unreadable.length > 0) console.warn(`[assets:sprite-meta] tags illisibles : ${unreadable.join(", ")}`);
}

main();
