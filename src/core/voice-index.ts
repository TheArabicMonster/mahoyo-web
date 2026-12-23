/**
 * Index des voix installées localement par l'utilisateur (`public/assets/voices.json`).
 *
 * Les voix ne font pas partie du jeu PC 2012 : les scripts traduits les référencent, mais les
 * fichiers viennent d'un patch que l'utilisateur fournit lui-même (`npm run voices`). L'index est
 * séparé d'`asset-manifest.json` pour survivre à une régénération du manifest par le pipeline.
 */
import { storageKey } from "./storage-key.js";

export type VoiceIndex = {
  version: 1;
  /** Fichiers présents dans `voice/`, extension comprise (`<clé storageKey>.opus`). */
  files: string[];
};

/** Clé de voix → URL relative au dossier d'assets. */
export type VoiceTable = ReadonlyMap<string, string>;

/** Valide un index désérialisé ; `null` si la forme est incorrecte. */
export function parseVoiceIndex(data: unknown): VoiceTable | null {
  if (typeof data !== "object" || data === null) return null;
  const { version, files } = data as Partial<VoiceIndex>;
  if (version !== 1 || !Array.isArray(files)) return null;
  const table = new Map<string, string>();
  for (const file of files) {
    if (typeof file === "string" && /^[^/\\]+\.(opus|ogg)$/i.test(file)) table.set(storageKey(file), `voice/${file}`);
  }
  return table;
}
