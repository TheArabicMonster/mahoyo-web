/** Installation des fichiers de voix fournis par l'utilisateur (voir `tools/voices.ts`). */
import { basename } from "path";
import { storageKey } from "../src/core/storage-key.js";
import { isVoiceStorage } from "../src/kag/events.js";

/** Clés des voix appelées par des scripts, dans l'ordre de première apparition. */
export function referencedVoices(scripts: Iterable<string>): Set<string> {
  const voices = new Set<string>();
  for (const text of scripts) {
    for (const [, value] of text.matchAll(/^@se\s[^\r\n]*?storage=("[^"]*"|\S+)/gm)) {
      const key = storageKey(value!);
      if (isVoiceStorage(key)) voices.add(key);
    }
  }
  return voices;
}

/** Conteneur Ogg avec un flux Opus ou Vorbis ; un fichier encore chiffré échoue ici. */
export function isOggAudio(data: Uint8Array): boolean {
  const head = Buffer.from(data.subarray(0, 64)).toString("latin1");
  return head.startsWith("OggS") && (head.includes("OpusHead") || head.includes("\x01vorbis"));
}

export type VoicePlan = {
  /** Clé de voix → fichier source. */
  install: Map<string, string>;
  /** Fichiers audio qu'aucun script installé n'appelle. */
  unused: string[];
};

/** Associe les fichiers fournis aux voix appelées (nom de fichier seul, casse ignorée). */
export function planVoices(files: readonly string[], references: ReadonlySet<string>): VoicePlan {
  const install = new Map<string, string>();
  const unused: string[] = [];
  for (const file of files) {
    const key = storageKey(basename(file));
    if (references.has(key)) install.set(key, file);
    else unused.push(file);
  }
  return { install, unused };
}
