import "./main.css";
import "./ui/tokens.css";
import "./ui/menu-light.css";
import "./ui/theme.css";
import { createAssetResolver } from "@/core/asset-resolver.js";
import type { AssetResolver } from "@/core/asset-resolver.js";
import { applyViewportLayout, computeViewportLayout } from "@/core/display.js";
import { getPerfProbe } from "@/core/perf-probe.js";
import { mountPerfReportButton } from "@/ui/perf-report-button.js";
import { createDomStageRenderer } from "./renderer/stage-renderer.js";
import { createSoundEngine } from "./renderer/audio-manager.js";
import { DomUIManager } from "./ui/ui-manager.js";
import type { SaveTransferActions } from "./ui/save-load-screen.js";
import { Player } from "./ui/player.js";
import { HistoryRouter } from "./ui/router.js";
import { isReviewMode, mountReviewMode } from "./ui/review-mode.js";
import type { AssetManifest } from "@/core/asset-manifest.js";
import { parseLanguageImages, type LanguageImages } from "@/core/language-images.js";
import { parseVoiceIndex } from "@/core/voice-index.js";
import type { ImageDimensionsManifest } from "@/core/image-dimensions.js";
import type { SpriteMetaManifest, SpriteMetaTable } from "@/renderer/sprite-compose.js";
import { parseEnvColor, type EnvColorTable } from "@/kag/envcolor.js";
import { parseStoryChain, type StoryChain } from "@/core/story-chain.js";
import { chaptersToScripts } from "./ui/chapter-list.js";
import { createSaveStore, type ResilientSaveStore } from "./player/save-store-idb.js";
import { createCgProgress, trackCgImages } from "./player/cg-seen.js";
import { createLocalSettingsStore } from "./player/settings-store.js";
import type { ProgressAccess } from "./player/save-transfer.js";
import { downloadSaveExport, importSaveFile, pickSaveFile } from "./ui/save-transfer.js";
import { installFocusRingFallback } from "./ui/focus-modality.js";
import { parsePageIndex } from "@/player/page-progress.js";
import { installPwa } from "./pwa/register.js";

const ASSET_BASE = "/assets";
const MANIFEST_URL = `${ASSET_BASE}/asset-manifest.json`;
/** Données du moteur installées par le pipeline (effets d'ambiance `effect=屋外深夜`…). */
const ENV_COLOR_URL = `${ASSET_BASE}/data/others/envcolor.ksc`;

/** Charge un fichier JSON facultatif ; absent ou illisible (repli HTML du serveur) = `null`. */
async function loadOptionalJson(path: string): Promise<unknown> {
  try {
    const response = await fetch(`${ASSET_BASE}/${path}`);
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
}

/** Images propres aux traductions installées (`npm run translation`). */
async function loadLanguageImages(): Promise<LanguageImages[]> {
  const files = await Promise.all(["fr", "en"].map((language) => loadOptionalJson(`lang/${language}/images.json`)));
  return files.map(parseLanguageImages).filter((set) => set !== null);
}

/** Ajoute les métadonnées des sprites que seule la traduction apporte. */
function withLanguageSprites(base: SpriteMetaTable | undefined, sets: readonly LanguageImages[]): SpriteMetaTable | undefined {
  const extra: SpriteMetaTable = {};
  for (const { images } of sets) {
    for (const [key, { meta }] of Object.entries(images)) if (meta) extra[key] = meta;
  }
  return Object.keys(extra).length > 0 ? { ...extra, ...base } : base;
}

/** Charge les métadonnées des sprites composés (#426) ; absent = ancres de repli, visage par défaut. */
async function loadSpriteMeta(): Promise<SpriteMetaTable | undefined> {
  try {
    const response = await fetch(`${ASSET_BASE}/sprite-meta.json`);
    if (!response.ok) return undefined;
    const manifest = (await response.json()) as SpriteMetaManifest;
    return manifest.sprites ?? undefined;
  } catch {
    return undefined;
  }
}

/** Charge le manifeste des dimensions d'images généré au build (#315) ; absent = pas bloquant. */
async function loadImageDimensions(): Promise<Record<string, { width: number; height: number }>> {
  try {
    const response = await fetch(`${ASSET_BASE}/image-dimensions.json`);
    if (!response.ok) return {};
    const manifest = (await response.json()) as ImageDimensionsManifest;
    return manifest.dimensions ?? {};
  } catch {
    return {};
  }
}

/** Charge le manifest d'assets généré par le pipeline. */
async function loadManifest(): Promise<AssetManifest | undefined> {
  try {
    const res = await fetch(MANIFEST_URL);
    if (!res.ok) {
      console.warn(`[main] Manifest non trouvé (${res.status}), fallback sur les conventions.`);
      return undefined;
    }
    return (await res.json()) as AssetManifest;
  } catch (err) {
    console.warn("[main] Impossible de charger le manifest:", err);
    return undefined;
  }
}

/**
 * Charge la table des effets d'ambiance (`envcolor.ksc`) installée par le pipeline.
 * Absente (installation sans données `data/`) : les effets d'ambiance restent non appliqués.
 */
async function loadEnvColors(): Promise<EnvColorTable | undefined> {
  try {
    const res = await fetch(ENV_COLOR_URL);
    if (!res.ok) {
      console.warn(`[main] Effets d'ambiance non installés (${res.status}) : ${ENV_COLOR_URL}`);
      return undefined;
    }
    return parseEnvColor(new Uint8Array(await res.arrayBuffer()));
  } catch (err) {
    console.warn("[main] Impossible de charger envcolor.ksc:", err);
    return undefined;
  }
}

/** Charge la table d'enchaînement générée par `npm run chain` (absente : le jeu se limite au prologue). */
async function loadChain(resolver: AssetResolver): Promise<StoryChain | null> {
  try {
    const res = await fetch(resolver.chain());
    if (!res.ok) return null;
    return parseStoryChain(await res.json());
  } catch {
    return null;
  }
}

async function main() {
  // Sonde perf (#385) : no-op sans ?perf=1 ; marque le tout début du démarrage.
  const perf = getPerfProbe();
  perf.markBoot("load-start");
  // Focus visible des focus programmatiques (#257) : suivi de modalité clavier/pointeur installé
  // avant tout écran, pour les navigateurs (Firefox) qui ne propagent pas `:focus-visible`.
  installFocusRingFallback();
  const settingsStore = createLocalSettingsStore();
  // Suivi des CG vues (HUD-15, #208) : progression persistée, enveloppe le résolveur pour marquer
  // chaque image réellement demandée par le rendu.
  const cgProgress = createCgProgress(settingsStore);
  // Parallélisation du boot : manifest, dimensions, envcolors et progression CG chargent ensemble.
  const [manifest, imageDimensions, envEffects, baseSpriteMeta, languageImages, voices] = await Promise.all([
    loadManifest(),
    loadImageDimensions(),
    loadEnvColors(),
    loadSpriteMeta(),
    loadLanguageImages(),
    loadOptionalJson("voices.json").then(parseVoiceIndex),
    cgProgress.load(),
  ]);
  const spriteMeta = withLanguageSprites(baseSpriteMeta, languageImages);
  perf.markBoot("manifest-fetched");
  window.addEventListener("pagehide", () => void cgProgress.flush());
  // Galerie sonore (HUD-16, #209) : lecteur indépendant des canaux du jeu.
  const soundEngine = createSoundEngine();
  const baseResolver: AssetResolver = createAssetResolver({ baseUrl: ASSET_BASE, manifest, languageImages, voices });
  const resolver: AssetResolver = trackCgImages(baseResolver, cgProgress);

  // Crée le viewport logique 1280×720
  const app = document.getElementById("app") ?? document.body;
  const viewport = document.createElement("div");
  viewport.id = "viewport";
  app.appendChild(viewport);
  // #385 : bouton « Copier le rapport perf », monté seulement si ?perf=1 (aucun nœud sinon).
  mountPerfReportButton(perf);

  // Disposition initiale ; le player la recalcule selon les réglages (#177, #210).
  applyViewportLayout(
    viewport,
    computeViewportLayout(window.innerWidth, window.innerHeight, {
      fullscreen: false,
      mode: "fit",
      windowSize: "fit",
    }),
  );

  const [chain, pageIndex] = await Promise.all([loadChain(resolver), loadOptionalJson("page-index.json")]);

  // Instancie le player avec les vraies factories. L'écran titre propose Start, Load,
  // « Continuer » (autosave), Flowchart, Config et Extra (liste des chapitres).
  // Sauvegardes : IndexedDB (migration auto des anciennes clés localStorage), repli localStorage puis mémoire.
  const saveStore = createSaveStore();
  exposeSaveTransfer(saveStore, settingsStore);

  const player = new Player({
    root: viewport,
    pageIndex: parsePageIndex(pageIndex),
    resolver,
    // Effets d'ambiance `envcolor.ksc` (données installées par le pipeline).
    createStageRenderer: (deps) => createDomStageRenderer({ ...deps, envEffects, imageDimensions, spriteMeta }),
    createUIManager: () =>
      new DomUIManager({
        resolver,
        saveTransfer: saveTransferActions(saveStore, settingsStore),
        // Galerie CG (HUD-15, #208) : catalogue calculé à l'exécution depuis le manifeste de
        // l'utilisateur, progression des CG déjà vues.
        cgGallery: {
          images: () => resolver.imageEntries().map(({ key, url, kind, source }) => ({ key, url, kind, source })),
          seen: () => cgProgress.seen(),
        },
        // Galerie sonore (HUD-16, #209) : BGM du manifeste de l'utilisateur (titres et
        // compositeurs facultatifs, jamais commités) et lecteur indépendant.
        soundGallery: {
          tracks: () =>
            resolver
              .audioEntries()
              .filter((entry) => entry.kind === "bgm")
              .map(({ key, url, title, composer }) => ({ key, url, ...(title === undefined ? {} : { title }), ...(composer === undefined ? {} : { composer }) })),
          audio: soundEngine,
        },
      }),
    scripts: chaptersToScripts(chain),
    loadChain: async () => chain,
    saveStore,
    settingsStore,
    // Routes d'URL des écrans (#/title, #/load, #/config…) : lien direct, précédent = fermer l'écran (WEB-04, #204).
    router: new HistoryRouter(),
  });

  // Mode revue (#400) : monté seulement avec ?review=1 (alias ?mark=1) — aucun nœud ni écouteur sinon.
  if (isReviewMode(location.search)) {
    mountReviewMode({
      snapshot: () => player.reviewSnapshot(),
      assetsVersion: (manifest as { generatedAt?: string }).generatedAt ?? "unknown",
      pause: (paused) => player.reviewPause(paused),
    });
  }
}

/** Boutons Exporter / Importer de l'écran de sauvegarde (HUD-10, #196) ; la page est rechargée après un import. */
function saveTransferActions(saveStore: ResilientSaveStore, progress: ProgressAccess): SaveTransferActions {
  return {
    export: () => downloadSaveExport(saveStore, progress),
    import: async () => {
      const file = await pickSaveFile();
      if (!file) return null;
      const { message, report } = await importSaveFile(file, saveStore, progress);
      return { message, imported: (report?.imported.length ?? 0) > 0 };
    },
  };
}

/**
 * API de console d'export/import (en plus des boutons de l'écran de sauvegarde, HUD-10 #196) :
 * `await mahoyoSaves.export()` télécharge un JSON ; `await mahoyoSaves.import()` ouvre le sélecteur de fichier.
 * Recharger la page après un import pour que la progression fusionnée soit prise en compte par le player.
 */
function exposeSaveTransfer(saveStore: ResilientSaveStore, progress: ProgressAccess): void {
  const api = {
    backend: () => saveStore.backend(),
    export: () => downloadSaveExport(saveStore, progress),
    import: async () => {
      const file = await pickSaveFile();
      return file ? (await importSaveFile(file, saveStore, progress)).message : null;
    },
  };
  (window as unknown as { mahoyoSaves?: typeof api }).mahoyoSaves = api;
}

// PWA (#96) : enregistrement du service worker en production (coquille + assets hors ligne).
// Mode revue (#403) : pas de service worker (le serveur de revue ne sert pas /sw.js en JS).
if (!isReviewMode(location.search)) installPwa();

main().catch((err) => {
  console.error("[main] Erreur fatale:", err);
});
