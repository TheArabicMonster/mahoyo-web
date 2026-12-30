/**
 * Sonde de performance « scene-ready » (PERF-01 / #360, docs/PLAN_PERFORMANCE.md §1).
 *
 * Instrumentation **désactivée par défaut** : sans `?perf=1` dans l'URL, ce module ne pose aucun
 * marqueur, aucun `PerformanceObserver` et n'écrit rien sur `window` : il renvoie un objet no-op
 * partagé (coût nul pour le reste du player).
 *
 * Avec `?perf=1` :
 * - `performance.mark` `mh:img:request|fetched|decoded|painted` par image de scène ;
 * - `fetched` lit Resource Timing (`transferSize`, `workerStart`) pour classer **cache chaud/froid**
 *   et `preloaded` (via `markPreloaded`) ;
 * - `fetched → painted` donne la métrique `scene-ready` ;
 * - blocages : `PerformanceObserver` sur `long-animation-frame` (repli `longtask`), entrées > 50 ms ;
 * - INP : `PerformanceObserver` sur `event` (durée des interactions) ;
 * - mémoire : `measureUserAgentSpecificMemory()` si disponible + estimation w×h×4 quand les
 *   dimensions sont fournies (`noteDimensions`) ;
 * - tout est agrégé dans un tampon circulaire exposé sur `window.__mhPerf` (Playwright).
 *
 * Module pur : aucun accès au DOM en dehors de `window`/`performance`, testable en jsdom.
 */

/** Nombre maximal d'entrées conservées par tampon circulaire (marqueurs, blocages, événements). */
export const PERF_BUFFER_LIMIT = 2000;
/** Seuil des blocages retenus (ms), plan §1. */
export const LONG_FRAME_MS = 50;

export type PerfImageRecord = {
  url: string;
  request: number | null;
  fetched: number | null;
  decoded: number | null;
  painted: number | null;
  /** request → painted (ms), la métrique clé du plan. */
  sceneReady: number | null;
  /** true/false si Resource Timing est exploitable, null sinon. */
  cached: boolean | null;
  preloaded: boolean;
  /** transferSize / workerStart de Resource Timing quand disponibles. */
  transferSize: number | null;
  workerStart: number | null;
  /** Estimation mémoire w×h×4 (octets) si les dimensions sont connues. */
  bytes: number | null;
  /** Classification `preloaded-cache` | `preloaded` | `cold-cache` | `cold`. */
  kind: "preloaded-cache" | "preloaded" | "cold-cache" | "cold" | null;
};

export type PerfLongFrame = {
  startTime: number;
  duration: number;
  blockingDuration?: number;
  source: "long-animation-frame" | "longtask";
};

export type PerfEventEntry = { name: string; startTime: number; duration: number };

/** Stats du cache décodé LRU (PERF-05 / #368), injectées par le renderer. */
export type PerfImageCacheStats = {
  entries: number;
  bytes: number;
  limitBytes: number;
  hits: number;
  misses: number;
  evictions: number;
};

export type PerfBootName = "load-start" | "manifest-fetched" | "title-painted" | "first-text" | "load-end";
export type PerfTransitionWaitOutcome = "ready" | "waiting" | "timeout";
export type PerfTransitionWait = { duration: number; outcome: PerfTransitionWaitOutcome; at: number };
export type PerfAudioKind = "bgm" | "se";
export type PerfAudioPhase = "request" | "fetched" | "played" | "rejected";
export type PerfAudioCounters = { request: number; fetched: number; played: number; rejected: number };
export type PerfAudioSummary = { bgm: PerfAudioCounters; se: PerfAudioCounters };
export type PerfScriptSwitchKind = "chain" | "start" | "load" | "restore";
export type PerfScriptSwitch = {
  file: string;
  kind: PerfScriptSwitchKind;
  duration: number;
  cached: boolean;
  at: number;
};
export type PerfLatencyStats = { count: number; p50: number | null; p95: number | null; max: number | null };

export type PerfSummary = {
  enabled: boolean;
  images: number;
  sceneReady: { count: number; p50: number | null; p95: number | null; max: number | null };
  /** Taux d'images servies par le lookahead (%, 0..100), null si aucune image suivie. */
  lookaheadHitRate: number | null;
  kinds: Record<string, number>;
  longFrames: number;
  events: number;
  inp: number | null;
  /** Stats du cache décodé (#368) quand le renderer l'a branché, sinon null. */
  imageCache: PerfImageCacheStats | null;
  /** Marqueurs `mh:boot:*` (temps depuis le chargement, ms) — PERF-V2-01 / #385. */
  boot: Partial<Record<PerfBootName, number>>;
  /** Attentes de décodage avant transition (#362) : durée et issue. */
  transitionWait: {
    count: number;
    ready: number;
    waiting: number;
    timeout: number;
    p50: number | null;
    max: number | null;
    last: PerfTransitionWait | null;
  };
  /** Changements de script (chain / start / load / restore) : latence et cache hit. */
  scriptSwitch: {
    count: number;
    cached: number;
    p50: number | null;
    p95: number | null;
    max: number | null;
    last: PerfScriptSwitch | null;
  };
  /** Demandes/lectures audio (BGM/SE) — PERF-V2-01 / #385. */
  audio: PerfAudioSummary;
  /** Délai de démarrage audio (request → played, ms) par catégorie. */
  audioStartDelay: { bgm: PerfLatencyStats; se: PerfLatencyStats };
};

/** Contenu public exposé sur `window.__mhPerf` (lu par Playwright). */
export type PerfGlobal = {
  readonly enabled: true;
  readonly limit: number;
  readonly images: PerfImageRecord[];
  readonly longFrames: PerfLongFrame[];
  readonly events: PerfEventEntry[];
  memory: { bytes: number | null; supported: boolean } | null;
  readonly boot: Partial<Record<PerfBootName, number>>;
  readonly transitionWaits: readonly PerfTransitionWait[];
  readonly scriptSwitches: readonly PerfScriptSwitch[];
  readonly audio: PerfAudioSummary;
  summary(): PerfSummary;
};

/** Clé `sessionStorage` qui mémorise l'activation de la sonde (#391). */
export const PERF_STORAGE_KEY = "mh:perf";

/** Accès minimal au stockage de session (testable sans `window`). */
export type PerfStorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export type PerfRequestEnv = {
  /** `location.search` (défaut : URL réelle). */
  readonly search?: string;
  /** `location.hash` (défaut : URL réelle) : le flag peut être après le `#` (#391). */
  readonly hash?: string;
  /** `sessionStorage` (défaut : `window.sessionStorage`) ; `null` = pas de persistance. */
  readonly storage?: PerfStorageLike | null;
};

export type PerfProbeEnv = {
  /** `location.search` à la place de l'URL réelle (tests). */
  readonly search?: string;
  /** `location.hash` à la place de l'URL réelle (tests). */
  readonly hash?: string;
  /** Stockage de session injectable (tests). */
  readonly storage?: PerfStorageLike | null;
  /** Horloge (ms), défaut `performance.now`. */
  readonly now?: () => number;
  /** Deux rAF (tests : synchrone). */
  readonly nextFrame?: (fn: () => void) => void;
  /** Entrée Resource Timing pour une URL (tests : injectable). */
  readonly resourceEntry?: (url: string) => { transferSize?: number; workerStart?: number } | undefined;
  /** Taille du tampon circulaire (tests). */
  readonly limit?: number;
};

export type PerfTimelineMark = "timeline:start" | "timeline:end" | "tl:apply";

export interface PerfProbe {
  readonly enabled: boolean;
  /** À appeler quand la scène applique une image (bg, sprite, calque de timeline). */
  markRequest(url: string): void;
  markFetched(url: string): void;
  markDecoded(url: string): void;
  markPainted(url: string): void;
  /** Image déjà préchargée par le lookahead (classification). */
  markPreloaded(url: string): void;
  /** Dimensions natives pour l'estimation mémoire w×h×4 (image-dimensions.json). */
  noteDimensions(url: string, width: number, height: number): void;
  /**
   * Marque la requête puis suit l'image : `<img>` existant (sprite/calque, pas de requête
   * supplémentaire) ou, à défaut, une image de sonde créée pour un fond CSS.
   */
  trackImage(url: string, img?: HTMLImageElement): void;
  /** Branche les stats du cache décodé (no-op sans `?perf=1`, aucun coût). */
  setImageCacheStats(getter: () => PerfImageCacheStats | null): void;
  /** Marqueur `mh:boot:*` (idempotent) : manifest, titre peint, premier texte, chargement. */
  markBoot(name: PerfBootName): void;
  /** Attente de décodage avant transition (#362) : durée + issue (prête/attente/délai dépassé). */
  markTransitionWait(durationMs: number, outcome: PerfTransitionWaitOutcome): void;
  /** Changement de script (`chain` / `start` / `load` / `restore`) : durée totale et hit cache. */
  markScriptSwitch(file: string, kind: PerfScriptSwitchKind, durationMs: number, cached: boolean): void;
  /** Marqueur `mh:audio:*` : demande/arrivée/lecture/rejet d'un BGM ou SE. */
  markAudio(kind: PerfAudioKind, phase: PerfAudioPhase, detail?: { url?: string; durationMs?: number }): void;
  /** Marqueur `mh:timeline:start|end` et `mh:tl:apply` (#421) : retard d'une entrée sur l'horloge. */
  markTimeline(name: PerfTimelineMark, detail?: { index?: number; lateness?: number }): void;
  /** Résumé calculé (même objet que `window.__mhPerf.summary()`). */
  summary(): PerfSummary;
}

/** Sonde inerte : aucune marque, aucun observer, aucun accès à `window`. */
const NOOP: PerfProbe = Object.freeze({
  enabled: false,
  markRequest: () => {},
  markFetched: () => {},
  markDecoded: () => {},
  markPainted: () => {},
  markPreloaded: () => {},
  noteDimensions: () => {},
  trackImage: () => {},
  setImageCacheStats: () => {},
  markBoot: () => {},
  markTransitionWait: () => {},
  markScriptSwitch: () => {},
  markAudio: () => {},
  markTimeline: () => {},
  summary: () => EMPTY_SUMMARY,
});

const EMPTY_LATENCY: PerfLatencyStats = { count: 0, p50: null, p95: null, max: null };

const EMPTY_SUMMARY: PerfSummary = {
  enabled: false,
  images: 0,
  sceneReady: { count: 0, p50: null, p95: null, max: null },
  lookaheadHitRate: null,
  kinds: {},
  longFrames: 0,
  events: 0,
  inp: null,
  imageCache: null,
  boot: {},
  transitionWait: { count: 0, ready: 0, waiting: 0, timeout: 0, p50: null, max: null, last: null },
  scriptSwitch: { count: 0, cached: 0, p50: null, p95: null, max: null, last: null },
  audio: {
    bgm: { request: 0, fetched: 0, played: 0, rejected: 0 },
    se: { request: 0, fetched: 0, played: 0, rejected: 0 },
  },
  audioStartDelay: { bgm: { ...EMPTY_LATENCY }, se: { ...EMPTY_LATENCY } },
};

const NOOP_PROBE = NOOP;

let sharedProbe: PerfProbe | null = null;

/**
 * Sonde partagée de production (main/player/renderer/audio/UI) : une seule instance pour éviter
 * plusieurs observers. Retourne le no-op si `?perf=1` est absent (aucun coût, aucun nœud DOM).
 */
export function getPerfProbe(): PerfProbe {
  if (!sharedProbe) sharedProbe = createPerfProbe();
  return sharedProbe;
}

/** Paramètre `perf` d'une chaîne de requête `a=b&perf=1` (null si absent ou invalide). */
function perfParam(query: string): "1" | "0" | null {
  try {
    const value = new URLSearchParams(query.startsWith("?") ? query : `?${query}`).get("perf");
    return value === "1" ? "1" : value === "0" ? "0" : null;
  } catch {
    return null;
  }
}

/** Partie requête d'un hash de route : `#/title?perf=1` → `perf=1` (null si aucune). */
export function hashQuery(hash: string): string | null {
  const index = hash.indexOf("?");
  return index >= 0 ? hash.slice(index + 1) : null;
}

function defaultHash(): string {
  return typeof window !== "undefined" && typeof window.location?.hash === "string" ? window.location.hash : "";
}

function defaultSessionStorage(): PerfStorageLike | null {
  try {
    return typeof window !== "undefined" && window.sessionStorage ? window.sessionStorage : null;
  } catch {
    return null; // navigation privée / stockage refusé : pas de persistance, pas d'erreur.
  }
}

/**
 * Vrai si la sonde est demandée (#391), de façon robuste aux redirections :
 * - `?perf=1` dans `location.search` (URL recommandée `/?perf=1#/title`) ;
 * - `?perf=1` dans la partie requête **après le `#`** (`#/title?perf=1`) ;
 * - persistance `sessionStorage` `mh:perf=1` : une fois activée, la sonde survit à un
 *   redirect/reload même si l'URL perd le paramètre ;
 * - `?perf=0` (ou `mh:perf=0` en storage) désactive et nettoie la persistance.
 *
 * Sans aucun flag : aucun marqueur, aucun observer, aucun `window.__mhPerf`, aucun bouton.
 */
export function isPerfRequested(env: PerfRequestEnv = {}): boolean {
  const search = env.search ?? defaultSearch();
  const hash = env.hash ?? defaultHash();
  const storage = env.storage === undefined ? defaultSessionStorage() : env.storage;
  const read = (key: string): string | null => {
    try {
      return storage?.getItem(key) ?? null;
    } catch {
      return null;
    }
  };
  const write = (key: string, value: string): void => {
    try {
      storage?.setItem(key, value);
    } catch {
      /* stockage indisponible : simple absence de persistance */
    }
  };
  const clear = (): void => {
    try {
      storage?.removeItem(PERF_STORAGE_KEY);
    } catch {
      /* ignore */
    }
  };

  const hashFlag = hashQuery(hash);
  const explicit = perfParam(search) ?? (hashFlag ? perfParam(hashFlag) : null);
  if (explicit === "0") {
    clear();
    return false;
  }
  if (explicit === "1") {
    write(PERF_STORAGE_KEY, "1");
    return true;
  }
  const stored = read(PERF_STORAGE_KEY);
  if (stored === "1") return true;
  if (stored === "0") clear(); // ancienne valeur désactivée : nettoyage
  return false;
}

/** Vrai si l'URL (search seulement) demande la sonde (`?perf=1`) — conservé pour les tests. */
export function perfEnabled(search: string): boolean {
  try {
    return new URLSearchParams(search).get("perf") === "1";
  } catch {
    return false;
  }
}

function defaultSearch(): string {
  return typeof window !== "undefined" && typeof window.location?.search === "string" ? window.location.search : "";
}

function defaultNextFrame(fn: () => void): void {
  if (typeof requestAnimationFrame !== "function") return fn();
  requestAnimationFrame(() => requestAnimationFrame(fn));
}

function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[index]! * 100) / 100;
}

/** Pousse dans un tampon circulaire (garde les `limit` dernières entrées). */
function pushCircular<T>(buffer: T[], value: T, limit: number): void {
  buffer.push(value);
  if (buffer.length > limit) buffer.splice(0, buffer.length - limit);
}

/** Agrège les attentes de décodage (durée et issue) pour le résumé. */
export function summarizeTransitionWaits(waits: readonly PerfTransitionWait[]): PerfSummary["transitionWait"] {
  const durations = waits.map((w) => w.duration);
  const count = (outcome: PerfTransitionWaitOutcome): number => waits.filter((w) => w.outcome === outcome).length;
  return {
    count: waits.length,
    ready: count("ready"),
    waiting: count("waiting"),
    timeout: count("timeout"),
    p50: percentile(durations, 50),
    max: durations.length ? Math.round(Math.max(...durations) * 100) / 100 : null,
    last: waits[waits.length - 1] ?? null,
  };
}

function summarizeLatency(values: readonly number[]): PerfLatencyStats {
  return {
    count: values.length,
    p50: percentile(values, 50),
    p95: percentile(values, 95),
    max: values.length ? Math.round(Math.max(...values) * 100) / 100 : null,
  };
}

function normalizeAudioKey(url: string | undefined): string {
  if (!url) return "";
  try {
    return new URL(url, typeof location !== "undefined" ? location.href : "http://localhost").pathname;
  } catch {
    return url;
  }
}

/**
 * Crée la sonde. Retourne le no-op partagé si `?perf=1` est absent.
 * Aucun observer n'est installé dans ce cas (exigence #360).
 */
export function createPerfProbe(env: PerfProbeEnv = {}): PerfProbe {
  const search = env.search ?? defaultSearch();
  if (!isPerfRequested({ search, hash: env.hash, storage: env.storage })) return NOOP_PROBE;

  const now = env.now ?? (() => (typeof performance !== "undefined" ? performance.now() : Date.now()));
  const nextFrame = env.nextFrame ?? defaultNextFrame;
  const limit = env.limit ?? PERF_BUFFER_LIMIT;
  const resourceEntry =
    env.resourceEntry ??
    ((url: string) => {
      if (typeof performance === "undefined" || typeof performance.getEntriesByName !== "function") return undefined;
      const entries = performance.getEntriesByName(url, "resource") as PerformanceResourceTiming[];
      return entries[entries.length - 1];
    });

  const records = new Map<string, PerfImageRecord>();
  const images: PerfImageRecord[] = [];
  const longFrames: PerfLongFrame[] = [];
  const events: PerfEventEntry[] = [];
  const dimensions = new Map<string, { width: number; height: number }>();
  const preloaded = new Set<string>();
  let memory: { bytes: number | null; supported: boolean } | null = null;
  let imageCacheStats: (() => PerfImageCacheStats | null) | null = null;
  const boot: Partial<Record<PerfBootName, number>> = {};
  const transitionWaits: PerfTransitionWait[] = [];
  const scriptSwitches: PerfScriptSwitch[] = [];
  const audio: PerfAudioSummary = {
    bgm: { request: 0, fetched: 0, played: 0, rejected: 0 },
    se: { request: 0, fetched: 0, played: 0, rejected: 0 },
  };
  const audioRequestAt = new Map<string, number>();
  const audioStartDelays: { bgm: number[]; se: number[] } = { bgm: [], se: [] };

  const mark = (name: string, url: string): number => {
    const time = now();
    try {
      if (typeof performance !== "undefined" && typeof performance.mark === "function") {
        performance.mark(name, { detail: { url } });
      }
    } catch {
      // jsdom / vieux navigateurs : le tampon ci-dessous reste la source de vérité.
    }
    return time;
  };

  const recordFor = (url: string): PerfImageRecord => {
    let record = records.get(url);
    if (record) return record;
    record = {
      url,
      request: null,
      fetched: null,
      decoded: null,
      painted: null,
      sceneReady: null,
      cached: null,
      preloaded: preloaded.has(url),
      transferSize: null,
      workerStart: null,
      bytes: null,
      kind: null,
    };
    records.set(url, record);
    pushCircular(images, record, limit);
    return record;
  };

  const classify = (record: PerfImageRecord): void => {
    const dims = dimensions.get(record.url);
    if (dims) record.bytes = dims.width * dims.height * 4;
    record.preloaded = record.preloaded || preloaded.has(record.url);
    if (record.cached === null && record.kind === null) return;
    if (record.preloaded && record.cached) record.kind = "preloaded-cache";
    else if (record.preloaded) record.kind = "preloaded";
    else if (record.cached) record.kind = "cold-cache";
    else record.kind = "cold";
  };

  const touchGlobal = (): void => {
    if (typeof window === "undefined") return;
    (window as unknown as { __mhPerf?: PerfGlobal }).__mhPerf = global;
  };

  const summary = (): PerfSummary => {
    const ready = images.map((r) => r.sceneReady).filter((v): v is number => typeof v === "number");
    const kinds: Record<string, number> = {};
    let preloadedCount = 0;
    for (const record of images) {
      if (record.kind) kinds[record.kind] = (kinds[record.kind] ?? 0) + 1;
      if (record.preloaded) preloadedCount += 1;
    }
    const lookaheadHitRate = images.length > 0 ? Math.round((preloadedCount / images.length) * 10000) / 100 : null;
    const inp = events.reduce((max, e) => Math.max(max, e.duration), 0);
    const switchDurations = scriptSwitches.map((s) => s.duration);
    return {
      enabled: true,
      images: images.length,
      sceneReady: { count: ready.length, p50: percentile(ready, 50), p95: percentile(ready, 95), max: ready.length ? Math.round(Math.max(...ready) * 100) / 100 : null },
      lookaheadHitRate,
      kinds,
      longFrames: longFrames.length,
      events: events.length,
      inp: events.length ? Math.round(inp * 100) / 100 : null,
      imageCache: imageCacheStats ? imageCacheStats() : null,
      boot: { ...boot },
      transitionWait: summarizeTransitionWaits(transitionWaits),
      scriptSwitch: {
        count: scriptSwitches.length,
        cached: scriptSwitches.filter((s) => s.cached).length,
        p50: percentile(switchDurations, 50),
        p95: percentile(switchDurations, 95),
        max: switchDurations.length ? Math.round(Math.max(...switchDurations) * 100) / 100 : null,
        last: scriptSwitches[scriptSwitches.length - 1] ?? null,
      },
      audio: { bgm: { ...audio.bgm }, se: { ...audio.se } },
      audioStartDelay: {
        bgm: summarizeLatency(audioStartDelays.bgm),
        se: summarizeLatency(audioStartDelays.se),
      },
    };
  };

  const global: PerfGlobal = {
    enabled: true,
    limit,
    images,
    longFrames,
    events,
    memory,
    boot,
    transitionWaits,
    scriptSwitches,
    audio,
    summary,
  };

  // ── PerformanceObserver : blocages + INP ──

  const observe = (type: string, onEntry: (entry: PerformanceEntry) => void): void => {
    if (typeof PerformanceObserver !== "function") return;
    try {
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) onEntry(entry);
      });
      observer.observe({ type, buffered: false } as PerformanceObserverInit);
    } catch {
      // Type non supporté par ce navigateur : repli géré par l'appelant.
    }
  };

  observe("long-animation-frame", (entry) => {
    const loaf = entry as PerformanceEntry & { blockingDuration?: number };
    if (entry.duration <= LONG_FRAME_MS) return;
    pushCircular(longFrames, { startTime: entry.startTime, duration: entry.duration, blockingDuration: loaf.blockingDuration, source: "long-animation-frame" }, limit);
    touchGlobal();
  });
  // Repli si `long-animation-frame` n'est pas supporté (Firefox/Safari) : ne double pas Chromium
  // (le premier observer reçoit les entrées, le second reste inerte).
  if (typeof PerformanceObserver !== "function" || !("supportedEntryTypes" in PerformanceObserver) || !PerformanceObserver.supportedEntryTypes.includes("long-animation-frame")) {
    observe("longtask", (entry) => {
      if (entry.duration <= LONG_FRAME_MS) return;
      pushCircular(longFrames, { startTime: entry.startTime, duration: entry.duration, source: "longtask" }, limit);
      touchGlobal();
    });
  }
  observe("event", (entry) => {
    const name = (entry as PerformanceEntry & { name: string }).name;
    pushCircular(events, { name, startTime: entry.startTime, duration: entry.duration }, limit);
    touchGlobal();
  });

  // Mémoire : API Chromium expérimentale, seulement si le flag est actif.
  if (typeof performance !== "undefined" && typeof (performance as Performance & { measureUserAgentSpecificMemory?: () => Promise<{ bytes: number }> }).measureUserAgentSpecificMemory === "function") {
    (performance as Performance & { measureUserAgentSpecificMemory: () => Promise<{ bytes: number }> })
      .measureUserAgentSpecificMemory()
      .then((result) => {
        memory = { bytes: result.bytes, supported: true };
        global.memory = memory;
        touchGlobal();
      })
      .catch(() => {
        memory = { bytes: null, supported: false };
        global.memory = memory;
        touchGlobal();
      });
  }

  const probe: PerfProbe = {
    enabled: true,
    markRequest(url) {
      const record = recordFor(url);
      if (record.request !== null) return; // une seule requête par image suivie
      record.request = mark("mh:img:request", url);
      touchGlobal();
    },
    markFetched(url) {
      const record = recordFor(url);
      if (record.fetched !== null) return;
      record.fetched = mark("mh:img:fetched", url);
      const rt = resourceEntry(url);
      if (rt) {
        record.transferSize = typeof rt.transferSize === "number" ? rt.transferSize : null;
        record.workerStart = typeof rt.workerStart === "number" ? rt.workerStart : null;
        record.cached = record.transferSize === 0;
      }
      classify(record);
      touchGlobal();
    },
    markDecoded(url) {
      const record = recordFor(url);
      if (record.decoded !== null) return;
      record.decoded = mark("mh:img:decoded", url);
      touchGlobal();
    },
    markPainted(url) {
      const record = recordFor(url);
      if (record.painted !== null) return;
      record.painted = mark("mh:img:painted", url);
      if (record.request !== null) record.sceneReady = Math.round((record.painted - record.request) * 100) / 100;
      classify(record);
      touchGlobal();
    },
    markPreloaded(url) {
      preloaded.add(url);
      const record = records.get(url);
      if (record) record.preloaded = true;
    },
    noteDimensions(url, width, height) {
      dimensions.set(url, { width, height });
      const record = records.get(url);
      if (record) {
        record.bytes = width * height * 4;
        classify(record);
        touchGlobal();
      }
    },
    setImageCacheStats(getter) {
      imageCacheStats = getter;
      touchGlobal();
    },
    markBoot(name) {
      if (boot[name] !== undefined) return; // idempotent : premier événement gagnant
      boot[name] = Math.round(now() * 100) / 100;
      try {
        performance.mark(`mh:boot:${name}`);
      } catch {
        /* tampon = source de vérité */
      }
      touchGlobal();
    },
    markTransitionWait(durationMs, outcome) {
      const entry: PerfTransitionWait = {
        duration: Math.round(Math.max(0, durationMs) * 100) / 100,
        outcome,
        at: Math.round(now() * 100) / 100,
      };
      pushCircular(transitionWaits, entry, limit);
      try {
        performance.mark("mh:transition:wait", { detail: { duration: entry.duration, outcome } });
      } catch {
        /* ignore */
      }
      touchGlobal();
    },
    markScriptSwitch(file, kind, durationMs, cached) {
      const entry: PerfScriptSwitch = {
        file,
        kind,
        duration: Math.round(Math.max(0, durationMs) * 100) / 100,
        cached,
        at: Math.round(now() * 100) / 100,
      };
      pushCircular(scriptSwitches, entry, limit);
      try {
        performance.mark("mh:script:switch", { detail: entry });
      } catch {
        /* ignore */
      }
      touchGlobal();
    },
    markTimeline(name, detail) {
      try {
        performance.mark(`mh:${name}`, { detail: detail ?? null });
      } catch {
        /* ignore */
      }
    },
    markAudio(kind, phase, detail) {
      audio[kind][phase] += 1;
      const key = `${kind}:${normalizeAudioKey(detail?.url)}`;
      if (phase === "request") {
        audioRequestAt.set(key, now());
        audioRequestAt.set(`${kind}:*`, now());
      } else if (phase === "played") {
        let delay: number | null = typeof detail?.durationMs === "number" ? detail.durationMs : null;
        if (delay === null) {
          const startedAt = audioRequestAt.get(key) ?? audioRequestAt.get(`${kind}:*`);
          if (startedAt !== undefined) {
            delay = now() - startedAt;
            audioRequestAt.delete(key);
          }
        }
        if (delay !== null) {
          pushCircular(audioStartDelays[kind], Math.round(Math.max(0, delay) * 100) / 100, limit);
        }
      }
      try {
        performance.mark(`mh:audio:${phase}`, { detail: { kind, ...detail } });
      } catch {
        /* ignore */
      }
      touchGlobal();
    },
    trackImage(url, elem) {
      probe.markRequest(url);
      const img = elem ?? (typeof Image === "function" ? new Image() : null);
      if (!img) {
        // Pas de DOM (tests) : on marque ce qui est observable sans image.
        probe.markFetched(url);
        probe.markDecoded(url);
        nextFrame(() => probe.markPainted(url));
        return;
      }
      const finish = (): void => {
        probe.markFetched(url);
        const done = (): void => {
          probe.markDecoded(url);
          nextFrame(() => probe.markPainted(url));
        };
        if (typeof img.decode === "function") img.decode().then(done).catch(done);
        else done();
      };
      if (img.complete && img.naturalWidth > 0) finish();
      else if (elem) img.addEventListener("load", finish, { once: true });
      else {
        img.addEventListener("load", finish, { once: true });
        img.src = url;
      }
    },
    summary,
  };

  touchGlobal();
  return probe;
}
