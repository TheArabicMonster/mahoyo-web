import { describe, it, expect, afterEach, vi } from "vitest";
import { createAssetResolver } from "@/core/asset-resolver.js";
import { Player, type PlayerDeps, type RuntimeLike } from "@/ui/player.js";
import { createMemorySaveStore, type SaveRecord } from "@/player/save-store.js";
import { createMemorySettingsStore } from "@/player/settings-store.js";
import { FakeAudioPlayer } from "../mocks/fake-audio-player.js";
import { FakeScreenTransitions } from "../mocks/fake-screen-transitions.js";
import { FakeUIManager } from "../mocks/fake-ui-manager.js";
import { RecordingStageRenderer } from "../renderer/recording-stage-renderer.js";
import { DEFAULT_AUDIO_SETTINGS, DEFAULT_DISPLAY_SETTINGS } from "@/renderer/types.js";
import type { RunOptions } from "@/renderer/types.js";
import { defaultShortcuts } from "@/core/shortcuts.js";
import type { RenderEvent, StageSnapshot, Step } from "@/kag/events.js";
import type { RuntimeSaveData } from "@/kag/runtime.js";
import type { ParsedScript } from "@/kag/types.js";
import type { StoryChain } from "@/core/story-chain.js";
import type { UIView } from "@/ui/types.js";
import type { LanguageIndex } from "@/core/language.js";
import { getUiLanguage, setUiLanguage, translate } from "@/ui/i18n.js";
import prologue from "../../fixtures/prologue.json";
import audioFixture from "../../fixtures/audio.json";

const display = (o: Partial<typeof DEFAULT_DISPLAY_SETTINGS> = {}) => ({ ...DEFAULT_DISPLAY_SETTINGS, ...o });
const audio = (o: Partial<typeof DEFAULT_AUDIO_SETTINGS> = {}) => ({ ...DEFAULT_AUDIO_SETTINGS, ...o });

/** Runtime qui rejoue des Steps et sait se repositionner (save/load/rollback). */
class ScriptedRuntime implements RuntimeLike {
  scriptLoader: RuntimeLike["scriptLoader"] = null;
  jumps: string[] = [];
  index = 0;
  constructor(private steps: Step[]) {}
  step(): Step {
    return (
      this.steps[this.index++] ?? {
        position: { scriptName: "t.ks", page: 99, instruction: 0 },
        events: [],
        stop: { kind: "end" },
      }
    );
  }
  async loadScript(_storage: string, _label?: string, _pushCallStack?: boolean): Promise<boolean> {
    return true;
  }
  jump(label: string): boolean {
    this.jumps.push(label);
    return true;
  }
  getSaveData(): RuntimeSaveData {
    return {
      scriptName: "t.ks",
      pc: this.index,
      instructionIndex: 0,
      segmentIndex: 0,
      state: {
        fore: { background: "", layers: [] },
        back: { background: "", layers: [] },
        bgm: null,
        se: null,
        variables: { f: {}, sf: {}, tf: {} },
        evalGlobal: {},
      },
      callStack: [],
      macros: {},
    };
  }
  async loadSaveData(data: RuntimeSaveData): Promise<boolean> {
    this.index = data.pc;
    return true;
  }
}

class TestStage extends RecordingStageRenderer {
  hurries = 0;
  hurryTexts = 0;
  restores = 0;
  applyCalls: { events: readonly RenderEvent[]; opts: RunOptions }[] = [];
  active = 0;
  maxActive = 0;
  gate: Promise<void> | null = null;
  indicators: (string | null)[] = [];
  /** Historique de l'indicateur d'attente non interruptible. */
  waitIndicator: boolean[] = [];
  nudges = 0;
  setWaitIndicator(active: boolean): void {
    this.waitIndicator.push(active);
  }
  nudgeWaitIndicator(): void {
    this.nudges++;
  }
  async apply(events: readonly RenderEvent[], opts: RunOptions): Promise<void> {
    this.active++;
    this.maxActive = Math.max(this.maxActive, this.active);
    this.applyCalls.push({ events, opts });
    await super.apply(events, opts);
    if (this.gate) await this.gate;
    this.active--;
  }
  hurry(): void {
    this.hurries++;
  }
  hurryText(): void {
    this.hurryTexts++;
  }
  setClickIndicator(style?: "line" | "page" | null): void {
    this.indicators.push(style ?? null);
  }
  /** Instantanés restaurés (load / rollback), pour vérifier ce qui est réappliqué. */
  restoreSnapshots: StageSnapshot[] = [];
  async restore(...args: Parameters<RecordingStageRenderer["restore"]>): Promise<void> {
    this.restores++;
    this.restoreSnapshots.push(args[0]);
    return super.restore(...args);
  }
}

const wait = (ms = 0) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, label = "condition"): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (cond()) return;
    await wait(2);
  }
  throw new Error(`timeout: ${label}`);
}

function setup(steps: Step[] = prologue as Step[], extra: Partial<PlayerDeps> = {}) {
  const stage = new TestStage();
  const audio = new FakeAudioPlayer();
  const ui = new FakeUIManager();
  const saveStore = createMemorySaveStore();
  const settingsStore = extra.settingsStore ?? createMemorySettingsStore();
  const transitions = new FakeScreenTransitions();
  const runtimes: ScriptedRuntime[] = [];
  const player = new Player({
    root: document.body,
    loadChain: async () => null,
    loadTimelines: async () => null,
    loadLanguages: async () => new Map(),
    loadGraph: async () => null,
    createStageRenderer: () => stage,
    createAudioPlayer: () => audio,
    createUIManager: () => ui,
    createRuntime: () => {
      const rt = new ScriptedRuntime(steps);
      runtimes.push(rt);
      return rt;
    },
    loadScript: async () => ({ pages: [], labels: {} }) as unknown as ParsedScript,
    saveStore,
    settingsStore,
    skipDelay: 1,
    transitions,
    ...extra,
  });
  return { player, stage, audio, ui, saveStore, settingsStore, runtimes, transitions };
}

let current: Player | null = null;
afterEach(async () => {
  setUiLanguage("fr");
  await current?.dispose();
  current = null;
});

async function start(ctx: ReturnType<typeof setup>) {
  current = ctx.player;
  await ctx.player.ready;
  ctx.player.startScript("t.ks");
  await until(() => ctx.player.currentState === "waiting-click", "waiting-click");
}

describe("Player", () => {
  it("charge les langues sans attendre la fin du chargement des chronologies", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const languages = vi.fn(async () => new Map());
    const timelines = vi.fn(async () => { await gate; return null; });
    const ctx = setup(undefined, { loadLanguages: languages, loadTimelines: timelines });
    current = ctx.player;
    try {
      await until(() => timelines.mock.calls.length > 0, "chronologies");
      expect(languages).toHaveBeenCalledOnce();
    } finally {
      release();
      await ctx.player.ready;
    }
  });

  it("ne demande pas la musique du titre si le manifeste ne la contient pas", async () => {
    const resolver = createAssetResolver({
      manifest: { version: 1, generatedAt: "", images: {}, audio: {}, scenarios: {} },
    });
    const ctx = setup(undefined, { resolver });
    current = ctx.player;
    await current.ready;
    expect(ctx.audio.events.some((event) => event.kind === "play" && event.channel === "bgm")).toBe(false);
  });

  it("déverrouille le son au premier geste sans conserver le second écouteur", async () => {
    const ctx = setup();
    current = ctx.player;
    await current.ready;
    expect(ctx.audio.events).toContainEqual(expect.objectContaining({ kind: "play", storage: "m35" }));
    const unlock = vi.spyOn(ctx.audio, "unlock");
    window.dispatchEvent(new Event("pointerdown"));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift" }));
    expect(unlock).toHaveBeenCalledTimes(1);
  });

  it("construit les composants, injecte les commandes et affiche le titre", async () => {
    const ctx = setup();
    current = ctx.player;
    await ctx.player.ready;
    expect(ctx.ui.commands).not.toBeNull();
    expect(ctx.ui.views.at(-1)).toMatchObject({ screen: "title", hasContinue: false });
    expect(ctx.audio.settings).not.toBeNull();
  });

  it("titre : aucun chapitre déverrouillé au premier lancement, celui lancé l'est ensuite (Extra > Archive, #199)", async () => {
    const scripts = [
      { id: "t", label: "Un", file: "t.ks", arc: "A" },
      { id: "u", label: "Deux", file: "u.ks", arc: "A" },
    ];
    const ctx = setup(prologue as Step[], { scripts });
    current = ctx.player;
    await ctx.player.ready;
    expect(ctx.ui.views.at(-1)).toMatchObject({ screen: "title", unlockedChapters: [] });

    ctx.player.startScript("t.ks");
    await until(() => ctx.player.currentState === "waiting-click", "waiting-click");
    ctx.player.advance();
    await until(() => ctx.stage.indicators.includes("page"));
    ctx.player.advance();
    await until(() => ctx.player.currentState === "title");
    expect(ctx.ui.views.at(-1)).toMatchObject({ screen: "title", unlockedChapters: ["t"] });
  });

  it("rejoue la fixture prologue de bout en bout puis revient au titre", async () => {
    const ctx = setup();
    await start(ctx);
    expect(ctx.stage.events.some((e) => e.kind === "text")).toBe(true);
    expect(ctx.stage.indicators).toContain("line");

    ctx.player.advance();
    await until(() => ctx.stage.indicators.includes("page"));
    ctx.player.advance();
    await until(() => ctx.player.currentState === "title");
    expect(ctx.ui.views.at(-1)).toMatchObject({ screen: "title" });
    expect(ctx.stage.maxActive).toBe(1);
  });

  it("route l'audio vers l'AudioPlayer et le visuel vers le StageRenderer", async () => {
    const ctx = setup(audioFixture as Step[]);
    current = ctx.player;
    await ctx.player.ready;
    ctx.player.startScript("t.ks");
    await until(() => ctx.player.currentState === "waiting-wait");
    expect(ctx.audio.events.length).toBeGreaterThan(0);
    expect(ctx.stage.events.every((e) => e.kind !== "audio")).toBe(true);
  });

  it("appelle audio.unlock() de façon synchrone dans advance et startScript", async () => {
    const ctx = setup();
    current = ctx.player;
    await ctx.player.ready;
    ctx.player.startScript("t.ks");
    expect(ctx.audio.unlocked).toBe(true);
    await until(() => ctx.player.currentState === "waiting-click");

    ctx.audio.unlocked = false;
    ctx.player.advance();
    expect(ctx.audio.unlocked).toBe(true);
  });

  it("appelle audio.unlock() de façon synchrone dans load", async () => {
    const ctx = setup();
    current = ctx.player;
    await ctx.player.ready;
    const promise = ctx.player.load(1);
    expect(ctx.audio.unlocked).toBe(true);
    await promise;
    expect(ctx.ui.toasts.at(-1)?.message).toContain("vide");
  });

  it("un clic pendant l'affichage du texte appelle hurryText() sans couper la transition (#316)", async () => {
    const ctx = setup();
    current = ctx.player;
    let release!: () => void;
    ctx.stage.gate = new Promise((r) => (release = r));
    await ctx.player.ready;
    ctx.player.startScript("t.ks");
    await until(() => ctx.stage.applyCalls.length > 0);
    ctx.player.advance();
    expect(ctx.stage.hurryTexts).toBe(1);
    // #316 : pas de hurry() global (qui couperait une transition en cours).
    expect(ctx.stage.hurries).toBe(0);
    release();
    await until(() => ctx.player.currentState === "waiting-click");
  });

  it("save puis load restaurent la scène et la position", async () => {
    const ctx = setup();
    await start(ctx);
    ctx.player.advance();
    await until(() => ctx.stage.indicators.includes("page"));
    await ctx.player.save(1);
    const record = ctx.saveStore.records.get("1");
    expect(record?.scriptFile).toBe("t.ks");
    expect(record?.stop).toMatchObject({ kind: "click", style: "page" });

    ctx.player.advance();
    await until(() => ctx.player.currentState === "title");

    await ctx.player.load(1);
    expect(ctx.stage.restores).toBe(1);
    await until(() => ctx.player.currentState === "waiting-click");
    expect(ctx.ui.views.some((v) => v.screen === "game")).toBe(true);

    ctx.player.advance();
    await until(() => ctx.player.currentState === "title");
  });

  it("restaure l'audio en boucle avec reduceAudio au load", async () => {
    const loopStep: Step = {
      position: { scriptName: "t.ks", page: 0, instruction: 0 },
      events: [{ kind: "audio", event: { kind: "play", channel: "bgm", storage: "theme", loop: true, volume: 0.7 } }],
      stop: { kind: "click", style: "page" },
    };
    const ctx = setup([loopStep]);
    await start(ctx);
    await ctx.player.save("quick");
    expect(ctx.saveStore.records.get("quick")?.audio.loops).toEqual([{ channel: "bgm", storage: "theme", volume: 0.7 }]);
    await ctx.player.load("quick");
    expect(ctx.audio.events).toEqual([{ kind: "play", channel: "bgm", storage: "theme", loop: true, volume: 0.7 }]);
  });

  it("deleteSave demande confirmation puis supprime", async () => {
    const ctx = setup();
    await start(ctx);
    await ctx.player.save(2);
    expect(ctx.saveStore.records.has("2")).toBe(true);
    await ctx.player.deleteSave(2);
    expect(ctx.ui.confirms).toHaveLength(1);
    expect(ctx.saveStore.records.has("2")).toBe(false);
  });

  it("save enregistre le titre de scène dérivé du sommaire local, sans commentaire ni verrou", async () => {
    const ctx = setup(prologue as Step[], {
      scripts: [{ id: "t", label: "Libellé local", file: "t.ks", arc: "Test" }],
    });
    await start(ctx);
    await ctx.player.save(1);
    expect(ctx.saveStore.records.get("1")).toMatchObject({ sceneTitle: "Libellé local", comment: "", locked: false });
  });

  it("save retombe sur le nom du fichier si le script est absent du sommaire", async () => {
    const ctx = setup(prologue as Step[], { scripts: [] });
    await start(ctx);
    await ctx.player.save(1);
    expect(ctx.saveStore.records.get("1")?.sceneTitle).toBe("t.ks");
  });

  it("save refuse d'écraser un emplacement verrouillé, sans confirmation", async () => {
    const ctx = setup();
    await start(ctx);
    await ctx.player.save(1);
    const before = ctx.saveStore.records.get("1")!;
    await ctx.saveStore.update(1, { locked: true });
    ctx.ui.toasts = [];

    ctx.player.advance();
    await until(() => ctx.player.currentState === "waiting-click" || ctx.player.currentState === "title");
    await ctx.player.save(1);
    expect(ctx.ui.confirms).toHaveLength(0);
    expect(ctx.ui.toasts.at(-1)?.message).toContain("verrouillé");
    expect(ctx.saveStore.records.get("1")).toEqual({ ...before, locked: true });
  });

  it("save peut de nouveau écraser après déverrouillage", async () => {
    const ctx = setup();
    await start(ctx);
    await ctx.player.save(1);
    await ctx.saveStore.update(1, { locked: true });
    await ctx.saveStore.update(1, { locked: false });
    await ctx.player.save(1);
    expect(ctx.ui.toasts.at(-1)?.message).toBe("Sauvegardé.");
  });

  it("deleteSave refuse de supprimer un emplacement verrouillé, sans confirmation", async () => {
    const ctx = setup();
    await start(ctx);
    await ctx.player.save(2);
    await ctx.saveStore.update(2, { locked: true });
    await ctx.player.deleteSave(2);
    expect(ctx.ui.confirms).toHaveLength(0);
    expect(ctx.ui.toasts.at(-1)?.message).toContain("verrouillé");
    expect(ctx.saveStore.records.has("2")).toBe(true);
  });

  it("updateSave enregistre commentaire (nettoyé) et verrou, y compris pour déverrouiller, puis rafraîchit l'écran", async () => {
    const ctx = setup();
    await start(ctx);
    await ctx.player.save(1);
    ctx.player.openScreen("load");
    await until(() => ctx.ui.views.at(-1)?.screen === "load");
    const before = ctx.ui.views.length;

    await ctx.player.updateSave(1, { comment: `  ${"x".repeat(100)}  `, locked: true });
    expect(ctx.saveStore.records.get("1")).toMatchObject({ comment: "x".repeat(60), locked: true });
    expect(ctx.ui.views.length).toBeGreaterThan(before);
    const view = ctx.ui.views.at(-1)!;
    if (view.screen !== "load") throw new Error("écran de chargement attendu");
    const slot = view.slots.find((s) => s.id === 1);
    expect(slot?.data).toMatchObject({ locked: true, comment: "x".repeat(60) });

    await ctx.player.updateSave(1, { locked: false });
    expect(ctx.saveStore.records.get("1")?.locked).toBe(false);
  });

  it("l'écran de chargement propose toute la grille : 2 emplacements spéciaux puis 118 numérotés", async () => {
    const ctx = setup();
    await start(ctx);
    ctx.player.openScreen("load");
    await until(() => ctx.ui.views.at(-1)?.screen === "load");
    const view = ctx.ui.views.at(-1);
    if (view?.screen !== "load") throw new Error("écran de chargement attendu");
    expect(view.slots).toHaveLength(120);
    expect(view.slots.slice(0, 3).map((s) => s.id)).toEqual(["auto", "quick", 1]);
    expect(view.slots.at(-1)?.id).toBe(118);
  });

  it("une ancienne sauvegarde sans titre ni verrou se charge dans le player", async () => {
    const ctx = setup();
    await start(ctx);
    await ctx.player.save(1);
    const old = ctx.saveStore.records.get("1")! as Partial<SaveRecord>;
    delete old.sceneTitle;
    delete old.comment;
    delete old.locked;
    await ctx.player.load(1);
    await until(() => ctx.player.currentState === "waiting-click", "chargement");
    expect(ctx.stage.restores).toBe(1);
  });

  it.each(["QuotaExceededError", "InvalidStateError"])("autosave après %s", async (name) => {
    const ctx = setup();
    const put = vi.spyOn(ctx.saveStore, "put").mockRejectedValueOnce(new DOMException("écriture", name));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await start(ctx);
      await until(() => put.mock.calls.length > 0, "tentative de sauvegarde");
      expect(put).toHaveBeenCalledTimes(name === "QuotaExceededError" ? 2 : 1);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("automatique"), name);
    } finally {
      warn.mockRestore();
    }
  });

  it("autosave à chaque clic et hasContinue au retour au titre", async () => {
    const ctx = setup();
    await start(ctx);
    await until(() => ctx.saveStore.records.has("auto"), "autosave");
    await ctx.player.returnToTitle();
    expect(ctx.ui.views.at(-1)).toMatchObject({ screen: "title", hasContinue: true });
  });

  it("après chargement d'une sauvegarde, on peut remonter aux points précédents", async () => {
    const first = setup();
    await start(first);
    first.player.advance();
    await until(() => (first.saveStore.records.get("auto")?.history?.length ?? 0) === 1, "autosave avec historique");
    const record = first.saveStore.records.get("auto")!;
    await first.player.dispose();

    const ctx = setup();
    current = ctx.player;
    await ctx.player.ready;
    await ctx.saveStore.put("auto", record);
    await ctx.player.load("auto");
    await until(() => ctx.player.currentState === "waiting-click", "chargement");
    expect(ctx.ui.statuses.at(-1)?.canRollback).toBe(true);
    await ctx.player.rollback();
    await until(() => ctx.player.currentState === "waiting-click");
    expect(ctx.ui.statuses.at(-1)?.canRollback).toBe(false);
  });

  it("rollback revient au point de clic précédent", async () => {
    const ctx = setup();
    await start(ctx);
    expect(ctx.ui.statuses.at(-1)?.canRollback).toBe(false);
    ctx.player.advance();
    await until(() => ctx.stage.indicators.includes("page"));
    await until(() => ctx.ui.statuses.at(-1)?.canRollback === true, "canRollback");

    await ctx.player.rollback();
    await until(() => ctx.player.currentState === "waiting-click");
    expect(ctx.stage.restores).toBe(1);
    expect(ctx.ui.statuses.at(-1)?.canRollback).toBe(false);
    // Le runtime reprend juste après le premier point de clic.
    ctx.player.advance();
    await until(() => ctx.stage.indicators.filter((i) => i === "page").length === 2);
  });

  it("mode skip : instant, pas d'attente sur les clics, retour titre à la fin", async () => {
    const ctx = setup();
    current = ctx.player;
    await ctx.player.ready;
    ctx.player.startScript("t.ks");
    await until(() => ctx.player.currentState === "waiting-click");
    ctx.player.advance();
    await until(() => ctx.player.currentState === "waiting-click");
    ctx.player.advance();
    await until(() => ctx.player.currentState === "title");

    // Deuxième lecture : tout est déjà lu, le skip enchaîne seul.
    ctx.stage.applyCalls = [];
    ctx.player.startScript("t.ks");
    await until(() => ctx.player.currentState === "waiting-click");
    ctx.player.setMode("skip");
    await until(() => ctx.player.currentState === "title");
    expect(ctx.stage.applyCalls.slice(1).every((c) => c.opts.instant)).toBe(true);
  });

  it("skip s'arrête sur le texte non lu quand skipUnread est false", async () => {
    const ctx = setup();
    await start(ctx);
    ctx.player.setMode("skip");
    await until(() => ctx.player.currentMode === "normal");
    expect(ctx.ui.toasts.some((t) => t.message.includes("non lu"))).toBe(true);
    expect(ctx.player.currentState).toBe("waiting-click");
  });

  describe("voix", () => {
    const at = (page: number) => ({ scriptName: "t.ks", page, instruction: 0 });
    const voice = (storage: string): RenderEvent => ({
      kind: "audio",
      event: { kind: "play", channel: "voice", storage, loop: false, volume: 1 },
    });
    const line = (page: number, events: RenderEvent[], style: "line" | "page" = "page"): Step => ({
      position: at(page),
      events,
      stop: { kind: "click", style },
    });
    const clear: RenderEvent = { kind: "clearText" };
    const text = (value: string): RenderEvent => ({ kind: "text", segments: [{ text: value }] }) as unknown as RenderEvent;
    const plays = (ctx: ReturnType<typeof setup>) =>
      ctx.audio.events.flatMap((e) => (e.kind === "play" && e.channel === "voice" ? [e.storage] : []));
    const cuts = (ctx: ReturnType<typeof setup>) => ctx.audio.events.filter((e) => e.kind === "stop" && e.channel === "voice").length;

    it("un clic dans la page laisse la voix finir ; le changement de page la coupe", async () => {
      const ctx = setup([line(0, [clear, voice("v1"), text("a")], "line"), line(0, [text("b")]), line(1, [clear, text("c")])]);
      await start(ctx);
      ctx.player.advance();
      await until(() => ctx.stage.indicators.includes("page"), "fin de page");
      expect(cuts(ctx)).toBe(0);
      ctx.player.advance();
      await until(() => cuts(ctx) === 1, "voix coupée");
      expect(plays(ctx)).toEqual(["v1"]);
    });

    it("mode auto : attend la fin de la voix avant d'avancer", async () => {
      const ctx = setup([line(0, [clear, voice("v1"), text("a")]), line(1, [clear, voice("v2"), text("b")])]);
      let end!: () => void;
      const waits: string[] = [];
      ctx.audio.waitFor = (channel) => {
        waits.push(channel);
        return new Promise((resolve) => (end = resolve));
      };
      await start(ctx);
      ctx.player.updateSettings({ display: display({ autoPageDelay: 5, autoLineDelay: 5 }) });
      ctx.player.setMode("auto");
      await until(() => waits.length === 1, "attente de la voix");
      await wait(40);
      expect(plays(ctx)).toEqual(["v1"]);
      end();
      await until(() => plays(ctx).length === 2, "voix suivante");
    });

    it("passer en avance rapide coupe la voix", async () => {
      const ctx = setup([line(0, [clear, voice("v1"), text("a")])]);
      await start(ctx);
      ctx.player.setMode("skip");
      expect(cuts(ctx)).toBe(1);
    });

    it("retour arrière et chargement rejouent la voix de la page retrouvée", async () => {
      const ctx = setup([line(0, [clear, voice("v1"), text("a")]), line(1, [clear, voice("v2"), text("b")])]);
      await start(ctx);
      await ctx.player.save(1);
      expect(ctx.saveStore.records.get("1")?.voices).toEqual(["v1"]);
      ctx.player.advance();
      await until(() => plays(ctx).length === 2, "deuxième page");
      await until(() => ctx.player.currentState === "waiting-click", "attente");
      await ctx.player.rollback();
      // La restauration repart d'un journal audio vide (FakeAudioPlayer.restore).
      expect(plays(ctx)).toEqual(["v1"]);
      await ctx.player.load(1);
      expect(plays(ctx)).toEqual(["v1"]);
    });

    it("l'historique propose les voix de chaque page et les relit à la suite", async () => {
      const ctx = setup([line(0, [clear, voice("v1"), text("a")], "line"), line(0, [voice("v2"), text("b")]), line(1, [clear, text("c")])]);
      await start(ctx);
      ctx.player.advance();
      await until(() => ctx.stage.indicators.includes("page"), "fin de page");
      ctx.player.openScreen("backlog");
      await until(() => ctx.ui.views.at(-1)?.screen === "backlog", "historique");
      const view = ctx.ui.views.at(-1) as Extract<UIView, { screen: "backlog" }>;
      expect(view.entries.map((e) => e.voices)).toEqual([["v1", "v2"]]);
      await ctx.player.replayVoices(["v1", "v2"]);
      expect(plays(ctx)).toEqual(["v1", "v2", "v1", "v2"]);
    });
  });

  it("mode auto : avance après autoDelay", async () => {
    const ctx = setup();
    await start(ctx);
    ctx.player.updateSettings({ display: display({ textSpeedUnread: 30, textSpeedRead: 30, autoPageDelay: 15, autoLineDelay: 15, fontScale: 1, textboxOpacity: 1 }) });
    ctx.player.setMode("auto");
    await until(() => ctx.player.currentState === "title", "auto fin");
  });

  it("choose saute au label choisi", async () => {
    const choice: Step = {
      position: { scriptName: "t.ks", page: 0, instruction: 0 },
      events: [],
      stop: { kind: "choice", options: [{ label: "A", target: "*a" }, { label: "B", target: "*b" }] },
    };
    const ctx = setup([choice]);
    current = ctx.player;
    await ctx.player.ready;
    ctx.player.startScript("t.ks");
    await until(() => ctx.player.currentState === "waiting-choice");
    expect(ctx.ui.choices.at(-1)).toEqual(["A", "B"]);
    ctx.player.choose(1);
    await until(() => ctx.runtimes[0].jumps.length === 1);
    expect(ctx.runtimes[0].jumps).toEqual(["*b"]);
    expect(ctx.ui.choices.at(-1)).toEqual([]);
  });

  it("wait skippable : un clic interrompt l'attente", async () => {
    const wait1: Step = {
      position: { scriptName: "t.ks", page: 0, instruction: 0 },
      events: [],
      stop: { kind: "wait", time: 60_000, skippable: true },
    };
    const ctx = setup([wait1]);
    current = ctx.player;
    await ctx.player.ready;
    ctx.player.startScript("t.ks");
    await until(() => ctx.player.currentState === "waiting-wait");
    ctx.player.advance();
    await until(() => ctx.player.currentState === "title");
  });

  describe("historique (HUD-12, #201)", () => {
    const silent = (n: number): Step[] =>
      Array.from({ length: n }, (_v, i) => ({
        position: { scriptName: "t.ks", page: i, instruction: 0 },
        events: [],
        stop: { kind: "click", style: "line" },
      })) as Step[];

    it("ouvert à vide : aucun écran, un toast, le jeu continue", async () => {
      const ctx = setup(silent(2));
      await start(ctx);
      const views = ctx.ui.views.length;
      ctx.player.openScreen("backlog");
      expect(ctx.ui.toasts.at(-1)?.message).toBe(translate("fr", "toast.historyEmpty"));
      expect(ctx.ui.views.length).toBe(views);
      expect(ctx.player.currentState).toBe("waiting-click");
      // Aucun écran empilé : closeScreen n'a rien à fermer.
      ctx.player.closeScreen();
      expect(ctx.ui.views.length).toBe(views);
    });

    it("le toast suit la langue de l'interface", async () => {
      const ctx = setup(silent(1));
      await start(ctx);
      setUiLanguage("en");
      ctx.player.openScreen("backlog");
      expect(ctx.ui.toasts.at(-1)?.message).toBe("The history does not exist yet.");
    });

    it("avec du texte lu : l'écran s'ouvre avec les pages, sans toast", async () => {
      const ctx = setup();
      await start(ctx);
      ctx.player.openScreen("backlog");
      await until(() => ctx.ui.views.at(-1)?.screen === "backlog", "vue historique");
      const view = ctx.ui.views.at(-1) as unknown as { entries: { text: string }[] };
      expect(view.entries.length).toBeGreaterThan(0);
      expect(view.entries.every((e) => e.text.length > 0)).toBe(true);
      expect(ctx.ui.toasts).toHaveLength(0);
      ctx.player.closeScreen();
      expect(ctx.player.currentState).toBe("waiting-click");
    });

    it("la pause retrouve la dernière page lisible après une page vide", async () => {
      const step = (page: number, value: string): Step => ({
        position: { scriptName: "t.ks", page, instruction: 0 },
        events: [{ kind: "clearText" }, { kind: "text", segments: [{ text: value }] }],
        stop: { kind: "click", style: "page" },
      });
      const ctx = setup([step(0, "  Nuit  "), step(1, "  ")]);
      await start(ctx);
      ctx.player.advance();
      await until(() => ctx.stage.applyCalls.length >= 2 && ctx.player.currentState === "waiting-click");
      ctx.player.openScreen("pause");
      await until(() => ctx.ui.views.at(-1)?.screen === "pause");
      expect(ctx.ui.views.at(-1)).toMatchObject({ info: { quote: "Nuit" } });
    });

    it("une entrée par page, alinéas et retours à la ligne conservés", async () => {
      const step = (events: Step["events"]): Step => ({
        position: { scriptName: "t.ks", page: 0, instruction: 0 },
        events,
        stop: { kind: "click", style: "line" },
      });
      const text = (value: string): Step["events"][number] => ({ kind: "text", segments: [{ text: value }] });
      const ctx = setup([
        step([text("\u3000Un vent")]),
        step([text(" tiède."), { kind: "lineBreak" }]),
        step([{ kind: "clearText" }, text("\u3000La nuit.")]),
      ]);
      await start(ctx);
      for (const expected of [2, 3]) {
        ctx.player.advance();
        await until(() => ctx.stage.applyCalls.length >= expected && ctx.player.currentState === "waiting-click");
      }
      ctx.player.openScreen("backlog");
      await until(() => ctx.ui.views.at(-1)?.screen === "backlog", "vue historique");
      const view = ctx.ui.views.at(-1) as unknown as { entries: { text: string }[] };
      expect(view.entries).toEqual([{ text: "\u3000Un vent tiède." }, { text: "\u3000La nuit." }]);
    });

    it("rouvrir l'historique déjà ouvert (raccourci) n'empile rien : une seule fermeture suffit", async () => {
      const ctx = setup();
      await start(ctx);
      ctx.player.openScreen("backlog");
      await until(() => ctx.ui.views.at(-1)?.screen === "backlog", "vue historique");
      ctx.player.openScreen("backlog");
      ctx.player.closeScreen();
      expect(ctx.ui.views.at(-1)).toMatchObject({ screen: "game" });
    });

    it("depuis le menu système, l'historique vide laisse le menu ouvert", async () => {
      const ctx = setup(silent(1));
      await start(ctx);
      ctx.player.openScreen("pause");
      ctx.player.openScreen("backlog");
      expect(ctx.ui.toasts.at(-1)?.message).toBe(translate("fr", "toast.historyEmpty"));
      ctx.player.closeScreen();
      expect(ctx.player.currentState).toBe("waiting-click");
    });

    it("le retour arrière garde sa sémantique : un point en arrière, le texte annulé quitte l'historique", async () => {
      const ctx = setup();
      await start(ctx);
      ctx.player.advance();
      await until(() => ctx.ui.statuses.at(-1)?.canRollback === true, "canRollback");
      ctx.player.openScreen("backlog");
      await until(() => ctx.ui.views.at(-1)?.screen === "backlog", "vue historique");
      const read = () => (ctx.ui.views.at(-1) as unknown as { entries: { text: string }[] }).entries.map((e) => e.text).join("");
      const before = read();
      ctx.player.closeScreen();
      await ctx.player.rollback();
      await until(() => ctx.player.currentState === "waiting-click");
      ctx.player.openScreen("backlog");
      await until(() => ctx.ui.views.at(-1)?.screen === "backlog", "vue historique");
      expect(read().length).toBeLessThan(before.length);
      expect(before.startsWith(read())).toBe(true);
    });
  });

  it("pause : openScreen suspend l'avancement, closeScreen reprend", async () => {
    const ctx = setup();
    await start(ctx);
    ctx.player.openScreen("pause");
    expect(ctx.player.currentState).toBe("paused");
    ctx.player.advance();
    expect(ctx.player.currentState).toBe("paused");
    ctx.player.openScreen("settings");
    expect(ctx.ui.views.at(-1)).toMatchObject({ screen: "settings" });
    ctx.player.closeScreen();
    expect(ctx.ui.views.at(-1)).toMatchObject({ screen: "pause" });
    ctx.player.closeScreen();
    expect(ctx.player.currentState).toBe("waiting-click");
    expect(ctx.ui.views.at(-1)).toMatchObject({ screen: "game" });
  });

  it("toggleUserHide masque, et le clic suivant réaffiche sans avancer", async () => {
    const ctx = setup();
    await start(ctx);
    ctx.player.toggleUserHide();
    expect(ctx.ui.statuses.at(-1)?.userHidden).toBe(true);
    ctx.player.advance();
    expect(ctx.ui.statuses.at(-1)?.userHidden).toBe(false);
    expect(ctx.player.currentState).toBe("waiting-click");
  });

  it("updateSettings fusionne, persiste et propage aux renderers", async () => {
    const ctx = setup();
    current = ctx.player;
    await ctx.player.ready;
    ctx.player.updateSettings({ audio: audio({ master: 0.5, bgm: 1, se: 1, voice: 1, muted: true }) });
    expect(ctx.audio.settings?.muted).toBe(true);
  });

  it("visibilitychange suspend puis reprend l'audio", async () => {
    const ctx = setup();
    current = ctx.player;
    await ctx.player.ready;
    const set = (v: DocumentVisibilityState) => {
      Object.defineProperty(document, "visibilityState", { value: v, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    };
    set("hidden");
    expect(ctx.audio.suspended).toBe(true);
    set("visible");
    expect(ctx.audio.suspended).toBe(false);
  });

  it("load annule la lecture en cours sans appels concurrents à apply()", async () => {
    const ctx = setup();
    await start(ctx);
    await ctx.player.save(3);
    ctx.player.advance();
    await ctx.player.load(3);
    await until(() => ctx.player.currentState === "waiting-click");
    expect(ctx.stage.maxActive).toBe(1);
  });
});

describe("Player — attente non interruptible (@wait canskip=0)", () => {
  const at = (page: number) => ({ scriptName: "t.ks", page, instruction: 0 });
  const lockedWait = (ms: number): Step => ({ position: at(0), events: [], stop: { kind: "wait", time: ms, skippable: false } });
  const click = (): Step => ({
    position: at(1),
    events: [{ kind: "text", segments: [{ text: "page suivante" }] }],
    stop: { kind: "click", style: "page" },
  });

  it("des clics répétés ne relancent pas le minuteur de l'attente", async () => {
    const ctx = setup([lockedWait(80), click()]);
    current = ctx.player;
    await ctx.player.ready;
    ctx.player.startScript("t.ks");
    await until(() => ctx.player.currentState === "waiting-wait", "attente");

    // Un joueur impatient clique sans arrêt : l'attente doit quand même se terminer
    // à son échéance, puis la page suivante est atteinte.
    const spam = setInterval(() => ctx.player.advance(), 10);
    try {
      await until(() => ctx.player.currentState === "waiting-click" || ctx.player.currentState === "title", "fin de l'attente");
    } finally {
      clearInterval(spam);
    }
    expect(ctx.stage.events.some((e) => e.kind === "text")).toBe(true);
  });

  it("un clic pendant l'attente ne fait pas sauter la page de texte suivante", async () => {
    const ctx = setup([lockedWait(60), click()]);
    current = ctx.player;
    await ctx.player.ready;
    ctx.player.startScript("t.ks");
    await until(() => ctx.player.currentState === "waiting-wait", "attente");

    ctx.player.advance();
    ctx.player.advance();
    await until(() => ctx.player.currentState === "waiting-click", "page suivante");
    // Le clic fait pendant l'attente ne doit pas valoir pour cette page.
    await wait(120);
    expect(ctx.player.currentState).toBe("waiting-click");
  });

  it("un clic pendant une attente d'animation non interruptible ne saute pas la page suivante", async () => {
    // @wact canskip=0 : le player attend la fin des animations. Les clics faits pendant
    // l'attente ne doivent pas être mémorisés pour la page de texte qui suit.
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    class GateStage extends TestStage {
      async waitFor(): Promise<void> {
        await gate;
      }
    }
    const stage = new GateStage();
    const waitAnim: Step = { position: at(0), events: [], stop: { kind: "waitFor", what: "animation", skippable: false } };
    const ctx = setup([waitAnim, click()], { createStageRenderer: () => stage });
    current = ctx.player;
    await ctx.player.ready;
    ctx.player.startScript("t.ks");
    await until(() => ctx.player.currentState === "waiting-wait", "attente d'animation");

    ctx.player.advance();
    ctx.player.advance();
    ctx.player.advance();
    release();
    await until(() => ctx.player.currentState === "waiting-click", "page suivante");
    await wait(120);
    expect(ctx.player.currentState).toBe("waiting-click");
  });

  it("le skip continue après une attente non interruptible au lieu de s'arrêter", async () => {
    const text = (page: number): Step => ({
      position: at(page),
      events: [{ kind: "text", segments: [{ text: `page ${page}` }] }],
      stop: { kind: "click", style: "page" },
    });
    const ctx = setup([text(0), lockedWait(40), text(2), text(3)]);
    current = ctx.player;
    await ctx.player.ready;
    ctx.player.updateSettings({ skipUnread: true });
    ctx.player.startScript("t.ks");
    await until(() => ctx.player.currentState === "waiting-click", "première page");
    ctx.player.advance();
    await until(() => ctx.player.currentState === "waiting-wait", "attente");

    ctx.player.setMode("skip");
    // Si l'attente coupait le skip, la page suivante attendrait un clic au lieu de défiler.
    await until(() => ctx.player.currentState === "title", "fin du script en skip");
    expect(ctx.ui.toasts.some((t) => t.message.includes("skip interrompu"))).toBe(false);
  });

  it("réarmer l'attente (Entrée tapotée, mode) ne relance pas @wait canskip=0 de zéro", async () => {
    const ctx = setup([lockedWait(300), prologue[0] as Step]);
    current = ctx.player;
    await ctx.player.ready;
    ctx.player.startScript("t.ks");
    await until(() => ctx.player.currentState === "waiting-wait");
    // Réarmements plus rapprochés que la durée de l'attente : elle doit quand même aboutir.
    const spam = setInterval(() => ctx.player.setMode("normal"), 50);
    try {
      await until(() => ctx.player.currentState === "waiting-click", "l'attente aboutit malgré les réarmements");
    } finally {
      clearInterval(spam);
    }
  });

  it("en mode skip, @wait canskip=0 et @wt canskip=0 sont passés immédiatement sans attendre 5 s", async () => {
    const longWait: Step = { position: at(0), events: [], stop: { kind: "wait", time: 5000, skippable: false } };
    const lockedTrans: Step = { position: at(1), events: [], stop: { kind: "waitFor", what: "transition", skippable: false } };
    const ctx = setup([longWait, lockedTrans, click()]);
    current = ctx.player;
    await ctx.player.ready;
    ctx.player.updateSettings({ skipUnread: true });
    ctx.player.startScript("t.ks");
    await until(() => ctx.player.currentState === "waiting-wait", "attente 5s");

    const t0 = Date.now();
    ctx.player.setMode("skip");
    await until(() => ctx.player.currentState === "title", "skip traverse sans attendre 5 s");
    expect(Date.now() - t0).toBeLessThan(500);
    expect(ctx.stage.waitIndicator.at(-1)).toBe(false);
  });

  it("affiche un indicateur pendant l'attente et le retire à la fin (#134)", async () => {
    const ctx = setup([lockedWait(50), click()]);
    current = ctx.player;
    await ctx.player.ready;
    ctx.player.startScript("t.ks");
    await until(() => ctx.player.currentState === "waiting-wait", "attente");
    expect(ctx.stage.waitIndicator.at(-1)).toBe(true);

    await until(() => ctx.player.currentState === "waiting-click", "page suivante");
    expect(ctx.stage.waitIndicator.at(-1)).toBe(false);
  });

  it("un clic ignoré par l'attente fait réagir l'indicateur, sans avancer (#134)", async () => {
    const ctx = setup([lockedWait(80), click()]);
    current = ctx.player;
    await ctx.player.ready;
    ctx.player.startScript("t.ks");
    await until(() => ctx.player.currentState === "waiting-wait", "attente");

    ctx.player.advance();
    ctx.player.advance();
    ctx.player.advance();
    expect(ctx.stage.nudges).toBe(3);
    expect(ctx.player.currentState).toBe("waiting-wait");
  });

  it("l'indicateur couvre aussi une attente d'animation non interruptible (#134)", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    class GateStage extends TestStage {
      async waitFor(): Promise<void> {
        await gate;
      }
    }
    const stage = new GateStage();
    const waitAnim: Step = { position: at(0), events: [], stop: { kind: "waitFor", what: "animation", skippable: false } };
    const ctx = setup([waitAnim, click()], { createStageRenderer: () => stage });
    current = ctx.player;
    await ctx.player.ready;
    ctx.player.startScript("t.ks");
    await until(() => ctx.player.currentState === "waiting-wait", "attente d'animation");
    expect(stage.waitIndicator.at(-1)).toBe(true);
    ctx.player.advance();
    expect(stage.nudges).toBe(1);

    release();
    await until(() => ctx.player.currentState === "waiting-click", "page suivante");
    expect(stage.waitIndicator.at(-1)).toBe(false);
  });

  it("une attente interruptible n'affiche pas l'indicateur et un clic la coupe", async () => {
    const ctx = setup([{ position: at(0), events: [], stop: { kind: "wait", time: 5000, skippable: true } }, click()]);
    current = ctx.player;
    await ctx.player.ready;
    ctx.player.startScript("t.ks");
    await until(() => ctx.player.currentState === "waiting-wait", "attente");
    expect(ctx.stage.waitIndicator.includes(true)).toBe(false);
    ctx.player.advance();
    await until(() => ctx.player.currentState === "waiting-click", "page suivante");
    expect(ctx.stage.nudges).toBe(0);
  });

  it("un clic reste pris en compte une fois l'attente terminée", async () => {
    const ctx = setup([lockedWait(40), click()]);
    current = ctx.player;
    await ctx.player.ready;
    ctx.player.startScript("t.ks");
    await until(() => ctx.player.currentState === "waiting-click", "page suivante");
    ctx.player.advance();
    await until(() => ctx.player.currentState === "title", "fin du script");
  });
});


/** Runtime qui joue un petit script par fichier : un clic puis la fin. */
class ChainRuntime implements RuntimeLike {
  scriptLoader: RuntimeLike["scriptLoader"] = null;
  loaded: string[] = [];
  conditions: string[] = [];
  private queue: Step[];
  /** Script courant et nombre de pas déjà consommés (pour la sauvegarde et le rollback). */
  private current: string;
  private taken = 0;
  constructor(first: string, private readonly failOn: string | null = null, private readonly condResult = false) {
    this.current = first;
    this.queue = ChainRuntime.script(first);
  }
  static script(name: string): Step[] {
    return [
      { position: { scriptName: name, page: 0, instruction: 0 }, events: [{ kind: "text", segments: [{ text: name }] }], stop: { kind: "click", style: "page" } },
      { position: { scriptName: name, page: 1, instruction: 0 }, events: [], stop: { kind: "end" } },
    ];
  }
  step(): Step {
    this.taken++;
    return this.queue.shift() ?? { position: { scriptName: "x.ks", page: 9, instruction: 0 }, events: [], stop: { kind: "end" } };
  }
  async loadScript(storage: string): Promise<boolean> {
    if (storage === this.failOn) return false;
    this.loaded.push(storage);
    this.current = storage;
    this.taken = 0;
    this.queue = ChainRuntime.script(storage);
    return true;
  }
  evaluateCondition(expression: string): boolean {
    this.conditions.push(expression);
    return this.condResult;
  }
  jump(): boolean {
    return true;
  }
  getSaveData(): RuntimeSaveData {
    return { ...new ScriptedRuntime([]).getSaveData(), scriptName: this.current, pc: this.taken };
  }
  async loadSaveData(data: RuntimeSaveData): Promise<boolean> {
    this.current = data.scriptName;
    this.taken = data.pc;
    this.queue = ChainRuntime.script(data.scriptName).slice(data.pc);
    return true;
  }
}

function chainSetup(chain: StoryChain | null, makeRuntime: () => ChainRuntime, extra: Partial<PlayerDeps> = {}) {
  const runtimes: ChainRuntime[] = [];
  const ctx = setup([], {
    ...extra,
    loadChain: async () => chain,
    createRuntime: () => {
      const rt = makeRuntime();
      runtimes.push(rt);
      return rt;
    },
  });
  return { ...ctx, chainRuntimes: runtimes };
}

async function startChain(ctx: ReturnType<typeof chainSetup>, file = "a.ks") {
  current = ctx.player;
  await ctx.player.ready;
  ctx.player.startScript(file);
  await until(() => ctx.player.currentState === "waiting-click", "premier clic");
}

describe("Player — enchaînement des scripts", () => {
  it("charge le script suivant à la fin du courant, sur deux chapitres consécutifs", async () => {
    const chain: StoryChain = { version: 1, first: "a.ks", next: { "a.ks": [{ to: "b.ks" }], "b.ks": [] } };
    const ctx = chainSetup(chain, () => new ChainRuntime("a.ks"));
    await startChain(ctx);

    ctx.player.advance();
    await until(() => ctx.chainRuntimes[0]!.loaded.length === 1 && ctx.player.currentState === "waiting-click", "b.ks");
    expect(ctx.chainRuntimes[0]!.loaded).toEqual(["b.ks"]);
    expect(ctx.stage.events.filter((e) => e.kind === "text")).toHaveLength(2);

    // Fin de b.ks : plus de suite, retour au titre.
    ctx.player.advance();
    await until(() => ctx.player.currentState === "title", "titre");
  });

  it("joue l'interlude puis le chapitre suivant (then)", async () => {
    const chain: StoryChain = { version: 1, first: "a.ks", next: { "a.ks": [{ to: "tea.ks", then: ["b.ks"] }] } };
    const ctx = chainSetup(chain, () => new ChainRuntime("a.ks"));
    await startChain(ctx);

    ctx.player.advance(); // fin de a.ks → tea.ks
    await until(() => ctx.chainRuntimes[0]!.loaded.length === 1 && ctx.player.currentState === "waiting-click");
    ctx.player.advance(); // fin de tea.ks → b.ks (file d'interlude, pas la table)
    await until(() => ctx.chainRuntimes[0]!.loaded.length === 2 && ctx.player.currentState === "waiting-click");
    expect(ctx.chainRuntimes[0]!.loaded).toEqual(["tea.ks", "b.ks"]);
  });

  it("propose un menu quand la suite est un choix, puis charge l'option retenue", async () => {
    const chain: StoryChain = {
      version: 1,
      first: "a.ks",
      next: { "a.ks": [{ to: "b.ks", choice: "Option B" }, { to: "c.ks", choice: "Option C" }] },
    };
    const ctx = chainSetup(chain, () => new ChainRuntime("a.ks"));
    await startChain(ctx);

    ctx.player.advance();
    await until(() => ctx.player.currentState === "waiting-choice", "menu");
    expect(ctx.ui.choices.at(-1)).toEqual(["Option B", "Option C"]);

    ctx.player.choose(1);
    await until(() => ctx.chainRuntimes[0]!.loaded.length === 1 && ctx.player.currentState === "waiting-click");
    expect(ctx.chainRuntimes[0]!.loaded).toEqual(["c.ks"]);
  });

  it("évalue la condition d'une route avec le runtime", async () => {
    const chain: StoryChain = {
      version: 1,
      first: "a.ks",
      next: { "a.ks": [{ to: "x.ks", condition: "room>0" }, { to: "y.ks" }] },
    };
    const ctx = chainSetup(chain, () => new ChainRuntime("a.ks", null, true));
    await startChain(ctx);
    ctx.player.advance();
    await until(() => ctx.chainRuntimes[0]!.loaded.length === 1 && ctx.player.currentState === "waiting-click");
    expect(ctx.chainRuntimes[0]!.conditions).toEqual(["room>0"]);
    expect(ctx.chainRuntimes[0]!.loaded).toEqual(["x.ks"]);
  });

  it("sans table d'enchaînement, revient au titre comme avant", async () => {
    const ctx = chainSetup(null, () => new ChainRuntime("a.ks"));
    await startChain(ctx);
    ctx.player.advance();
    await until(() => ctx.player.currentState === "title", "titre");
    expect(ctx.chainRuntimes[0]!.loaded).toEqual([]);
  });

  it("signale un script suivant introuvable et revient au titre", async () => {
    const chain: StoryChain = { version: 1, first: "a.ks", next: { "a.ks": [{ to: "absent.ks" }] } };
    const ctx = chainSetup(chain, () => new ChainRuntime("a.ks", "absent.ks"));
    await startChain(ctx);
    ctx.player.advance();
    await until(() => ctx.player.currentState === "title", "titre");
    expect(ctx.ui.toasts.some((t) => t.message.includes("absent.ks"))).toBe(true);
  });

  describe("file d'interlude (then) : retour arrière et sauvegarde", () => {
    const teaChain: StoryChain = { version: 1, first: "a.ks", next: { "a.ks": [{ to: "tea.ks", then: ["b.ks"] }] } };
    const allLoaded = (ctx: ReturnType<typeof chainSetup>) => ctx.chainRuntimes.flatMap((r) => r.loaded);

    it("un retour arrière avant l'interlude le rejoue au lieu de sauter au chapitre suivant", async () => {
      const ctx = chainSetup(teaChain, () => new ChainRuntime("a.ks"));
      await startChain(ctx);
      ctx.player.advance(); // a.ks terminé → tea.ks (file : b.ks)
      await until(() => allLoaded(ctx).length === 1 && ctx.player.currentState === "waiting-click", "tea.ks");

      await ctx.player.rollback(); // retour au dernier clic de a.ks
      await until(() => ctx.player.currentState === "waiting-click", "retour sur a.ks");
      ctx.player.advance();
      await until(() => allLoaded(ctx).length === 2 && ctx.player.currentState === "waiting-click", "tea.ks rejoué");

      expect(allLoaded(ctx)).toEqual(["tea.ks", "tea.ks"]);
    });

    it("un retour arrière depuis le chapitre suivant retrouve l'interlude puis le chapitre", async () => {
      const ctx = chainSetup(teaChain, () => new ChainRuntime("a.ks"));
      await startChain(ctx);
      ctx.player.advance(); // → tea.ks
      await until(() => allLoaded(ctx).length === 1 && ctx.player.currentState === "waiting-click");
      ctx.player.advance(); // tea.ks terminé → b.ks (file vidée)
      await until(() => allLoaded(ctx).length === 2 && ctx.player.currentState === "waiting-click", "b.ks");

      await ctx.player.rollback(); // retour au clic de tea.ks : la file doit contenir b.ks
      await until(() => ctx.player.currentState === "waiting-click", "retour sur tea.ks");
      ctx.player.advance();
      await until(() => allLoaded(ctx).includes("b.ks") && allLoaded(ctx).length === 3 && ctx.player.currentState === "waiting-click", "b.ks rejoué");

      expect(ctx.player.currentState).not.toBe("title");
      expect(allLoaded(ctx)).toEqual(["tea.ks", "b.ks", "b.ks"]);
    });

    it("une sauvegarde faite pendant l'interlude garde la suite prévue", async () => {
      const ctx = chainSetup(teaChain, () => new ChainRuntime("a.ks"));
      await startChain(ctx);
      ctx.player.advance();
      await until(() => allLoaded(ctx).length === 1 && ctx.player.currentState === "waiting-click", "tea.ks");
      await ctx.player.save(1);
      expect((await ctx.saveStore.get(1))?.chainQueue).toEqual(["b.ks"]);

      await ctx.player.load(1);
      await until(() => ctx.player.currentState === "waiting-click", "chargement");
      ctx.player.advance(); // tea.ks terminé → doit enchaîner b.ks, pas revenir au titre
      await until(() => allLoaded(ctx).includes("b.ks") && ctx.player.currentState === "waiting-click", "b.ks après chargement");
      expect(allLoaded(ctx)).toEqual(["tea.ks", "b.ks"]);
    });

    it("une sauvegarde antérieure sans file se charge sans erreur", async () => {
      const ctx = chainSetup(teaChain, () => new ChainRuntime("a.ks"));
      await startChain(ctx);
      await ctx.player.save(2);
      const rec = await ctx.saveStore.get(2);
      delete (rec as { chainQueue?: string[] }).chainQueue;
      await ctx.saveStore.put(2, rec!);
      await ctx.player.load(2);
      await until(() => ctx.player.currentState === "waiting-click", "chargement");
    });
  });
});

describe("Player — séquence minutée (@playtimeline)", () => {
  const pos = (page: number) => ({ scriptName: "t.ks", page, instruction: 0 });
  const scene = (bg: string): RenderEvent => ({
    kind: "scene",
    scene: { bg, sprites: [], effect: null },
    transition: { method: "none" },
  });
  const audio = (storage: string): RenderEvent => ({
    kind: "audio",
    event: { kind: "play", channel: "bgm", storage, loop: false, volume: 1 },
  });
  const timeline = (schedule: { at: number; events: RenderEvent[] }[], duration: number): Step => ({
    position: pos(0),
    events: [],
    stop: { kind: "timeline", schedule, duration },
  });
  const after = (): Step => ({
    position: pos(1),
    events: [{ kind: "text", segments: [{ text: "après" }] }],
    stop: { kind: "click", style: "page" },
  });
  // La musique de l'écran titre (`m35`) ne fait pas partie de la séquence.
  const plays = (ctx: ReturnType<typeof setup>) => ctx.audio.events.filter((e) => e.kind === "play" && e.storage !== "m35");
  const bgs = (ctx: ReturnType<typeof setup>) =>
    ctx.stage.applyCalls.flatMap((c) => c.events).filter((e) => e.kind === "scene").map((e) => (e as Extract<RenderEvent, { kind: "scene" }>).scene.bg);

  it("applique chaque entrée à son instant puis rend la main à la fin", async () => {
    const ctx = setup([timeline([{ at: 20, events: [scene("a")] }, { at: 90, events: [audio("m01"), scene("b")] }], 160), after()]);
    current = ctx.player;
    await ctx.player.ready;
    ctx.player.startScript("t.ks");
    await until(() => ctx.player.currentState === "waiting-wait", "séquence");

    await until(() => bgs(ctx).includes("a"), "première entrée");
    expect(bgs(ctx)).not.toContain("b");
    expect(plays(ctx)).toHaveLength(0);

    await until(() => bgs(ctx).includes("b"), "seconde entrée");
    expect(plays(ctx)).toHaveLength(1);
    expect(ctx.player.currentState).toBe("waiting-wait");

    await until(() => ctx.player.currentState === "waiting-click", "fin de la séquence");
    expect(ctx.stage.applyCalls.every((c) => c.opts.instant === false || c.events.some((e) => e.kind === "text"))).toBe(true);
  });

  it("un clic saute la séquence et applique d'un coup les entrées restantes", async () => {
    const ctx = setup([
      timeline([{ at: 10, events: [scene("a")] }, { at: 5000, events: [audio("m01")] }, { at: 6000, events: [scene("z")] }], 8000),
      after(),
    ]);
    current = ctx.player;
    await ctx.player.ready;
    ctx.player.startScript("t.ks");
    await until(() => bgs(ctx).includes("a"), "première entrée");
    // #317 : stopAnimations=false par défaut ; ce test vérifie le clic-qui-saute quand activé.
    ctx.player.updateSettings({ display: display({ stopAnimations: true }) });

    ctx.player.advance();
    await until(() => ctx.player.currentState === "waiting-click", "séquence sautée");
    expect(bgs(ctx)).toContain("z");
    expect(plays(ctx)).toHaveLength(1);
    // Les entrées sautées sont appliquées sans transition.
    const skipped = ctx.stage.applyCalls.filter((c) => c.events.some((e) => e.kind === "scene" && e.scene.bg === "z"));
    expect(skipped.every((c) => c.opts.instant)).toBe(true);
  });

  it("n'applique jamais deux fois la même entrée, même avec des clics répétés", async () => {
    const ctx = setup([timeline([{ at: 10, events: [scene("a")] }, { at: 3000, events: [scene("b")] }], 5000), after()]);
    current = ctx.player;
    await ctx.player.ready;
    ctx.player.startScript("t.ks");
    await until(() => bgs(ctx).includes("a"), "première entrée");
    ctx.player.updateSettings({ display: display({ stopAnimations: true }) });
    ctx.player.advance();
    ctx.player.advance();
    ctx.player.advance();
    await until(() => ctx.player.currentState === "waiting-click", "séquence sautée");
    await wait(60);
    expect(bgs(ctx).filter((b) => b === "a")).toHaveLength(1);
    expect(bgs(ctx).filter((b) => b === "b")).toHaveLength(1);
  });

  it("passer en mode skip pendant la séquence la saute", async () => {
    const ctx = setup([timeline([{ at: 4000, events: [scene("fin")] }], 6000), after()]);
    current = ctx.player;
    await ctx.player.ready;
    ctx.player.startScript("t.ks");
    await until(() => ctx.player.currentState === "waiting-wait", "séquence");
    ctx.player.setMode("skip");
    await until(() => bgs(ctx).includes("fin"), "entrée appliquée par le skip");
    await until(() => ctx.player.currentState === "waiting-click" || ctx.player.currentState === "title", "suite");
  });

  it("une séquence vide dure sa durée puis rend la main", async () => {
    const ctx = setup([timeline([], 60), after()]);
    current = ctx.player;
    await ctx.player.ready;
    ctx.player.startScript("t.ks");
    await until(() => ctx.player.currentState === "waiting-wait", "séquence");
    await until(() => ctx.player.currentState === "waiting-click", "fin");
  });

  it("fermer le player pendant la séquence n'applique plus rien", async () => {
    const ctx = setup([timeline([{ at: 80, events: [scene("tard")] }], 200), after()]);
    current = ctx.player;
    await ctx.player.ready;
    ctx.player.startScript("t.ks");
    await until(() => ctx.player.currentState === "waiting-wait", "séquence");
    await ctx.player.dispose();
    current = null;
    await wait(150);
    expect(bgs(ctx)).not.toContain("tard");
  });
});

function makeIndex(language: string, scripts: string[]): LanguageIndex {
  return {
    version: 1,
    language,
    label: language,
    credits: "",
    scripts,
    strict: scripts,
    skipped: [],
    extraAssets: {},
  };
}

describe("Player — langues", () => {
  it("charge le script traduit quand la langue fr est disponible", async () => {
    const calls: { file: string; language?: string }[] = [];
    const index = makeIndex("fr", ["t.ks"]);
    const ctx = setup([], {
      loadLanguages: async () => new Map([["fr", index]]),
      loadScript: async (file, language) => {
        calls.push({ file, language });
        return { pages: [], labels: {} } as unknown as ParsedScript;
      },
    });
    current = ctx.player;
    await ctx.player.ready;
    ctx.player.updateSettings({ language: "fr" });
    ctx.player.startScript("t.ks");
    await until(() => calls.some((c) => c.file === "t.ks" && c.language === "fr"), "load fr");
    expect(calls.some((c) => c.file === "t.ks" && c.language === "fr")).toBe(true);
  });

  it("retombe sur le script japonais si le fichier n'est pas dans l'index fr", async () => {
    const calls: { file: string; language?: string }[] = [];
    const index = makeIndex("fr", ["other.ks"]);
    const ctx = setup([], {
      loadLanguages: async () => new Map([["fr", index]]),
      loadScript: async (file, language) => {
        calls.push({ file, language });
        return { pages: [], labels: {} } as unknown as ParsedScript;
      },
    });
    current = ctx.player;
    await ctx.player.ready;
    ctx.player.updateSettings({ language: "fr" });
    ctx.player.startScript("t.ks");
    await until(() => calls.some((c) => c.file === "t.ks" && c.language === undefined), "load ja");
    expect(calls.some((c) => c.file === "t.ks" && c.language === undefined)).toBe(true);
    expect(calls.some((c) => c.file === "t.ks" && c.language === "fr")).toBe(false);
  });

  it("retombe sur ja si la langue sauvegardée n'est pas disponible", async () => {
    const calls: { file: string; language?: string }[] = [];
    const store = createMemorySettingsStore();
    await store.saveSettings({
      display: display({ textSpeedUnread: 30, autoPageDelay: 1500 }),
      audio: audio({ bgm: 0.8, se: 0.8 }),
      skipUnread: false,
      language: "fr",
      shortcuts: defaultShortcuts(),
      flowchartRevealAll: false,
    });
    const ctx = setup([], {
      settingsStore: store,
      loadLanguages: async () => new Map(),
      loadScript: async (file, language) => {
        calls.push({ file, language });
        return { pages: [], labels: {} } as unknown as ParsedScript;
      },
    });
    current = ctx.player;
    await ctx.player.ready;
    ctx.player.startScript("t.ks");
    await until(() => calls.some((c) => c.file === "t.ks" && c.language === undefined), "load ja");
    expect(calls.some((c) => c.file === "t.ks" && c.language === undefined)).toBe(true);
    expect(calls.some((c) => c.file === "t.ks" && c.language === "fr")).toBe(false);
  });

  it("affiche un toast au changement de langue en pleine partie", async () => {
    const ctx = setup(prologue as Step[], {
      loadLanguages: async () => new Map([["fr", makeIndex("fr", ["t.ks"])]]),
    });
    current = ctx.player;
    await ctx.player.ready;
    ctx.player.startScript("t.ks");
    await until(() => ctx.player.currentState === "waiting-click", "waiting-click");
    ctx.player.updateSettings({ language: "ja" });
    // Le toast est déjà dans la nouvelle langue de l'interface (#184).
    expect(ctx.ui.toasts.some((t) => t.message === translate("ja", "toast.languageNextChapter"))).toBe(true);
    expect(getUiLanguage()).toBe("ja");
  });

  it("la langue de l'interface suit le réglage chargé, même sans traduction installée", async () => {
    const store = createMemorySettingsStore();
    await store.saveSettings({ ...(await store.loadSettings()), language: "en" });
    const ctx = setup([], { settingsStore: store });
    current = ctx.player;
    await ctx.player.ready;
    expect(getUiLanguage()).toBe("en");
    // Un réglage sans langue ne ramène pas l'interface au japonais de repli du texte.
    ctx.player.updateSettings({ skipUnread: true });
    expect(getUiLanguage()).toBe("en");
  });

  it("casse les scripts par langue", async () => {
    const calls: { file: string; language?: string }[] = [];
    const ctx = setup([], {
      loadLanguages: async () => new Map([["fr", makeIndex("fr", ["t.ks"])]]),
      loadScript: async (file, language) => {
        calls.push({ file, language });
        return { pages: [], labels: {} } as unknown as ParsedScript;
      },
    });
    current = ctx.player;
    await ctx.player.ready;
    ctx.player.updateSettings({ language: "fr" });
    ctx.player.startScript("t.ks");
    await until(() => calls.some((c) => c.file === "t.ks" && c.language === "fr"), "load fr");
    ctx.player.startScript("t.ks");
    await until(() => ctx.player.currentState === "title", "titre");
    expect(calls.filter((c) => c.file === "t.ks" && c.language === "fr")).toHaveLength(1);
  });
});

describe("Player — menu rapide verrouillé et auto suspendu", () => {
  const pos = (n: number) => ({ scriptName: "t.ks", page: 0, instruction: n });
  const click = (n: number, events: RenderEvent[] = []): Step => ({
    position: pos(n),
    events,
    stop: { kind: "click", style: "page" },
  });

  it("verrouille sauvegarde et chargement tant que le script ne déverrouille pas", async () => {
    const ctx = setup([
      click(0, [{ kind: "quickMenu", locked: true }]),
      click(1, [{ kind: "quickMenu", locked: false }]),
    ]);
    await start(ctx);
    expect(ctx.ui.statuses.at(-1)?.quickMenuLocked).toBe(true);

    await ctx.player.save(1);
    expect(ctx.saveStore.records.has("1")).toBe(false);
    expect(ctx.ui.toasts.at(-1)?.message).toContain("indisponibles");

    const viewsBefore = ctx.ui.views.length;
    ctx.player.openScreen("save");
    ctx.player.openScreen("load");
    expect(ctx.ui.views.length).toBe(viewsBefore);

    // La pause (réglages, retour au titre) reste accessible.
    ctx.player.openScreen("pause");
    await until(() => ctx.ui.views.at(-1)?.screen === "pause", "pause");
    ctx.player.closeScreen();
    await until(() => ctx.player.currentState === "waiting-click", "reprise");

    ctx.player.advance();
    await until(() => ctx.ui.statuses.at(-1)?.quickMenuLocked === false, "déverrouillé");
    await ctx.player.save(1);
    expect(ctx.saveStore.records.has("1")).toBe(true);
  });

  it("refuse aussi le chargement d'une sauvegarde pendant le verrou", async () => {
    const ctx = setup([click(0), click(1, [{ kind: "quickMenu", locked: true }])]);
    await start(ctx);
    await ctx.player.save("quick");
    ctx.player.advance();
    await until(() => ctx.ui.statuses.at(-1)?.quickMenuLocked === true, "verrouillé");
    const restores = ctx.stage.restores;
    await ctx.player.load("quick");
    expect(ctx.stage.restores).toBe(restores);
  });

  it("le verrou est levé au retour au titre, où le chargement reste possible", async () => {
    const ctx = setup([click(0, [{ kind: "quickMenu", locked: true }])]);
    await start(ctx);
    await ctx.player.returnToTitle();
    expect(ctx.ui.statuses.at(-1)?.quickMenuLocked).toBe(false);
    ctx.player.openScreen("load");
    await until(() => ctx.ui.views.at(-1)?.screen === "load", "écran de chargement");
  });

  it("suspend l'auto sans changer le mode choisi, puis le reprend", async () => {
    const ctx = setup([
      click(0, [{ kind: "autoMode", paused: true }]),
      click(1, [{ kind: "autoMode", paused: false }]),
    ]);
    await start(ctx);
    ctx.player.updateSettings({ display: display({ textSpeedUnread: 30, textSpeedRead: 30, autoPageDelay: 10, autoLineDelay: 10, fontScale: 1, textboxOpacity: 1 }) });
    ctx.player.setMode("auto");
    expect(ctx.ui.statuses.at(-1)).toMatchObject({ mode: "auto", autoPaused: true });

    // Suspendu : aucun enchaînement automatique, le mode reste « auto ».
    await wait(80);
    expect(ctx.player.currentState).toBe("waiting-click");
    expect(ctx.player.currentMode).toBe("auto");

    // Un clic avance ; la reprise relance l'auto, qui mène à la fin.
    ctx.player.advance();
    await until(() => ctx.player.currentState === "title", "auto repris");
  });
});

describe("Player — vitesses et avance rapide (#177)", () => {
  const at = (page: number) => ({ scriptName: "t.ks", page, instruction: 0 });
  const page = (n: number, text: string): Step => ({
    position: at(n),
    events: [{ kind: "text", segments: [{ text }] }],
    stop: { kind: "click", style: "page" },
  });
  const readKey = (n: number) => `t.ks:${n}:0:`;

  it("utilise la vitesse déjà lue, puis celle des pages non lues", async () => {
    const store = createMemorySettingsStore();
    await store.saveRead(new Set([readKey(1)]));
    const ctx = setup([page(1, "Premier"), page(2, "Second")], { settingsStore: store });
    current = ctx.player;
    await ctx.player.ready;
    ctx.player.startScript("t.ks");
    await until(() => ctx.player.currentState === "waiting-click", "première page");
    expect(ctx.stage.lastOptions?.textSpeed).toBe(DEFAULT_DISPLAY_SETTINGS.textSpeedRead);

    ctx.player.advance();
    await until(
      () =>
        ctx.player.currentState === "waiting-click" &&
        ctx.stage.events.some(
          (e) => e.kind === "text" && e.segments.some((s) => "text" in s && s.text === "Second"),
        ),
      "seconde page",
    );
    expect(ctx.stage.lastOptions?.textSpeed).toBe(DEFAULT_DISPLAY_SETTINGS.textSpeedUnread);
  });

  it("force la page entière quand instantReadPage est actif", async () => {
    const store = createMemorySettingsStore();
    await store.saveRead(new Set([readKey(1)]));
    const ctx = setup([page(1, "Premier")], { settingsStore: store });
    current = ctx.player;
    await ctx.player.ready;
    ctx.player.updateSettings({ display: display({ instantReadPage: true }) });
    ctx.player.startScript("t.ks");
    await until(() => ctx.player.currentState === "waiting-click", "page instantanée");
    expect(ctx.stage.lastOptions?.textSpeed).toBe(0);
  });

  it("saute automatiquement une page déjà lue après confirmation", async () => {
    const store = createMemorySettingsStore();
    await store.saveRead(new Set([readKey(1)]));
    const ctx = setup([page(1, "Premier"), page(2, "Second")], { settingsStore: store });
    current = ctx.player;
    await ctx.player.ready;
    ctx.player.updateSettings({ display: display({ autoSkipRead: true, autoSkipConfirm: true }) });
    ctx.player.startScript("t.ks");
    // La page lue est sautée ; le skip s'arrête sur la page non lue avec un message.
    await until(() => ctx.ui.toasts.some((t) => t.message.includes("non lu")), "skip interrompu");
    expect(ctx.ui.confirms.some((m) => m.includes("scènes déjà lues"))).toBe(true);
    const index = ctx.ui.confirms.findIndex((m) => m.includes("scènes déjà lues"));
    expect(ctx.ui.confirmOptions[index]).toEqual({ defaultButton: "yes", action: "skipRead" });
    expect(ctx.stage.events.some((e) => e.kind === "text" && e.segments.some((s) => "text" in s && s.text === "Second"))).toBe(true);
    expect(ctx.player.currentState).toBe("waiting-click");
  });

  it("avance rapide selon la portée et ne consomme pas une page non lue en mode « déjà lus »", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const ctx = setup([page(1, "Premier")]);
    ctx.stage.gate = gate;
    current = ctx.player;
    await ctx.player.ready;
    ctx.player.startScript("t.ks");
    await until(() => ctx.stage.active > 0, "frappe en cours");

    const before = ctx.stage.hurryTexts;
    expect(ctx.player.hurryText()).toBe(false);
    ctx.player.updateSettings({ display: display({ fastForwardScope: "all" }) });
    expect(ctx.player.hurryText()).toBe(true);
    expect(ctx.stage.hurryTexts).toBe(before + 1);
    expect(ctx.stage.hurries).toBe(0);
    release();
    await until(() => ctx.player.currentState === "waiting-click", "fin de page");
  });
});

// ── Progression par scène (flowchart) : événements du player ──

describe("Player — événements de progression (flowchart)", () => {
  /** a -> menu (b | c) ; c -> tea (puis d) ; b et d sont des fins ; z est un bonus isolé. */
  const menuChain: StoryChain = {
    version: 1,
    first: "a.ks",
    next: {
      "a.ks": [
        { to: "b.ks", choice: "Option B" },
        { to: "c.ks", choice: "Option C" },
      ],
      "b.ks": [],
      "c.ks": [{ to: "tea.ks", then: ["d.ks"] }],
      "d.ks": [],
      "z.ks": [],
    },
  };

  const progressSetup = (extra: Partial<PlayerDeps> = {}) => chainSetup(menuChain, () => new ChainRuntime("a.ks"), extra);

  async function playToChoice(ctx: ReturnType<typeof chainSetup>) {
    await startChain(ctx, "a.ks");
    ctx.player.advance();
    await until(() => ctx.player.currentState === "waiting-choice", "menu");
  }

  const reached = (ctx: ReturnType<typeof chainSetup>, script: string) =>
    until(() => ctx.player.currentScript === script && ctx.player.currentState === "waiting-click", script);

  it("un enchaînement avec un choix alimente visited, choices, finished et endings", async () => {
    const ctx = progressSetup();
    await playToChoice(ctx);
    expect(ctx.player.currentScript).toBe("a");

    ctx.player.choose(1); // Option C
    await reached(ctx, "c");
    ctx.player.advance(); // c terminé -> tea (interlude)
    await reached(ctx, "tea");
    ctx.player.advance(); // tea terminé -> d (fin)
    await reached(ctx, "d");
    ctx.player.advance(); // d terminé : plus de suite
    await until(() => ctx.player.currentState === "title", "titre");
    await ctx.player.flushProgress();

    expect(ctx.player.storyProgress).toEqual({
      visited: ["a", "c", "tea", "d"],
      finished: ["a", "c", "tea", "d"],
      choices: [{ from: "a", to: "c" }],
      endings: ["d"],
    });
    expect(await ctx.settingsStore.loadStoryProgress()).toEqual(ctx.player.storyProgress);
  });

  it("ne stocke jamais le libellé du choix, seulement des identifiants de scripts", async () => {
    const ctx = progressSetup();
    await playToChoice(ctx);
    ctx.player.choose(0);
    await reached(ctx, "b");
    await ctx.player.flushProgress();
    await ctx.player.save(1);

    expect(JSON.stringify(await ctx.settingsStore.loadStoryProgress())).not.toContain("Option");
    const rec = await ctx.saveStore.get(1);
    expect(rec?.choices).toEqual([{ from: "a", to: "b" }]);
    expect(JSON.stringify(rec?.choices)).not.toContain("Option");
  });

  it("un script terminal hors du parcours n'est pas compté comme une fin", async () => {
    const ctx = progressSetup();
    await startChain(ctx, "z.ks");
    await ctx.player.flushProgress();
    expect(ctx.player.storyProgress.visited).toEqual(["z"]);
    expect(ctx.player.storyProgress.endings).toEqual([]);
  });

  it("expose le script courant (null au titre) et le fournit à la vue du flowchart", async () => {
    const ctx = progressSetup();
    current = ctx.player;
    await ctx.player.ready;
    expect(ctx.player.currentScript).toBeNull();

    await startChain(ctx, "a.ks");
    ctx.player.openScreen("flowchart");
    await until(() => ctx.ui.views.at(-1)?.screen === "flowchart", "vue flowchart");
    expect(ctx.ui.views.at(-1)).toMatchObject({ screen: "flowchart", currentScript: "a", story: { visited: ["a"] } });
    ctx.player.closeScreen();
  });

  it("la vue du flowchart porte le graphe (chargé à la demande), le réglage « tout révéler » et la résolution des vignettes", async () => {
    const graph = { version: 1 as const, first: "a", nodes: [{ id: "a", file: "a.ks", kind: "normal" as const }], edges: [] };
    const loadGraph = vi.fn(async () => graph);
    const ctx = progressSetup({ loadGraph });
    current = ctx.player;
    await ctx.player.ready;
    expect(loadGraph).not.toHaveBeenCalled();

    ctx.player.openScreen("flowchart");
    await until(() => ctx.ui.views.at(-1)?.screen === "flowchart", "vue flowchart");
    const view = ctx.ui.views.at(-1) as { graph?: unknown; revealAll?: boolean; thumbnail?: unknown };
    expect(view.graph).toBe(graph);
    expect(view.revealAll).toBe(false);
    expect(typeof view.thumbnail).toBe("function");
    ctx.player.closeScreen();

    ctx.player.updateSettings({ flowchartRevealAll: true });
    ctx.player.openScreen("flowchart");
    await until(() => (ctx.ui.views.at(-1) as { revealAll?: boolean }).revealAll === true, "révéler tout");
    expect(loadGraph).toHaveBeenCalledTimes(1);
    ctx.player.closeScreen();
  });

  it("« tout révéler » (HUD-09) : le réglage est persisté, et « Réglages par défaut » le remet à false", async () => {
    const store = createMemorySettingsStore();
    const ctx = setup([], { settingsStore: store });
    current = ctx.player;
    await ctx.player.ready;
    expect((await store.loadSettings()).flowchartRevealAll).toBe(false);

    ctx.player.updateSettings({ flowchartRevealAll: true });
    await wait(5);
    expect((await store.loadSettings()).flowchartRevealAll).toBe(true);

    ctx.player.resetSettings();
    await wait(5);
    expect((await store.loadSettings()).flowchartRevealAll).toBe(false);
  });

  it("un Échap rapide pendant le chargement du graphe ne fait pas réapparaître le flowchart", async () => {
    let release!: (graph: null) => void;
    const loadGraph = () => new Promise<null>((resolve) => (release = resolve));
    const ctx = progressSetup({ loadGraph });
    current = ctx.player;
    await ctx.player.ready;
    ctx.player.openScreen("flowchart");
    ctx.player.closeScreen();
    release(null);
    await wait(5);
    expect(ctx.ui.views.map((v) => v.screen)).not.toContain("flowchart");
  });

  it("choices.json n'est téléchargé qu'une fois par langue", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      const body = url.includes("choices") ? { "Option B": "Choice B" } : null;
      return { ok: body !== null, json: async () => body } as Response;
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const graph = { version: 1 as const, first: "a", nodes: [], edges: [{ from: "a", to: "b", kind: "choice" as const, choice: "Option B" }] };
      const ctx = progressSetup({ loadGraph: async () => graph });
      current = ctx.player;
      await ctx.player.ready;
      // Langue forcée : l'index de traduction n'est pas fourni dans ce test.
      (ctx.player as unknown as { settings: { language: string } }).settings.language = "en";
      for (let i = 0; i < 2; i++) {
        ctx.ui.views.length = 0;
        ctx.player.openScreen("flowchart");
        await until(() => ctx.ui.views.at(-1)?.screen === "flowchart", "vue flowchart");
        expect((ctx.ui.views.at(-1) as { graph?: typeof graph }).graph?.edges[0]?.choice).toBe("Choice B");
        ctx.player.closeScreen();
      }
      expect(fetchMock.mock.calls.filter(([url]) => url.includes("choices"))).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("sans graphe (assets absents), la vue du flowchart reçoit null", async () => {
    const ctx = progressSetup({ loadGraph: async () => null });
    current = ctx.player;
    await ctx.player.ready;
    ctx.player.openScreen("flowchart");
    await until(() => ctx.ui.views.at(-1)?.screen === "flowchart", "vue flowchart");
    expect((ctx.ui.views.at(-1) as { graph?: unknown }).graph).toBeNull();
    ctx.player.closeScreen();
  });

  describe("sauvegarde et chargement", () => {
    it("restitue l'historique de choix et la position, sans toucher à la progression cumulée", async () => {
      const ctx = progressSetup();
      await playToChoice(ctx);
      ctx.player.choose(1);
      await reached(ctx, "c");
      await ctx.player.save(1);
      expect((await ctx.saveStore.get(1))?.choices).toEqual([{ from: "a", to: "c" }]);

      // La partie continue jusqu'à la fin, puis on recommence ailleurs.
      ctx.player.advance();
      await reached(ctx, "tea");
      ctx.player.advance();
      await reached(ctx, "d");
      await ctx.player.flushProgress();
      const before = ctx.player.storyProgress;
      expect(before.endings).toEqual(["d"]);

      ctx.player.startScript("b.ks"); // nouvelle partie : le chemin repart de zéro
      await reached(ctx, "b");
      expect(ctx.player.choiceHistory).toEqual([]);

      await ctx.player.load(1);
      await reached(ctx, "c");
      expect(ctx.player.choiceHistory).toEqual([{ from: "a", to: "c" }]);

      // Cumulative : le chargement n'a rien retiré (fin d, scripts b et tea déjà acquis).
      await ctx.player.flushProgress();
      const after = ctx.player.storyProgress;
      for (const key of ["visited", "finished", "endings"] as const) {
        for (const id of before[key]) expect(after[key]).toContain(id);
      }
      expect(after.choices).toEqual(expect.arrayContaining([{ from: "a", to: "c" }]));
      expect(after.visited).toContain("b");
    });

    it("une sauvegarde chargée sur un autre appareil ajoute son chemin à la progression", async () => {
      const first = progressSetup();
      await playToChoice(first);
      first.player.choose(1);
      await reached(first, "c");
      await first.player.save(1);
      const record = (await first.saveStore.get(1))!;
      await first.player.dispose();
      current = null;

      const other = progressSetup();
      await other.saveStore.put(1, record);
      current = other.player;
      await other.player.ready;
      expect(other.player.storyProgress.choices).toEqual([]);
      await other.player.load(1);
      await reached(other, "c");
      await other.player.flushProgress();
      expect(other.player.storyProgress.choices).toEqual([{ from: "a", to: "c" }]);
      expect(other.player.storyProgress.visited).toContain("c");
    });

    it("une ancienne sauvegarde sans historique de choix se charge toujours", async () => {
      const ctx = progressSetup();
      await startChain(ctx, "a.ks");
      await ctx.player.save(2);
      const rec = await ctx.saveStore.get(2);
      delete (rec as { choices?: unknown }).choices;
      await ctx.saveStore.put(2, rec!);
      await ctx.player.load(2);
      await reached(ctx, "a");
      expect(ctx.player.choiceHistory).toEqual([]);
    });

    it("un retour arrière avant le choix rend le chemin de la partie, mais pas la progression", async () => {
      const ctx = progressSetup();
      await playToChoice(ctx);
      ctx.player.choose(0);
      await reached(ctx, "b");
      expect(ctx.player.choiceHistory).toEqual([{ from: "a", to: "b" }]);

      await ctx.player.rollback();
      await reached(ctx, "a");
      expect(ctx.player.choiceHistory).toEqual([]);
      expect(ctx.player.storyProgress.choices).toEqual([{ from: "a", to: "b" }]);
    });
  });

  it("quota dépassé : la partie continue et la progression reste en mémoire", async () => {
    const failing = createMemorySettingsStore();
    failing.saveStoryProgress = async () => {
      throw new DOMException("quota", "QuotaExceededError");
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const ctx = progressSetup({ settingsStore: failing });
      await playToChoice(ctx);
      ctx.player.choose(1);
      await reached(ctx, "c");
      await ctx.player.flushProgress();
      expect(ctx.player.storyProgress).toMatchObject({ visited: ["a", "c"], choices: [{ from: "a", to: "c" }] });
      expect(warn).toHaveBeenCalledTimes(1);
      await ctx.player.save(1); // la sauvegarde de partie n'est pas affectée
      expect((await ctx.saveStore.get(1))?.choices).toEqual([{ from: "a", to: "c" }]);
    } finally {
      warn.mockRestore();
    }
  });
});


describe("Player — transitions plein écran (HUD-14, #205)", () => {
  it("titre → jeu : démarre le fondu avec le préchargement, révèle après l'affichage de la scène", async () => {
    const ctx = setup();
    current = ctx.player;
    await ctx.player.ready;
    const viewsAtReveal: string[] = [];
    ctx.transitions.onReveal = () => viewsAtReveal.push(ctx.ui.views.at(-1)?.screen ?? "");
    ctx.player.startScript("t.ks");
    await until(() => ctx.player.currentState === "waiting-click", "waiting-click");
    expect(ctx.transitions.kinds).toEqual(["title-to-game"]);
    expect(ctx.transitions.reveals).toBe(1);
    expect(ctx.transitions.cancels).toBe(0);
    expect(viewsAtReveal).toEqual(["game"]);
    expect(ctx.transitions.active).toBe(0);
  });

  it("n'échange les écrans qu'une fois le noir complet (titre encore affiché pendant le fondu)", async () => {
    const ctx = setup();
    current = ctx.player;
    await ctx.player.ready;
    ctx.transitions.autoBlack = false;
    ctx.player.startScript("t.ks");
    expect(ctx.transitions.kinds).toEqual(["title-to-game"]);
    expect(ctx.ui.views.at(-1)?.screen).toBe("title");
    await until(
      () => ctx.transitions.pendingBlack.length === 1 && ctx.player.currentState === "loading",
      "préchargement",
    );
    await wait(5);
    // Le script est chargé mais le rideau n'est pas encore noir : la scène ne doit pas être visible.
    expect(ctx.ui.views.at(-1)?.screen).toBe("title");
    ctx.transitions.pendingBlack.shift()!();
    await until(() => ctx.player.currentState === "waiting-click", "waiting-click");
    expect(ctx.ui.views.some((v) => v.screen === "game")).toBe(true);
    expect(ctx.transitions.reveals).toBe(1);
  });

  it("chargement d'un chapitre depuis la partie : transition loading-to-scene", async () => {
    const ctx = setup();
    await start(ctx);
    ctx.transitions.kinds = [];
    ctx.player.startScript("t.ks");
    await until(() => ctx.transitions.reveals === 1, "reveal");
    expect(ctx.transitions.kinds).toEqual(["loading-to-scene"]);
  });

  it("jeu → titre : game-to-title, révélé quand le titre est rendu", async () => {
    const ctx = setup();
    await start(ctx);
    ctx.transitions.kinds = [];
    ctx.transitions.reveals = 0;
    const viewsAtReveal: string[] = [];
    ctx.transitions.onReveal = () => viewsAtReveal.push(ctx.ui.views.at(-1)?.screen ?? "");
    await ctx.player.returnToTitle();
    expect(ctx.transitions.kinds).toEqual(["game-to-title"]);
    expect(ctx.transitions.reveals).toBe(1);
    expect(viewsAtReveal).toEqual(["title"]);
    expect(ctx.player.currentState).toBe("title");
  });

  it("chargement d'une sauvegarde : loading-to-scene ; emplacement vide : aucune transition", async () => {
    const ctx = setup();
    await start(ctx);
    await ctx.player.save(1);
    await ctx.player.returnToTitle();
    ctx.transitions.kinds = [];
    ctx.transitions.reveals = 0;
    await ctx.player.load(1);
    expect(ctx.transitions.kinds).toEqual(["loading-to-scene"]);
    expect(ctx.transitions.reveals).toBe(1);

    ctx.transitions.kinds = [];
    ctx.transitions.reveals = 0;
    await ctx.player.load(3); // emplacement vide : toast, pas de fondu
    expect(ctx.transitions.kinds).toEqual([]);
    expect(ctx.transitions.reveals).toBe(0);
  });

  it("script introuvable : le rideau se lève quand même sur le titre réaffiché", async () => {
    const ctx = setup([], { loadScript: async () => null });
    current = ctx.player;
    const viewsAtReveal: string[] = [];
    ctx.transitions.onReveal = () => viewsAtReveal.push(ctx.ui.views.at(-1)?.screen ?? "");
    ctx.player.startScript("absent.ks");
    await until(() => ctx.transitions.reveals === 1, "reveal");
    expect(ctx.transitions.kinds).toEqual(["title-to-game"]);
    expect(ctx.transitions.cancels).toBe(0);
    expect(viewsAtReveal).toEqual(["title"]);
    expect(ctx.player.currentState).toBe("title");
  });
});

describe("Player — persistance complète (#91)", () => {
  /** Runtime porteur de variables KAG et d'un fond : mémorise ce que `loadSaveData` restaure. */
  class PersistRuntime implements RuntimeLike {
    scriptLoader: RuntimeLike["scriptLoader"] = null;
    restored: RuntimeSaveData | null = null;
    variables: { karma: number; choix: string };
    private index = 0;
    private readonly name = "p.ks";
    constructor(private readonly steps: Step[]) {
      this.variables = { karma: 42, choix: "A" };
    }
    step(): Step {
      return (
        this.steps[this.index++] ?? {
          position: { scriptName: this.name, page: 99, instruction: 0 },
          events: [],
          stop: { kind: "end" },
        }
      );
    }
    async loadScript(): Promise<boolean> {
      return true;
    }
    jump(): boolean {
      return true;
    }
    getSaveData(): RuntimeSaveData {
      return {
        scriptName: this.name,
        pc: this.index,
        instructionIndex: 0,
        segmentIndex: 0,
        state: {
          fore: { background: "foret", layers: [] },
          back: { background: "", layers: [] },
          bgm: "theme",
          se: null,
          variables: { f: { karma: this.variables.karma }, sf: { choix: this.variables.choix }, tf: {} },
          evalGlobal: {},
        },
        callStack: [],
        macros: {},
      };
    }
    async loadSaveData(data: RuntimeSaveData): Promise<boolean> {
      this.restored = data;
      this.index = data.pc;
      this.variables = {
        karma: Number(data.state.variables.f.karma ?? 0),
        choix: String(data.state.variables.sf.choix ?? ""),
      };
      return true;
    }
  }

  it("sauvegarde puis chargement restaurent texte, calques, audio et variables", async () => {
    const layer = { id: "aoko", storage: "aoko", x: 512, y: 288, z: 100, opacity: 1 };
    const step: Step = {
      position: { scriptName: "p.ks", page: 0, instruction: 0 },
      events: [
        { kind: "scene", scene: { bg: "foret", sprites: [layer], effect: null }, transition: { method: "none" } },
        { kind: "text", segments: [{ text: "Bonjour" }] },
        { kind: "audio", event: { kind: "play", channel: "bgm", storage: "theme", loop: true, volume: 0.6 } },
      ],
      stop: { kind: "click", style: "page" },
    };
    const runtimes: PersistRuntime[] = [];
    const ctx = setup([step], {
      createRuntime: () => {
        const rt = new PersistRuntime([step]);
        runtimes.push(rt);
        return rt;
      },
    });
    await start(ctx);

    // Le runtime porte les variables posées par le script (`@set`) au moment du point de clic.
    await ctx.player.save(1);

    const record = await ctx.saveStore.get(1);
    expect(record?.stage.text.map((s) => ("text" in s ? s.text : "")).join("")).toContain("Bonjour");
    expect(record?.stage.scene.sprites.map((s) => s.storage)).toEqual(["aoko"]);
    expect(record?.audio.loops).toEqual([{ channel: "bgm", storage: "theme", volume: 0.6 }]);
    expect(record?.runtime.state.variables.f.karma).toBe(42);
    expect(record?.runtime.state.variables.sf.choix).toBe("A");

    // On simule une session neuve : rien n'est en mémoire, seul l'enregistrement doit restaurer.
    runtimes[0]!.variables = { karma: 0, choix: "" };
    await ctx.player.load(1);
    await until(() => ctx.player.currentState === "waiting-click", "chargement");

    const restored = runtimes.at(-1)!;
    expect(restored.restored?.state.variables.f.karma).toBe(42);
    expect(restored.restored?.state.variables.sf.choix).toBe("A");
    expect(restored.variables).toEqual({ karma: 42, choix: "A" });
    const snapshot = ctx.stage.restoreSnapshots.at(-1)!;
    expect(snapshot.text.map((s) => ("text" in s ? s.text : "")).join("")).toContain("Bonjour");
    expect(snapshot.scene.sprites.map((s) => s.storage)).toEqual(["aoko"]);
    expect(ctx.audio.events.at(-1)).toEqual({ kind: "play", channel: "bgm", storage: "theme", loop: true, volume: 0.6 });
  });

  /** Runtime multi-pages par script : 3 arrêts de clic par fichier, enchaînement a.ks → b.ks. */
  class MultiStopRuntime implements RuntimeLike {
    scriptLoader: RuntimeLike["scriptLoader"] = null;
    loaded: string[] = [];
    private current: string;
    private index = 0;
    constructor(
      first: string,
      private readonly scripts: Record<string, Step[]>,
    ) {
      this.current = first;
    }
    step(): Step {
      const steps = this.scripts[this.current] ?? [];
      return (
        steps[this.index++] ?? {
          position: { scriptName: this.current, page: 99, instruction: 0 },
          events: [],
          stop: { kind: "end" },
        }
      );
    }
    async loadScript(storage: string): Promise<boolean> {
      this.current = storage;
      this.loaded.push(storage);
      this.index = 0;
      return true;
    }
    jump(): boolean {
      return true;
    }
    getSaveData(): RuntimeSaveData {
      return {
        scriptName: this.current,
        pc: this.index,
        instructionIndex: 0,
        segmentIndex: 0,
        state: {
          fore: { background: "", layers: [] },
          back: { background: "", layers: [] },
          bgm: null,
          se: null,
          variables: { f: {}, sf: {}, tf: {} },
          evalGlobal: {},
        },
        callStack: [],
        macros: {},
      };
    }
    async loadSaveData(data: RuntimeSaveData): Promise<boolean> {
      this.current = data.scriptName;
      this.index = data.pc;
      return true;
    }
  }

  const clickPages = (name: string, count: number): Step[] =>
    Array.from({ length: count }, (_, i) => ({
      position: { scriptName: name, page: i, instruction: 0 },
      events: [{ kind: "text", segments: [{ text: `${name} page ${i}` }] }] as RenderEvent[],
      stop: { kind: "click", style: "page" as const },
    }));

  it("retour arrière sur plusieurs pas, y compris après un changement de script", async () => {
    const chain: StoryChain = { version: 1, first: "a.ks", next: { "a.ks": [{ to: "b.ks" }], "b.ks": [] } };
    const scripts = { "a.ks": clickPages("a.ks", 3), "b.ks": clickPages("b.ks", 3) };
    const runtimes: MultiStopRuntime[] = [];
    const ctx = setup([], {
      loadChain: async () => chain,
      createRuntime: () => {
        const rt = new MultiStopRuntime("a.ks", scripts);
        runtimes.push(rt);
        return rt;
      },
    });
    current = ctx.player;
    await ctx.player.ready;
    const lastText = () =>
      ctx.stage.events
        .filter((e) => e.kind === "text")
        .map((e) => (e.kind === "text" ? e.segments.map((s) => ("text" in s ? s.text : "")).join("") : ""))
        .at(-1);
    const advanceToText = async (expected: string) => {
      const before = ctx.stage.events.length;
      ctx.player.advance();
      await until(() => ctx.stage.events.length > before && lastText() === expected, expected);
    };

    ctx.player.startScript("a.ks");
    await until(() => ctx.player.currentState === "waiting-click", "a.ks page 0");
    await advanceToText("a.ks page 1");
    await advanceToText("a.ks page 2");
    ctx.player.advance(); // fin de a.ks → b.ks
    await until(() => ctx.player.currentScript === "b" && lastText() === "b.ks page 0", "b.ks page 0");
    await advanceToText("b.ks page 1");

    const restores = ctx.stage.restores;
    await ctx.player.rollback(); // b.ks page 0
    await until(() => ctx.stage.restores === restores + 1, "rollback 1");
    expect(ctx.player.currentScript).toBe("b");
    await ctx.player.rollback(); // dernier clic de a.ks (changement de script en arrière)
    await until(() => ctx.stage.restores === restores + 2, "rollback 2");
    expect(ctx.player.currentScript).toBe("a");
    await ctx.player.rollback(); // page 1 de a.ks
    await until(() => ctx.stage.restores === restores + 3, "rollback 3");
    expect(ctx.player.currentScript).toBe("a");
    expect(ctx.player.currentState).toBe("waiting-click");

    // La lecture reprend normalement depuis le point restauré.
    const before = ctx.stage.events.length;
    ctx.player.advance();
    await until(() => ctx.stage.events.length > before && ctx.player.currentState === "waiting-click", "reprise");
    expect(lastText()).toBe("a.ks page 2");
  });

  it("le statut « lu » persiste entre deux sessions et le skip s'arrête sur le texte non lu", async () => {
    const settingsStore = createMemorySettingsStore();
    const steps = clickPages("t.ks", 4);
    const ctx1 = setup(steps, { settingsStore });
    current = ctx1.player;
    await ctx1.player.ready;
    const lastText = (ctx: ReturnType<typeof setup>) =>
      ctx.stage.events
        .filter((e) => e.kind === "text")
        .map((e) => (e.kind === "text" ? e.segments.map((s) => ("text" in s ? s.text : "")).join("") : ""))
        .at(-1);
    const advanceToText = async (ctx: ReturnType<typeof setup>, expected: string) => {
      const before = ctx.stage.events.length;
      ctx.player.advance();
      await until(() => ctx.stage.events.length > before && lastText(ctx) === expected, expected);
    };
    ctx1.player.startScript("t.ks");
    await until(() => ctx1.player.currentState === "waiting-click", "page 0");
    await advanceToText(ctx1, "t.ks page 1");
    await advanceToText(ctx1, "t.ks page 2");
    // Retour au titre : le statut lu est persisté dans le magasin de réglages.
    await ctx1.player.returnToTitle();
    const persisted = await settingsStore.loadRead();
    expect(persisted.size).toBe(3); // pages 0, 1 et 2 affichées
    await ctx1.player.dispose();
    current = null;

    // Nouvelle session (aucune mémoire du player, même magasin de réglages).
    const ctx2 = setup(steps, { settingsStore });
    current = ctx2.player;
    await ctx2.player.ready;
    ctx2.player.startScript("t.ks");
    await until(() => ctx2.player.currentState === "waiting-click", "page 0 session 2");
    ctx2.player.setMode("skip");
    // Les trois pages déjà lues défilent ; le skip s'arrête sur la page 3, non lue.
    await until(() => ctx2.player.currentMode === "normal" && lastText(ctx2) === "t.ks page 3", "skip sur texte non lu");
    expect(ctx2.ui.toasts.some((t) => t.message.includes("non lu"))).toBe(true);
    expect(ctx2.player.currentState).toBe("waiting-click");
  });
});

describe("Player — skips scriptés (#285)", () => {
  const step = (events: RenderEvent[], stop: Step["stop"]): Step => ({
    position: { scriptName: "t.ks", page: 0, instruction: 0, segment: 0 },
    events,
    stop,
  });

  it("@clickskip enabled=0 : un clic pendant la frappe n'appelle pas hurry()", async () => {
    const steps = [
      step([{ kind: "skipSetting", clickSkip: false }, { kind: "text", segments: [{ text: "a" }] }], {
        kind: "click",
        style: "line",
      }),
    ];
    const ctx = setup(steps);
    current = ctx.player;
    let release!: () => void;
    ctx.stage.gate = new Promise((r) => (release = r));
    await ctx.player.ready;
    ctx.player.startScript("t.ks");
    await until(() => ctx.stage.applyCalls.length > 0);
    ctx.player.advance();
    expect(ctx.stage.hurries).toBe(0);
    release();
    await until(() => ctx.player.currentState === "waiting-click");
  });

  it("@effectskip enabled=false : le clic n'interrompt pas une attente d'effet", async () => {
    const steps = [
      step([{ kind: "skipSetting", effectSkip: false }], {
        kind: "waitFor",
        what: "animation",
        skippable: true,
      }),
      step([], { kind: "end" }),
    ];
    const ctx = setup(steps);
    current = ctx.player;
    await ctx.player.ready;
    // Attente d'effet volontairement non résolue : seul un clic (interrupt) pourrait la lever.
    let resolveWait!: () => void;
    ctx.stage.waitFor = () =>
      new Promise<void>((resolve) => {
        resolveWait = resolve;
      });
    ctx.player.startScript("t.ks");
    await until(() => ctx.player.currentState === "waiting-wait");
    ctx.player.advance();
    await wait(20);
    expect(ctx.player.currentState).toBe("waiting-wait");
    resolveWait();
    await until(() => ctx.player.currentState !== "waiting-wait");
  });

  it("@cancelskip : sort du mode skip au passage de l'événement", async () => {
    const steps = [
      step([], { kind: "wait", time: 50, skippable: true }),
      step([{ kind: "cancelSkip" }], { kind: "click", style: "line" }),
    ];
    const ctx = setup(steps);
    current = ctx.player;
    await ctx.player.ready;
    ctx.player.startScript("t.ks");
    await until(() => ctx.player.currentState === "waiting-wait");
    ctx.player.setMode("skip");
    await until(() => ctx.player.currentState === "waiting-click", "waiting-click après skip");
    expect(ctx.player.currentMode).toBe("normal");
  });

  it("@wb : attend la fin de fondu BGM via waitForFade", async () => {
    const steps = [
      step([], { kind: "waitFor", what: "bgmFade", skippable: false }),
      step([], { kind: "end" }),
    ];
    const ctx = setup(steps);
    current = ctx.player;
    await ctx.player.ready;
    ctx.player.startScript("t.ks");
    await until(() => ctx.audio.fadeWaits.length > 0);
    expect(ctx.audio.fadeWaits).toContain("bgm");
  });
});

describe("Player — @store désactive sauvegarde et chargement (#284)", () => {
  const pos = (n: number) => ({ scriptName: "t.ks", page: 0, instruction: n });
  const click = (n: number, events: RenderEvent[] = []): Step => ({
    position: pos(n),
    events,
    stop: { kind: "click", style: "page" },
  });

  it("coupe save/load quand enabled=false, les rétablit quand enabled=true", async () => {
    const ctx = setup([
      click(0, [{ kind: "store", enabled: false }]),
      click(1, [{ kind: "store", enabled: true }]),
    ]);
    await start(ctx);
    expect(ctx.ui.statuses.at(-1)?.saveLoadEnabled).toBe(false);

    await ctx.player.save(1);
    expect(ctx.saveStore.records.has("1")).toBe(false);
    expect(ctx.ui.toasts.at(-1)?.message).toContain("désactivés");

    const viewsBefore = ctx.ui.views.length;
    ctx.player.openScreen("save");
    ctx.player.openScreen("load");
    expect(ctx.ui.views.length).toBe(viewsBefore);

    // La pause reste accessible.
    ctx.player.openScreen("pause");
    await until(() => ctx.ui.views.at(-1)?.screen === "pause", "pause");
    ctx.player.closeScreen();
    await until(() => ctx.player.currentState === "waiting-click", "reprise");

    ctx.player.advance();
    await until(() => ctx.ui.statuses.at(-1)?.saveLoadEnabled === true, "réactivé");
    await ctx.player.save(1);
    expect(ctx.saveStore.records.has("1")).toBe(true);
  });
});
