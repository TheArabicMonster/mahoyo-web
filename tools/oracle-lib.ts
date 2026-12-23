/**
 * Oracle PC (#442) : format commun des journaux d'état, instantané du port et comparateur.
 *
 * Le jeu PC 2012 écrit ses journaux avec `tools/oracle-pc/Override2.tjs` ; le port les écrit avec
 * `tools/oracle-port.ts`. Un enregistrement décrit l'état logique des pages fore/back à un arrêt de
 * lecture (`[l]`, `[p]`, `[s]`). Les deux journaux sont alignés par (script, label, rang de l'arrêt
 * dans la page) : les numéros de ligne ne sont pas disponibles côté port. Aucun texte du jeu.
 */
import type { PageState } from "../src/kag/runtime.js";
import type { Layer } from "../src/kag/types.js";

export type OracleLayer = {
  kind: "base" | "fg" | "partbg";
  storage?: string;
  left?: number;
  top?: number;
  center?: number;
  vcenter?: number;
  imageWidth?: number;
  imageHeight?: number;
  /** 0–255, comme le moteur. */
  opacity?: number;
  absolute?: number;
  zoomx?: number;
  zoomy?: number;
  rotate?: number;
  effect?: string;
  layerID?: string;
  srcleft?: number;
  srctop?: number;
  srczoomx?: number;
  srczoomy?: number;
  srcrotate?: number;
  width?: number;
  height?: number;
  /** 1 si le calque est encore animé côté PC (valeurs intermédiaires, non comparées). */
  acting?: number;
  [key: string]: unknown;
};

export type OraclePage = { base: OracleLayer; layers: OracleLayer[] };

export type OracleRecord = {
  v: 1;
  seq?: number;
  script: string;
  /** Label de page, avec ou sans `*` initial. */
  label: string;
  /** Rang de l'arrêt `[l]`/`[p]` dans la page (0 = premier). Un `[s]` ne l'incrémente pas. */
  n: number;
  tag: "l" | "p" | "s";
  line?: number;
  /** Transitions en cours (moteur : `kag.transCount`). */
  trans?: number;
  fore: OraclePage;
  back: OraclePage;
};

/** Dimensions d'images (`image-dimensions.json`), pour les positions par défaut des fonds. */
export type ImageDims = Record<string, { width: number; height: number }>;

const SCREEN_W = 1024;
const SCREEN_H = 576;
/** Marge basse du placement par défaut d'un fond (`tagex.tjs` `.bg`, `bgMargin`). */
const BG_MARGIN = 48;

/** Clé de fichier comparable : sans extension, sans parties d'expression `|x`, en minuscules. */
export function normStorageKey(storage: string | undefined | null): string {
  if (!storage) return "";
  return storage
    .split("|")[0]!
    .replace(/\.(png|tlg|jpg|jpeg|webp|bmp)$/i, "")
    .trim()
    .toLowerCase();
}

export function normLabel(label: string | undefined): string {
  return (label ?? "").replace(/^\*/, "").split("|")[0]!.trim();
}

export function normScript(script: string): string {
  return script.replace(/^.*[\\/]/, "").toLowerCase();
}

export function recordKey(r: Pick<OracleRecord, "script" | "label" | "n" | "tag">): string {
  return `${normScript(r.script)}#${normLabel(r.label)}#${r.n}`;
}

function dimsOf(dims: ImageDims | undefined, storage: string): { width: number; height: number } | undefined {
  if (!dims) return undefined;
  return dims[storage] ?? dims[normStorageKey(storage)];
}

function layerOf(layer: Layer): OracleLayer {
  const out: OracleLayer = {
    kind: layer.crop ? "partbg" : "fg",
    storage: layer.storage,
    center: layer.center,
    vcenter: layer.vcenter,
    absolute: layer.index,
    opacity: Math.round((layer.opacity ?? 1) * 255),
  };
  if (layer.zoomx !== undefined) out.zoomx = layer.zoomx;
  if (layer.zoomy !== undefined) out.zoomy = layer.zoomy;
  // Le port stocke des degrés CSS (sens horaire) ; le moteur, le sens anti-horaire.
  if (layer.rotate !== undefined) out.rotate = layer.rotate === 0 ? 0 : -layer.rotate;
  if (layer.effect !== undefined) out.effect = layer.effect;
  if (layer.id !== layer.storage) out.layerID = layer.id;
  if (layer.crop) {
    out.srcleft = layer.crop.srcLeft;
    out.srctop = layer.crop.srcTop;
    out.srczoomx = layer.crop.srcZoomX;
    out.srczoomy = layer.crop.srcZoomY;
    if (layer.crop.srcRotate !== undefined) out.srcrotate = layer.crop.srcRotate;
    out.width = layer.crop.width;
    out.height = layer.crop.height;
  }
  return out;
}

/** Page du port au format de l'oracle (positions de fond par défaut résolues si `dims` est fourni). */
export function pageOf(page: PageState, dims?: ImageDims): OraclePage {
  const base: OracleLayer = { kind: "base", storage: page.background ?? "" };
  const size = page.background ? dimsOf(dims, page.background) : undefined;
  const left = page.bgLeft ?? (size ? Math.trunc((SCREEN_W - size.width) / 2) : undefined);
  const top = page.bgTop ?? (size ? SCREEN_H - size.height + BG_MARGIN : undefined);
  if (left !== undefined) base.left = left;
  if (top !== undefined) base.top = top;
  if (page.bgZoomX !== undefined) base.zoomx = page.bgZoomX;
  if (page.bgZoomY !== undefined) base.zoomy = page.bgZoomY;
  if (page.bgRotate !== undefined) base.rotate = page.bgRotate === 0 ? 0 : -page.bgRotate;
  if (page.bgEffect !== undefined) base.effect = page.bgEffect;
  // Les calques logés dans un partbg (`partbgid=`) ne sont pas encore journalisés côté PC.
  const layers = page.layers.filter((l) => l.visible !== false && !l.partbgId).map(layerOf);
  return { base, layers };
}

// ── Comparaison ──

export type DiffKind =
  | "bg.storage"
  | "bg.position"
  | "bg.transform"
  | "layer.missing"
  | "layer.extra"
  | "layer.position"
  | "layer.opacity"
  | "layer.z"
  | "layer.transform"
  | "partbg.crop";

export type Diff = { kind: DiffKind; page: "fore" | "back"; storage: string; pc?: unknown; port?: unknown };

export type Tolerance = { position: number; opacity: number; zoom: number; rotate: number };
export const DEFAULT_TOLERANCE: Tolerance = { position: 2, opacity: 3, zoom: 1, rotate: 0.5 };

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const differs = (a: unknown, b: unknown, tol: number, neutral?: number): boolean => {
  const x = num(a) ?? neutral;
  const y = num(b) ?? neutral;
  if (x === undefined || y === undefined) return false;
  return Math.abs(x - y) > tol;
};

/** Calques groupés par fichier ; plusieurs calques d'un même fichier sont appariés dans l'ordre z. */
function byStorage(layers: OracleLayer[]): Map<string, OracleLayer[]> {
  const map = new Map<string, OracleLayer[]>();
  const sorted = [...layers].sort((a, b) => (num(a.absolute) ?? 0) - (num(b.absolute) ?? 0));
  for (const layer of sorted) {
    const key = normStorageKey(layer.storage);
    if (!key) continue;
    const list = map.get(key) ?? [];
    list.push(layer);
    map.set(key, list);
  }
  return map;
}

export function comparePage(pc: OraclePage, port: OraclePage, page: "fore" | "back", tol: Tolerance = DEFAULT_TOLERANCE): Diff[] {
  const diffs: Diff[] = [];
  const pcBg = normStorageKey(pc.base.storage);
  const portBg = normStorageKey(port.base.storage);
  if (pcBg !== portBg) {
    diffs.push({ kind: "bg.storage", page, storage: pcBg || portBg, pc: pcBg, port: portBg });
  } else if (pcBg) {
    if (differs(pc.base.left, port.base.left, tol.position) || differs(pc.base.top, port.base.top, tol.position)) {
      diffs.push({ kind: "bg.position", page, storage: pcBg, pc: [pc.base.left, pc.base.top], port: [port.base.left, port.base.top] });
    }
    if (
      differs(pc.base.zoomx, port.base.zoomx, tol.zoom, 100) ||
      differs(pc.base.zoomy, port.base.zoomy, tol.zoom, 100) ||
      differs(pc.base.rotate, port.base.rotate, tol.rotate, 0)
    ) {
      diffs.push({
        kind: "bg.transform",
        page,
        storage: pcBg,
        pc: [pc.base.zoomx, pc.base.zoomy, pc.base.rotate],
        port: [port.base.zoomx, port.base.zoomy, port.base.rotate],
      });
    }
  }

  const pcLayers = byStorage(pc.layers);
  const portLayers = byStorage(port.layers);
  for (const key of new Set([...pcLayers.keys(), ...portLayers.keys()])) {
    const a = pcLayers.get(key) ?? [];
    const b = portLayers.get(key) ?? [];
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      const x = a[i];
      const y = b[i];
      if (!y) {
        diffs.push({ kind: "layer.missing", page, storage: key, pc: x?.kind });
        continue;
      }
      if (!x) {
        diffs.push({ kind: "layer.extra", page, storage: key, port: y.kind });
        continue;
      }
      // Animation encore en cours côté PC : position, opacité et transformations sont des valeurs
      // intermédiaires, le port enregistre les valeurs finales. Seul le z reste comparable.
      if (x.acting) {
        if (num(x.absolute) !== undefined && num(y.absolute) !== undefined && x.absolute !== y.absolute) {
          diffs.push({ kind: "layer.z", page, storage: key, pc: x.absolute, port: y.absolute });
        }
        continue;
      }
      if (differs(x.center, y.center, tol.position) || differs(x.vcenter, y.vcenter, tol.position)) {
        diffs.push({ kind: "layer.position", page, storage: key, pc: [x.center, x.vcenter], port: [y.center, y.vcenter] });
      }
      if (differs(x.opacity, y.opacity, tol.opacity, 255)) {
        diffs.push({ kind: "layer.opacity", page, storage: key, pc: x.opacity, port: y.opacity });
      }
      if (num(x.absolute) !== undefined && num(y.absolute) !== undefined && x.absolute !== y.absolute) {
        diffs.push({ kind: "layer.z", page, storage: key, pc: x.absolute, port: y.absolute });
      }
      if (
        differs(x.zoomx, y.zoomx, tol.zoom, 100) ||
        differs(x.zoomy, y.zoomy, tol.zoom, 100) ||
        differs(x.rotate, y.rotate, tol.rotate, 0)
      ) {
        diffs.push({ kind: "layer.transform", page, storage: key, pc: [x.zoomx, x.zoomy, x.rotate], port: [y.zoomx, y.zoomy, y.rotate] });
      }
      if (
        x.kind === "partbg" &&
        (differs(x.srcleft, y.srcleft, tol.position) ||
          differs(x.srctop, y.srctop, tol.position) ||
          differs(x.srczoomx, y.srczoomx, tol.zoom, 100) ||
          differs(x.srczoomy, y.srczoomy, tol.zoom, 100))
      ) {
        diffs.push({
          kind: "partbg.crop",
          page,
          storage: key,
          pc: [x.srcleft, x.srctop, x.srczoomx, x.srczoomy],
          port: [y.srcleft, y.srctop, y.srczoomx, y.srczoomy],
        });
      }
    }
  }
  return diffs;
}

/**
 * Compare deux enregistrements alignés. Pendant une transition `nowait` encore en cours, le moteur
 * n'a pas encore échangé les pages : l'image d'arrivée est sur back, alors que le port applique
 * l'échange tout de suite. On compare alors la page fore du port à la page back du PC.
 */
export function compareRecord(pc: OracleRecord, port: OracleRecord, tol: Tolerance = DEFAULT_TOLERANCE): Diff[] {
  const pcVisible = (pc.trans ?? 0) > 0 ? pc.back : pc.fore;
  return comparePage(pcVisible, port.fore, "fore", tol);
}

export type ScriptReport = {
  script: string;
  aligned: number;
  pcOnly: number;
  portOnly: number;
  stopsWithDiff: number;
  byKind: Partial<Record<DiffKind, number>>;
  examples: { key: string; line?: number; diffs: Diff[] }[];
};

export type CompareReport = {
  scripts: ScriptReport[];
  totals: { aligned: number; stopsWithDiff: number; byKind: Partial<Record<DiffKind, number>> };
};

export function compareJournals(
  pcRecords: readonly OracleRecord[],
  portRecords: readonly OracleRecord[],
  options: { tolerance?: Tolerance; maxExamples?: number } = {},
): CompareReport {
  const tol = options.tolerance ?? DEFAULT_TOLERANCE;
  const maxExamples = options.maxExamples ?? 10;
  const index = (records: readonly OracleRecord[]) => {
    const map = new Map<string, OracleRecord>();
    // Une page relue (retour arrière, boucle) : on garde le premier passage.
    for (const r of records) if (r.tag !== "s" && !map.has(recordKey(r))) map.set(recordKey(r), r);
    return map;
  };
  const pcMap = index(pcRecords);
  const portMap = index(portRecords);
  const scripts = new Map<string, ScriptReport>();
  const reportFor = (script: string): ScriptReport => {
    let report = scripts.get(script);
    if (!report) {
      report = { script, aligned: 0, pcOnly: 0, portOnly: 0, stopsWithDiff: 0, byKind: {}, examples: [] };
      scripts.set(script, report);
    }
    return report;
  };
  const totals: CompareReport["totals"] = { aligned: 0, stopsWithDiff: 0, byKind: {} };
  for (const [key, pc] of pcMap) {
    const report = reportFor(normScript(pc.script));
    const port = portMap.get(key);
    if (!port) {
      report.pcOnly++;
      continue;
    }
    report.aligned++;
    totals.aligned++;
    const diffs = compareRecord(pc, port, tol);
    if (diffs.length === 0) continue;
    report.stopsWithDiff++;
    totals.stopsWithDiff++;
    for (const d of diffs) {
      report.byKind[d.kind] = (report.byKind[d.kind] ?? 0) + 1;
      totals.byKind[d.kind] = (totals.byKind[d.kind] ?? 0) + 1;
    }
    if (report.examples.length < maxExamples) report.examples.push({ key, line: pc.line, diffs });
  }
  for (const [key, port] of portMap) {
    if (!pcMap.has(key) && scripts.has(normScript(port.script))) reportFor(normScript(port.script)).portOnly++;
  }
  return { scripts: [...scripts.values()].sort((a, b) => a.script.localeCompare(b.script)), totals };
}

/** Lit un journal JSON Lines (UTF-8 ou UTF-16 avec BOM, écrit par KiriKiri). */
export function parseJournal(bytes: Uint8Array): OracleRecord[] {
  let text: string;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) text = new TextDecoder("utf-16le").decode(bytes.subarray(2));
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) text = new TextDecoder("utf-16be").decode(bytes.subarray(2));
  else text = new TextDecoder("utf-8").decode(bytes).replace(/^\uFEFF/, "");
  const records: OracleRecord[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    // Les premiers journaux du plugin écrivaient les réels du TJS tels quels (`+0.0`).
    records.push(JSON.parse(trimmed.replace(/([:,[])\+(?=\d)/g, "$1")) as OracleRecord);
  }
  return records;
}

export function formatReport(report: CompareReport): string {
  const kinds = (byKind: Partial<Record<DiffKind, number>>) =>
    Object.entries(byKind)
      .sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0))
      .map(([k, n]) => `${k} ${n}`)
      .join(", ") || "—";
  const lines: string[] = [];
  lines.push("# Oracle PC — comparaison moteur d'origine / port", "");
  lines.push(
    `Arrêts alignés : ${report.totals.aligned} · avec écart : ${report.totals.stopsWithDiff} · écarts : ${kinds(report.totals.byKind)}`,
    "",
  );
  lines.push("| Script | Alignés | Avec écart | PC seul | Port seul | Écarts |", "|---|---|---|---|---|---|");
  for (const s of report.scripts) {
    lines.push(`| ${s.script} | ${s.aligned} | ${s.stopsWithDiff} | ${s.pcOnly} | ${s.portOnly} | ${kinds(s.byKind)} |`);
  }
  for (const s of report.scripts) {
    if (s.examples.length === 0) continue;
    lines.push("", `## ${s.script}`, "");
    for (const ex of s.examples) {
      const where = ex.line !== undefined ? ` (ligne ${ex.line + 1})` : "";
      lines.push(`- \`${ex.key}\`${where}`);
      for (const d of ex.diffs) {
        lines.push(`  - ${d.kind} ${d.page} \`${d.storage}\` : PC ${JSON.stringify(d.pc)} / port ${JSON.stringify(d.port)}`);
      }
    }
  }
  return lines.join("\n") + "\n";
}
