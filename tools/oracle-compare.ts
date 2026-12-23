/**
 * Oracle PC (#442) : compare les journaux du jeu PC (`mhoracle_*.jsonl`, écrits par
 * `tools/oracle-pc/Override2.tjs`) à ceux du port (`npm run oracle:port`).
 *
 * Usage :
 *   npm run oracle:compare -- --pc <dossier des journaux PC> [--port reports/oracle/port]
 *                             [--out reports/oracle/compare.md]
 *
 * Écrit un rapport Markdown (écarts par script et par type, exemples) et son équivalent JSON.
 * Les journaux et rapports restent sous `reports/` (non versionné).
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { compareJournals, formatReport, parseJournal, type OracleRecord } from "./oracle-lib.js";

export function readJournals(dir: string): OracleRecord[] {
  const records: OracleRecord[] = [];
  for (const name of readdirSync(dir).sort()) {
    if (!/^mhoracle_.*\.jsonl$/i.test(name)) continue;
    records.push(...parseJournal(readFileSync(join(dir, name))));
  }
  return records;
}

function main(): void {
  const argv = process.argv.slice(2);
  let pcDir = "";
  let portDir = join(process.cwd(), "reports", "oracle", "port");
  let out = join(process.cwd(), "reports", "oracle", "compare.md");
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--pc") pcDir = argv[++i] ?? "";
    else if (argv[i] === "--port") portDir = argv[++i] ?? portDir;
    else if (argv[i] === "--out") out = argv[++i] ?? out;
  }
  if (!pcDir || !existsSync(pcDir) || !existsSync(portDir)) {
    console.error("Usage : npm run oracle:compare -- --pc <journaux PC> [--port <journaux port>] [--out <rapport.md>]");
    process.exit(2);
  }
  const report = compareJournals(readJournals(pcDir), readJournals(portDir));
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, formatReport(report));
  writeFileSync(out.replace(/\.md$/, ".json"), JSON.stringify(report, null, 2));
  console.log(
    `[oracle:compare] ${report.totals.aligned} arrêts alignés, ${report.totals.stopsWithDiff} avec écart → ${out}`,
  );
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(import.meta.filename);
if (isMain) main();
