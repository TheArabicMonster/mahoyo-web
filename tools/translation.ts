/**
 * CLI d'installation d'une traduction fan de scripts KAG.
 *
 * Usage:
 *   npm run translation -- <langue> <dossier source> [dossier d'assets] [--fetch] [--images <dossier>]
 *
 * Le dossier source contient les scripts .ks traduits (par ex. Texte/Complete) et, dans `images/`
 * (ou le dossier `--images`), les images de la traduction (Release/Patch/patch3).
 * Avec --fetch, les scripts et les images qu'ils appellent sont d'abord téléchargés depuis le dépôt
 * public IDerr/mahoyo-french ; les fichiers déjà à jour ne sont pas retéléchargés.
 */
import { createHash } from "crypto";
import { existsSync, readFileSync, writeFileSync } from "fs";
import { mkdir, writeFile } from "fs/promises";
import { basename, dirname, join } from "path";
import { fileURLToPath } from "url";
import { decodeTranslationScript, installTranslation } from "./translation-lib.js";
import { listFiles } from "./pipeline-utils.js";
import { auditScript } from "./audit-lib.js";
import {
  IMAGE_EXTENSIONS,
  installLanguageImages,
  readInstalledLanguageImages,
  referencedKeys,
  selectReferencedImages,
  withLanguageImages,
} from "./translation-images.js";
import { detectWebpTooling } from "./webp.js";
import type { AssetManifest } from "@/core/asset-manifest.js";

const GITHUB_TREE_URL = "https://api.github.com/repos/IDerr/mahoyo-french/git/trees/master?recursive=1";
const GITHUB_RAW_BASE = "https://raw.githubusercontent.com/IDerr/mahoyo-french/master";

/** Images de la traduction : absentes du jeu d'origine ou variantes françaises. */
const IMAGES_PREFIX = "Release/Patch/patch3/";

const CREDITS =
  "Moon-Trad : traduction Naoyrig, relecture Naoyrig et Caster, technique IDerr, portage Steam RequinDr et loicfr. Dépôt : https://github.com/IDerr/mahoyo-french";

function toFileName(storage: string): string {
  const base = storage.replace(/\\/g, "/").split("/").pop() ?? storage;
  return base.toLowerCase().endsWith(".ks") ? base : `${base}.ks`;
}

type TreeEntry = { path: string; sha: string };

async function fetchTree(timeoutMs: number): Promise<TreeEntry[]> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(GITHUB_TREE_URL, { signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as { tree: TreeEntry[] };
    return data.tree;
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchRaw(path: string, timeoutMs: number): Promise<Buffer> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${GITHUB_RAW_BASE}/${path.split("/").map(encodeURIComponent).join("/")}`, { signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  } finally {
    clearTimeout(timeout);
  }
}

/** Le fichier local a-t-il déjà le contenu du dépôt (empreinte de blob git) ? */
function isUpToDate(path: string, sha: string): boolean {
  if (!existsSync(path)) return false;
  const data = readFileSync(path);
  return createHash("sha1").update(`blob ${data.length}\0`).update(data).digest("hex") === sha;
}

async function downloadAll(entries: readonly TreeEntry[], destination: (path: string) => string): Promise<void> {
  let i = 0;
  for (const { path, sha } of entries) {
    i++;
    const outPath = destination(path);
    process.stdout.write(`[${i}/${entries.length}] ${basename(outPath)}... `);
    if (isUpToDate(outPath, sha)) {
      console.log("à jour");
      continue;
    }
    try {
      const buffer = await fetchRaw(path, 60_000);
      await mkdir(dirname(outPath), { recursive: true });
      writeFileSync(outPath, buffer);
      console.log("OK");
    } catch (err) {
      console.log(`ERREUR : ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

async function downloadTranslations(sourceDir: string, imagesDir: string): Promise<void> {
  console.log(`Téléchargement de l'index depuis ${GITHUB_TREE_URL}...`);
  const tree = await fetchTree(60_000);
  const scripts = tree.filter(({ path }) => path.startsWith("Texte/Complete/") && path.endsWith(".ks"));
  console.log(`${scripts.length} script(s) trouvé(s) dans Texte/Complete.`);
  const scriptPath = (path: string): string => join(sourceDir, toFileName(path));
  await downloadAll(scripts, scriptPath);

  const texts = scripts
    .map(({ path }) => scriptPath(path))
    .filter((path) => existsSync(path))
    .map((path) => decodeTranslationScript(readFileSync(path)).text);
  const wanted = new Set(
    selectReferencedImages(
      tree.map(({ path }) => path).filter((path) => path.startsWith(IMAGES_PREFIX)),
      referencedKeys(texts),
    ),
  );
  console.log(`${wanted.size} image(s) appelée(s) par les scripts dans ${IMAGES_PREFIX}.`);
  await downloadAll(tree.filter(({ path }) => wanted.has(path)), (path) => join(imagesDir, basename(path)));
}

function parseArgs(argv: string[]): {
  language: string;
  sourceDir: string;
  assetsDir: string;
  imagesDir: string;
  fetch: boolean;
} {
  const args = argv.slice(2);
  const fetch = args.includes("--fetch");
  const imagesAt = args.indexOf("--images");
  const explicitImages = imagesAt >= 0 ? args.splice(imagesAt, 2)[1] : undefined;
  const positional = args.filter((a) => a !== "--fetch");

  if (positional.length < 2) {
    console.error(
      "Usage: npm run translation -- <langue> <dossier source> [dossier d'assets] [--fetch] [--images <dossier>]",
    );
    process.exit(1);
  }

  const [language, sourceDir, explicitAssetsDir] = positional;
  const assetsDir = explicitAssetsDir ?? process.env.MAHOYO_ASSETS_DIR ?? "public/assets";
  const imagesDir = explicitImages ?? join(sourceDir!, "images");
  return { language: language!, sourceDir: sourceDir!, assetsDir, imagesDir, fetch };
}

async function main(): Promise<void> {
  const { language, sourceDir, assetsDir, imagesDir, fetch: shouldFetch } = parseArgs(process.argv);

  if (shouldFetch) {
    await downloadTranslations(sourceDir, imagesDir);
  }

  const sourceFiles = listFiles(sourceDir, (p) => p.toLowerCase().endsWith(".ks"));
  if (sourceFiles.length === 0) {
    console.error(`Aucun script .ks trouvé dans ${sourceDir}`);
    process.exit(1);
  }

  const originalDir = join(assetsDir, "scenario");
  const originalTexts = new Map<string, string>();
  const translatedTexts = new Map<string, string>();

  for (const path of sourceFiles) {
    const fileName = toFileName(path);
    const originalPath = join(originalDir, fileName);
    try {
      const buffer = readFileSync(originalPath);
      const { text } = decodeTranslationScript(buffer);
      originalTexts.set(fileName, text);
    } catch {
      // Script original absent : il sera ignoré par installTranslation.
    }

    try {
      const buffer = readFileSync(path);
      const { text } = decodeTranslationScript(buffer);
      translatedTexts.set(fileName, text);
    } catch (err) {
      console.error(`Impossible de lire ${path} : ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const { index, reports, installed, neutralized, voiceStops } = installTranslation(originalTexts, translatedTexts, {
    language,
    label: `Traduction ${language}`,
    credits: CREDITS,
  });

  const outDir = join(assetsDir, "lang", language);
  await mkdir(join(outDir, "scenario"), { recursive: true });

  for (const [file, text] of installed) {
    await writeFile(join(outDir, "scenario", file), text, "utf-8");
  }

  // Chargement du manifest d'assets pour détecter les ressources supplémentaires
  // référencées par la traduction mais absentes du manifest.
  let manifest: AssetManifest | null = null;
  try {
    manifest = JSON.parse(readFileSync(join(assetsDir, "asset-manifest.json"), "utf-8")) as AssetManifest;
  } catch {
    // Pas de manifest : on continue sans extra assets.
  }

  // Images de la traduction : seulement si elles sont fournies (sinon, l'installation précédente reste).
  if (manifest) {
    const files = existsSync(imagesDir) ? listFiles(imagesDir, (p) => IMAGE_EXTENSIONS.test(p)) : [];
    if (files.length > 0) {
      const { encoder } = await detectWebpTooling();
      const report = await installLanguageImages({
        language,
        files: selectReferencedImages(files, referencedKeys(installed.values())),
        outDir,
        manifest,
        encoder,
      });
      console.log(`\nImages de la traduction : ${report.added} ajoutée(s), ${report.replaced} variante(s) traduite(s).`);
      for (const { file, reason } of report.failed) console.log(`  - échec ${file} : ${reason}`);
    } else {
      console.log(`\nAucune image de traduction dans ${imagesDir}.`);
    }
    const images = readInstalledLanguageImages(outDir);
    if (images) manifest = withLanguageImages(manifest, images);
  }

  const originalScriptTexts = new Map<string, string>(originalTexts);
  const translatedScriptTexts = new Map<string, string>(originalTexts);
  for (const [file, text] of installed) {
    translatedScriptTexts.set(file, text);
  }

  const extraAssets: Record<string, string[]> = {};
  const extraFrequency: Map<string, number> = new Map();

  if (manifest) {
    for (const file of index.scripts) {
      const originalResult = await auditScript("/dev/null/original.ks", file, manifest, originalScriptTexts, 2_000);
      const translatedResult = await auditScript("/dev/null/translated.ks", file, manifest, translatedScriptTexts, 2_000);

      const originalSet = new Set(originalResult.missingAssets);
      const extra = translatedResult.missingAssets.filter((a) => !originalSet.has(a));
      if (extra.length > 0) {
        extraAssets[file] = extra;
        for (const a of extra) {
          extraFrequency.set(a, (extraFrequency.get(a) ?? 0) + 1);
        }
      }
    }
  }

  index.extraAssets = extraAssets;

  await writeFile(join(outDir, "index.json"), JSON.stringify(index, null, 2), "utf-8");

  console.log(`\nRapport d'installation de la traduction ${language} :`);
  console.log(`  Scripts source : ${sourceFiles.length}`);
  console.log(`  Scripts originaux correspondants : ${originalTexts.size}`);
  console.log(`  Scripts installés : ${index.scripts.length}`);
  console.log(`  Scripts stricts : ${index.strict.length}`);
  console.log(`  Scripts ignorés : ${index.skipped.length}`);
  let neutralizedTotal = 0;
  for (const n of neutralized.values()) neutralizedTotal += n;
  console.log(
    `  Pauses [l] vides retirées : ${neutralizedTotal} (dans ${neutralized.size} script(s))`,
  );

  console.log(`  Arrêts de son limités à la voix précédente : ${voiceStops}`);

  if (index.skipped.length > 0) {
    console.log("\nScripts ignorés :");
    for (const { file, reason } of index.skipped) {
      console.log(`  - ${file} : ${reason}`);
    }
  }

  const totalExtra = [...extraFrequency.values()].reduce((a, b) => a + b, 0);
  if (totalExtra > 0) {
    const top10 = [...extraFrequency.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10);
    console.log(`\nRessources absentes du manifest mais référencées par la traduction : ${totalExtra}`);
    console.log("Top 10 :");
    for (const [asset, count] of top10) {
      console.log(`  - ${asset} (${count} script${count > 1 ? "s" : ""})`);
    }
  } else {
    console.log("\nAucune ressource supplémentaire absente du manifest n'a été détectée.");
  }

  const firstError = reports.find((r) => !r.installable);
  if (firstError) {
    process.exitCode = 0; // Les scripts installés le sont, les autres sont ignorés.
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  void main();
}
