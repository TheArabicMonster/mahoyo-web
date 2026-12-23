/**
 * CLI d'installation des voix.
 *
 * Usage :
 *   npm run voices -- <dossier de voix extraites> [dossier d'assets]
 *   npm run voices -- --check [dossier d'assets]
 *
 * Les scripts de la traduction appellent des voix (`.opus`) qui n'existent pas dans le jeu PC 2012.
 * Cet outil ne télécharge rien : il copie les fichiers déjà extraits par l'utilisateur dans
 * `voice/`, écrit `voices.json` et liste les voix encore manquantes. Les lots s'ajoutent.
 */
import { copyFileSync, existsSync, mkdirSync, openSync, readSync, closeSync, readdirSync, readFileSync, writeFileSync } from "fs";
import { extname, join } from "path";
import { fileURLToPath } from "url";
import type { VoiceIndex } from "../src/core/voice-index.js";
import { storageKey } from "../src/core/storage-key.js";
import { listFiles } from "./pipeline-utils.js";
import { isOggAudio, planVoices, referencedVoices } from "./voices-lib.js";

function readHead(path: string): Uint8Array {
  const buffer = Buffer.alloc(64);
  const fd = openSync(path, "r");
  try {
    return buffer.subarray(0, readSync(fd, buffer, 0, buffer.length, 0));
  } finally {
    closeSync(fd);
  }
}

function installedScripts(assetsDir: string): string[] {
  const langDir = join(assetsDir, "lang");
  if (!existsSync(langDir)) return [];
  return listFiles(langDir, (path) => path.toLowerCase().endsWith(".ks")).map((path) => readFileSync(path, "utf-8"));
}

function main(): void {
  const args = process.argv.slice(2);
  const check = args.includes("--check");
  const positional = args.filter((arg) => arg !== "--check");
  const sourceDir = check ? null : positional.shift();
  const assetsDir = positional[0] ?? process.env.MAHOYO_ASSETS_DIR ?? "public/assets";
  if (!check && !sourceDir) {
    console.error("Usage : npm run voices -- <dossier de voix extraites> [dossier d'assets]\n        npm run voices -- --check [dossier d'assets]");
    process.exit(1);
  }

  const references = referencedVoices(installedScripts(assetsDir));
  if (references.size === 0) {
    console.error(`Aucune voix appelée par les scripts de ${join(assetsDir, "lang")} : installer d'abord la traduction.`);
    process.exit(1);
  }

  const voiceDir = join(assetsDir, "voice");
  if (sourceDir) {
    const files = listFiles(sourceDir, (path) => /\.(opus|ogg)$/i.test(path));
    const { install, unused } = planVoices(files, references);
    const invalid: string[] = [];
    let copied = 0;
    mkdirSync(voiceDir, { recursive: true });
    for (const [key, file] of install) {
      if (!isOggAudio(readHead(file))) {
        invalid.push(file);
        continue;
      }
      copyFileSync(file, join(voiceDir, `${key}${extname(file).toLowerCase()}`));
      copied++;
    }
    console.log(`Fichiers audio trouvés : ${files.length}`);
    console.log(`Voix copiées : ${copied}`);
    console.log(`Fichiers non appelés par les scripts : ${unused.length}`);
    if (invalid.length > 0) {
      console.log(`Fichiers illisibles : ${invalid.length} (ni Opus ni Vorbis : archive encore chiffrée ?), ex. ${invalid[0]}`);
      process.exitCode = 1;
    }
  }

  const present = existsSync(voiceDir) ? readdirSync(voiceDir).filter((file) => /\.(opus|ogg)$/i.test(file)).sort() : [];
  if (sourceDir) {
    const index: VoiceIndex = { version: 1, files: present };
    writeFileSync(join(assetsDir, "voices.json"), JSON.stringify(index), "utf-8");
  }
  const keys = new Set(present.map(storageKey));
  const missing = [...references].filter((key) => !keys.has(key));
  console.log(`Voix appelées par les scripts : ${references.size}`);
  console.log(`Voix installées : ${references.size - missing.length}`);
  console.log(`Voix manquantes : ${missing.length}${missing.length > 0 ? ` (ex. ${missing.slice(0, 5).join(", ")})` : ""}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
