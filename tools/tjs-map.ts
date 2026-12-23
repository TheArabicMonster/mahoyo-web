/**
 * Cartographie locale des commandes KAG vers les sources TJS d'origine (#439).
 *
 * Usage :
 *   npm run tjs:map -- --data <dossier data déchiffré> [--scenario <dossier .ks narratifs>] [--out <json>]
 *
 * `--data` contient `scenario/`, `override/` et `system/` (TJS et `.ks` système, Shift-JIS).
 * `--scenario` vaut par défaut `public/assets/scenario`. La sortie (JSON, défaut
 * `reports/tjs-map.json`) ne contient que des noms de fichiers et des compteurs ; elle n'est
 * jamais versionnée.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { decodeKs } from "./ks-encoding.js";
import { countCommands, mapCommands } from "./tjs-map-lib.js";

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
}

function readDir(dir: string, ext: string, decode: (b: Buffer) => string): Map<string, string> {
  const out = new Map<string, string>();
  if (!existsSync(dir)) return out;
  for (const f of readdirSync(dir).filter(f => f.toLowerCase().endsWith(ext)).sort()) {
    out.set(f, decode(readFileSync(join(dir, f))));
  }
  return out;
}

const sjis = (b: Buffer) => new TextDecoder("shift_jis").decode(b);

function main(): void {
  const data = arg("data");
  if (!data) throw new Error("--data <dossier data déchiffré> est requis");
  const scenarioDir = arg("scenario", join(process.cwd(), "public", "assets", "scenario"))!;
  const out = arg("out", join(process.cwd(), "reports", "tjs-map.json"))!;

  const tjs = new Map<string, string>();
  for (const sub of ["system", "scenario", "override"]) {
    for (const [f, s] of readDir(join(data, sub), ".tjs", sjis)) tjs.set(`${sub}/${basename(f, ".tjs")}`, s);
  }
  const systemKs = readDir(join(data, "scenario"), ".ks", sjis);
  const scripts = readDir(scenarioDir, ".ks", b => decodeKs(b).text);

  const entries = mapCommands(countCommands(scripts), tjs, systemKs);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify({ tjsFiles: tjs.size, scripts: scripts.size, commands: entries }, null, 2));
  const orphans = entries.filter(e => e.definedIn.length === 0 && !e.macroIn);
  console.log(`${entries.length} commandes, ${scripts.size} scripts, ${tjs.size} TJS → ${out}`);
  console.log(`sans définition trouvée : ${orphans.map(e => e.name).join(", ")}`);
}

main();
