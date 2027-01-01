/**
 * Préchauffeur de chapitre en arrière-plan (Phase 4 perf).
 *
 * Pendant la lecture, alimente discrètement le cache du Service Worker (`mahoyo-assets-<version>`)
 * avec les images, timelines et pistes audio du chapitre courant et des scripts suivants afin de
 * ramener la latence réseau à 0 ms même sur un hébergement distant.
 *
 * Garde-fous stricts :
 * - désactivé si `saveData` est actif ou sur réseau lent (`slow-2g` / `2g`) ;
 * - désactivé si le quota de stockage atteint ≥ 80 % (`navigator.storage.estimate()`) ;
 * - inactif s'il n'y a pas de Service Worker actif (`navigator.serviceWorker.controller`) ;
 * - mis en pause tant que le joueur ou le lookahead P0 est actif (`isBusy`).
 */
import type { AssetResolver } from "./asset-resolver.js";
import type { StoryChain } from "./story-chain.js";
import { lookupTimeline, type TimelineData } from "./timeline.js";
import type { ParsedScript } from "@/kag/types.js";

/** Seuil maximal d'utilisation du quota disque au-delà duquel le préchauffage s'arrête. */
export const WARMUP_QUOTA_RATIO_LIMIT = 0.8;
/** Taille d'un lot envoyé au Service Worker par message `WARM_ASSETS`. */
export const WARMUP_BATCH_SIZE = 30;
/** Pause entre deux lots pour ne pas concurrencer la lecture (ms). */
const WARMUP_BATCH_GAP_MS = 250;

export type WarmupEnv = {
  connection?: { saveData?: boolean; effectiveType?: string } | null;
  estimateStorage?: () => Promise<{ usage?: number; quota?: number }>;
};

/** Vrai si le réseau et le quota disque autorisent le préchauffage en arrière-plan. */
export async function shouldAllowWarmup(env: WarmupEnv = {}): Promise<boolean> {
  const nav =
    typeof navigator !== "undefined"
      ? (navigator as Navigator & {
          connection?: { saveData?: boolean; effectiveType?: string };
          storage?: { estimate?: () => Promise<{ usage?: number; quota?: number }> };
        })
      : null;
  const conn = env.connection !== undefined ? env.connection : nav?.connection;
  if (conn?.saveData) return false;
  if (conn?.effectiveType === "slow-2g" || conn?.effectiveType === "2g") return false;

  const estimate = env.estimateStorage ?? (nav?.storage?.estimate ? () => nav.storage!.estimate!() : undefined);
  if (estimate) {
    try {
      const { usage, quota } = await estimate();
      if (typeof usage === "number" && typeof quota === "number" && quota > 0) {
        if (usage / quota >= WARMUP_QUOTA_RATIO_LIMIT) return false;
      }
    } catch {
      // Estimation indisponible : on ne bloque pas le préchauffage pour autant.
    }
  }
  return true;
}

/**
 * Liste les scripts à venir depuis `currentFile` (lui inclus, puis enchaînements/choix suivants
 * jusqu'à `maxScripts`) pour préchauffer le chapitre courant et l'entrée du suivant.
 */
export function collectUpcomingChapterFiles(
  chain: StoryChain | null,
  currentFile: string,
  maxScripts = 5,
): string[] {
  const result: string[] = [];
  if (!currentFile) return result;
  const seen = new Set<string>();
  const queue: string[] = [currentFile];

  const lookupRoutes = (file: string) => {
    if (!chain) return [];
    const direct = chain.next[file];
    if (direct) return direct;
    const lower = file.toLowerCase();
    for (const [k, routes] of Object.entries(chain.next)) {
      if (k.toLowerCase() === lower) return routes;
    }
    return [];
  };

  while (queue.length > 0 && result.length < maxScripts) {
    const file = queue.shift()!;
    const key = file.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(file);
    for (const route of lookupRoutes(file)) {
      if (!seen.has(route.to.toLowerCase())) queue.push(route.to);
      for (const extra of route.then ?? []) {
        if (!seen.has(extra.toLowerCase())) queue.push(extra);
      }
    }
  }
  return result;
}

/** Extrait toutes les URLs d'assets (images, fonds, timelines, audio présents au manifeste) d'un script parsé. */
export function collectScriptAssetUrls(
  script: ParsedScript,
  scriptName: string,
  resolver: AssetResolver,
  timelines: TimelineData | null,
): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();
  const isColor = (s: string | undefined): boolean => !s || s === "black" || s === "white" || s === "void";

  const addBg = (storage: string | undefined): void => {
    if (isColor(storage)) return;
    const url = resolver.background(storage!);
    if (url && !seen.has(url)) {
      seen.add(url);
      urls.push(url);
    }
  };
  const addImg = (storage: string | undefined): void => {
    if (isColor(storage)) return;
    const url = resolver.image(storage!);
    if (url && !seen.has(url)) {
      seen.add(url);
      urls.push(url);
    }
  };
  const addAudio = (kind: "bgm" | "se", storage: string | undefined): void => {
    if (!storage || !resolver.hasAudio(storage)) return;
    const url = kind === "bgm" ? resolver.bgm(storage) : resolver.se(storage);
    if (url && !seen.has(url)) {
      seen.add(url);
      urls.push(url);
    }
  };

  for (const page of script.pages) {
    for (const inst of page.instructions) {
      if (inst.kind === "bg") {
        addBg(inst.storage);
      } else if (inst.kind === "image" || inst.kind === "fg" || inst.kind === "infg") {
        addImg(inst.storage);
      } else if (inst.kind === "partbg") {
        addImg(inst.storage);
        addBg(inst.bgstorage ?? inst.crop?.bgStorage);
      } else if (inst.kind === "raw" && inst.command === "ev") {
        addImg(inst.args.storage);
      } else if (inst.kind === "play") {
        addAudio("bgm", inst.storage);
      } else if (inst.kind === "se" || inst.kind === "seact") {
        addAudio("se", inst.storage);
      } else if (inst.kind === "playtimeline" && timelines) {
        const tl = lookupTimeline(timelines, scriptName, inst.scene);
        if (tl) {
          for (const bg of tl.bg) addBg(bg.storage);
          for (const layer of tl.layers ?? []) addImg(layer.storage);
          for (const entry of tl.audio) {
            if (entry.action === "play") addAudio(entry.channel, entry.storage);
          }
        }
      }
    }
  }
  return urls;
}

export type WarmSwOptions = {
  signal?: AbortSignal;
  /** Retourne true tant que le player est occupé (loading / lookahead P0) : met les lots en pause. */
  isBusy?: () => boolean;
  /** Contrôleur SW injectable (tests) ; défaut : `navigator.serviceWorker?.controller`. */
  controller?: { postMessage(message: unknown): void } | null;
  /** Pause entre lots (ms) ; défaut : 250 ms. */
  gapMs?: number;
};

/** Envoie les URLs par lots au Service Worker actif (`WARM_ASSETS`). No-op sans SW actif. */
export async function warmUrlsInServiceWorker(
  urls: readonly string[],
  opts: WarmSwOptions = {},
): Promise<number> {
  const controller =
    opts.controller !== undefined
      ? opts.controller
      : typeof navigator !== "undefined"
        ? navigator.serviceWorker?.controller ?? null
        : null;
  if (!controller || urls.length === 0 || opts.signal?.aborted) return 0;

  const gapMs = opts.gapMs ?? WARMUP_BATCH_GAP_MS;
  let sent = 0;

  for (let i = 0; i < urls.length; i += WARMUP_BATCH_SIZE) {
    if (opts.signal?.aborted) break;
    // Attendre que les tâches P0 (chargement de scène / lookahead immédiat) soient libres.
    let spins = 0;
    while (opts.isBusy?.() && !opts.signal?.aborted && spins < 20) {
      spins += 1;
      await sleep(gapMs, opts.signal);
    }
    if (opts.signal?.aborted) break;

    const batch = urls.slice(i, i + WARMUP_BATCH_SIZE);
    try {
      controller.postMessage({ type: "WARM_ASSETS", urls: batch });
      sent += batch.length;
    } catch {
      console.debug("Envoi du lot de préchargement au Service Worker interrompu.");
      break;
    }
    if (i + WARMUP_BATCH_SIZE < urls.length && gapMs > 0) {
      await sleep(gapMs, opts.signal);
    }
  }
  return sent;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
