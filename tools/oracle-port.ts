/**
 * Oracle PC (#442), côté port : rejoue les scripts avec le `Runtime` (sans affichage) et écrit, à
 * chaque arrêt de lecture, l'état logique des pages fore/back au format de `oracle-lib.ts`, le même
 * que le plugin `tools/oracle-pc/Override2.tjs` du jeu PC.
 *
 * Pour aligner les arrêts sur le jeu PC, on rejoue les **scripts d'origine** (même structure de
 * `[l]`/`[p]`), pas les traductions.
 *
 * Usage :
 *   npm run oracle:port -- --scenario <dossier .ks d'origine> [--out reports/oracle/port]
 *                          [--dims public/assets/image-dimensions.json] [--scripts 1-0.ks,1-1.ks]
 *                          [--chain]
 *
 * Sans `--chain`, chaque script est rejoué depuis un état vide et s'arrête quand il passe à un autre
 * script : ses premiers arrêts peuvent donc différer du PC, qui arrive avec l'état du script
 * précédent. Avec `--chain`, le rejeu suit les sauts d'un script à l'autre depuis le premier script
 * de `--scripts`, comme une partie. Les choix prennent la première option.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { lex } from "../src/kag/lexer.js";
import { parse } from "../src/kag/parser.js";
import { Runtime } from "../src/kag/runtime.js";
import type { ParsedScript } from "../src/kag/types.js";
import { type ImageDims, type OracleRecord, normLabel, pageOf } from "./oracle-lib.js";

/** Décode un script d'origine : UTF-16 avec BOM, UTF-8 avec BOM, sinon Shift-JIS (CP932). */
export function decodeScenario(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder("utf-8").decode(bytes.subarray(3));
  const utf8 = new TextDecoder("utf-8", { fatal: true });
  try {
    return utf8.decode(bytes);
  } catch {
    return new TextDecoder("shift_jis").decode(bytes);
  }
}

function findScenario(dir: string, storage: string): string | null {
  const base = storage.replace(/^.*[\\/]/, "");
  for (const name of [base, `${base}.ks`]) {
    const path = join(dir, name);
    if (existsSync(path)) return path;
  }
  // Recherche insensible à la casse (les scripts appellent parfois `First.ks`).
  const wanted = base.toLowerCase();
  const found = readdirSync(dir).find((f) => f.toLowerCase() === wanted || f.toLowerCase() === `${wanted}.ks`);
  return found ? join(dir, found) : null;
}

function loadParsed(dir: string, storage: string): ParsedScript | null {
  const path = findScenario(dir, storage);
  return path ? parse(lex(decodeScenario(readFileSync(path)))) : null;
}

/**
 * Label de la page où l'arrêt a eu lieu. Un `[p]` fait déjà avancer le runtime à la page suivante
 * quand `step()` rend la main : on reprend alors la page précédente.
 */
function stopLabel(runtime: Runtime, style: "line" | "page"): string {
  const pages = runtime.currentScript.pages;
  const index = style === "page" ? runtime.currentPageIndex - 1 : runtime.currentPageIndex;
  return normLabel(pages[Math.max(0, Math.min(index, pages.length - 1))]?.label);
}

export async function replayScript(
  scenarioDir: string,
  script: string,
  options: { dims?: ImageDims; chain?: boolean; maxSteps?: number } = {},
): Promise<OracleRecord[]> {
  const parsed = loadParsed(scenarioDir, script);
  if (!parsed) throw new Error(`script introuvable : ${script}`);
  const runtime = new Runtime(parsed, script);
  runtime.scriptLoader = async (storage: string) => loadParsed(scenarioDir, storage);
  runtime.onWarning = () => {};
  const records: OracleRecord[] = [];
  const counters = new Map<string, number>();
  let seq = 0;
  const maxSteps = options.maxSteps ?? 50_000;
  for (let i = 0; i < maxSteps; i++) {
    const step = runtime.step();
    const stop = step.stop;
    if (stop.kind === "click") {
      const name = runtime.currentScriptName;
      const label = stopLabel(runtime, stop.style);
      const counterKey = `${name}#${label}`;
      const n = counters.get(counterKey) ?? 0;
      counters.set(counterKey, n + 1);
      const state = runtime.getSaveData().state;
      records.push({
        v: 1,
        seq: ++seq,
        script: name,
        label,
        n,
        tag: stop.style === "page" ? "p" : "l",
        fore: pageOf(state.fore, options.dims),
        back: pageOf(state.back, options.dims),
      });
      continue;
    }
    if (stop.kind === "end") break;
    if (stop.kind === "loadScript") {
      const call = stop.pushCallStack ?? true;
      // Sans --chain, un saut vers un autre script termine le rejeu de celui-ci.
      if (!call && !options.chain) break;
      const ok = await runtime.loadScript(stop.file, stop.label, call);
      if (!ok) break;
      continue;
    }
    if (stop.kind === "choice") {
      const option = stop.options[0];
      if (!option || !runtime.jump(option.target)) break;
    }
  }
  return records;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  let scenarioDir = "";
  let out = join(process.cwd(), "reports", "oracle", "port");
  let dimsPath = join(process.cwd(), "public", "assets", "image-dimensions.json");
  let scripts: string[] = [];
  let chain = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--scenario") scenarioDir = argv[++i] ?? "";
    else if (arg === "--out") out = argv[++i] ?? out;
    else if (arg === "--dims") dimsPath = argv[++i] ?? dimsPath;
    else if (arg === "--scripts") scripts = (argv[++i] ?? "").split(",").filter(Boolean);
    else if (arg === "--chain") chain = true;
  }
  if (!scenarioDir || !existsSync(scenarioDir)) {
    console.error("Usage : npm run oracle:port -- --scenario <dossier des .ks d'origine> [--out <dossier>] [--scripts a.ks,b.ks] [--chain]");
    process.exit(2);
  }
  // Le fichier du pipeline range les tailles sous « dimensions ».
  const file = existsSync(dimsPath) ? (JSON.parse(readFileSync(dimsPath, "utf-8")) as { dimensions?: ImageDims }) : undefined;
  const dims = file ? (file.dimensions ?? (file as ImageDims)) : undefined;
  if (scripts.length === 0) scripts = readdirSync(scenarioDir).filter((f) => f.toLowerCase().endsWith(".ks")).sort();
  const targets = chain ? scripts.slice(0, 1) : scripts;
  mkdirSync(out, { recursive: true });
  let total = 0;
  for (const script of targets) {
    try {
      const records = await replayScript(scenarioDir, script, { dims, chain });
      // Un fichier par script, comme le plugin PC.
      const byScript = new Map<string, OracleRecord[]>();
      for (const r of records) byScript.set(r.script, [...(byScript.get(r.script) ?? []), r]);
      for (const [name, list] of byScript) {
        writeFileSync(join(out, `mhoracle_${name}.jsonl`), list.map((r) => JSON.stringify(r)).join("\n") + "\n");
      }
      total += records.length;
    } catch (error) {
      console.error(`[oracle:port] ${script} : ${String(error)}`);
    }
  }
  console.log(`[oracle:port] ${targets.length} script(s), ${total} arrêts → ${out}`);
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(import.meta.filename);
if (isMain) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
