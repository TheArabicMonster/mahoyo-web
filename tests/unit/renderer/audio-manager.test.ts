import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createAssetResolver } from "@/core/asset-resolver.js";
import { AUDIO_PRELOAD_AUTO_MAX_BYTES, audioPreloadPolicy, WebAudioPlayer, type AudioElementLike } from "@/renderer/audio-manager.js";
import type { AudioSettings } from "@/renderer/types.js";
import type { AudioEvent } from "@/kag/events.js";
import fixtures from "../../fixtures/audio.json";

class FakeAudio implements AudioElementLike {
  loop = false;
  volume = 1;
  paused = true;
  playCalls = 0;
  rejectPlay = false;
  private listeners = new Map<string, Set<() => void>>();
  constructor(public src: string) {}
  play(): Promise<void> {
    this.playCalls++;
    if (this.rejectPlay) return Promise.reject(new Error("NotAllowedError"));
    this.paused = false;
    return Promise.resolve();
  }
  pause(): void {
    this.paused = true;
  }
  addEventListener(type: string, l: () => void): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(l);
  }
  removeEventListener(type: string, l: () => void): void {
    this.listeners.get(type)?.delete(l);
  }
  emit(type: "ended" | "error"): void {
    for (const l of Array.from(this.listeners.get(type) ?? [])) l();
  }
}

const settings = (o: Partial<AudioSettings> = {}): AudioSettings => ({
  master: 1, bgm: 1, se: 1, system: 1, voice: 1, muted: false,
  bgmMuted: false, seMuted: false, systemMuted: false, ...o,
});

let created: FakeAudio[];
let player: WebAudioPlayer;
const live = new AbortController().signal;

beforeEach(() => {
  vi.useFakeTimers();
  created = [];
  player = new WebAudioPlayer({ resolver: createAssetResolver() }, (url) => {
    const a = new FakeAudio(url);
    created.push(a);
    return a;
  });
});
afterEach(() => vi.useRealTimers());

const play = (channel: "bgm" | "voice" | `se:${number}`, storage: string, loop: boolean, volume = 1, fadeIn?: number) =>
  ({ kind: "play", channel, storage, loop, volume, ...(fadeIn ? { fadeIn } : {}) }) as const;

describe("WebAudioPlayer", () => {
  it("joue un BGM en boucle avec master * canal * volume", () => {
    player.setSettings(settings({ master: 0.5, bgm: 0.4 }));
    player.apply(play("bgm", "m01", true, 0.5), { instant: false });
    expect(created[0]!.src).toBe("/assets/bgm/m01.ogg");
    expect(created[0]!.loop).toBe(true);
    expect(created[0]!.volume).toBeCloseTo(0.5 * 0.4 * 0.5);
    expect(created[0]!.paused).toBe(false);
  });

  it("mesure le retard de démarrage de la musique (#425)", () => {
    const clock = vi.spyOn(performance, "now").mockReturnValue(1000);
    player.apply(play("bgm", "m01", true), { instant: false });
    const audio = created[0] as FakeAudio & { currentTime?: number };
    expect(player.bgmLag()).toBeNull();
    clock.mockReturnValue(2000);
    audio.currentTime = 0.9;
    expect(player.bgmLag()).toBeCloseTo(100);
    clock.mockRestore();
  });

  it("ne relance pas le même BGM", () => {
    player.apply(play("bgm", "m01", true), { instant: false });
    player.apply(play("bgm", "m01", true), { instant: false });
    expect(created).toHaveLength(1);
  });

  it("crossfade vers un autre BGM", () => {
    player.apply(play("bgm", "m01", true), { instant: false });
    player.apply(play("bgm", "m02", true, 1, 1000), { instant: false });
    expect(created).toHaveLength(2);
    expect(created[1]!.volume).toBe(0);
    vi.advanceTimersByTime(500);
    expect(created[0]!.paused).toBe(false);
    expect(created[0]!.volume).toBeLessThan(1);
    expect(created[1]!.volume).toBeGreaterThan(0);
    vi.advanceTimersByTime(600);
    expect(created[0]!.paused).toBe(true);
    expect(created[1]!.volume).toBeCloseTo(1);
  });

  it("gère plusieurs SE simultanés et allSe", () => {
    player.apply(play("se:0", "a", true), { instant: false });
    player.apply(play("se:1", "b", true), { instant: false });
    expect(created.map((a) => a.paused)).toEqual([false, false]);
    player.apply({ kind: "stop", channel: "allSe" }, { instant: false });
    expect(created.map((a) => a.paused)).toEqual([true, true]);
  });

  it("notifie la fin de canal SE/voix (libération du pool runtime, #358)", () => {
    const ended: string[] = [];
    const off = player.onChannelEnded((channel) => ended.push(channel));
    player.apply(play("se:0", "a", false), { instant: false });
    created[0]!.emit("ended");
    player.apply(play("voice", "A10_5A_8_0002", false), { instant: false });
    created[1]!.emit("ended");
    expect(ended).toEqual(["se:0", "voice"]);
    off();
    player.apply(play("se:1", "b", false), { instant: false });
    created[2]!.emit("ended");
    expect(ended).toEqual(["se:0", "voice"]);
  });

  it("allSe arrête aussi le canal voice (voix routées, #358)", () => {
    player.apply(play("voice", "A10_5A_8_0002", false), { instant: false });
    player.apply(play("se:0", "a", true), { instant: false });
    player.apply({ kind: "stop", channel: "allSe" }, { instant: false });
    expect(created.every((audio) => audio.paused)).toBe(true);
  });

  it("fade ramène le volume vers la cible", () => {
    player.apply(play("bgm", "m01", true), { instant: false });
    player.apply({ kind: "fade", channel: "bgm", volume: 0, time: 2000 }, { instant: false });
    vi.advanceTimersByTime(1000);
    expect(created[0]!.volume).toBeCloseTo(0.5, 1);
    vi.advanceTimersByTime(1100);
    expect(created[0]!.volume).toBe(0);
  });

  it("play avec startVolume rampe du volume initial vers le volume cible (@seact vol -> vol2)", () => {
    player.apply(
      { kind: "play", channel: "se:0", storage: "se_ramp", loop: true, startVolume: 0.6, volume: 0.1, fadeIn: 4000 },
      { instant: false },
    );
    expect(created[0]!.volume).toBeCloseTo(0.6);
    vi.advanceTimersByTime(2000);
    expect(created[0]!.volume).toBeCloseTo(0.35, 1);
    vi.advanceTimersByTime(2100);
    expect(created[0]!.volume).toBeCloseTo(0.1);
  });

  it("play avec startVolume et delay applique la rampe après le délai, et instant saute à la cible", () => {
    player.apply(
      { kind: "play", channel: "se:0", storage: "se_delay", loop: false, startVolume: 0.4, volume: 0.8, fadeIn: 1000, delay: 300 },
      { instant: false },
    );
    expect(created).toHaveLength(0);
    vi.advanceTimersByTime(300);
    expect(created).toHaveLength(1);
    expect(created[0]!.volume).toBeCloseTo(0.4);
    vi.advanceTimersByTime(1100);
    expect(created[0]!.volume).toBeCloseTo(0.8);

    player.apply(
      { kind: "play", channel: "se:1", storage: "se_instant", loop: true, startVolume: 0.6, volume: 0.1, fadeIn: 4000 },
      { instant: true },
    );
    expect(created[1]!.volume).toBeCloseTo(0.1);
  });

  it("mode instant : pas de fondu, SE non bouclés ignorés", () => {
    player.apply(play("se:0", "a", false), { instant: true });
    expect(created).toHaveLength(0);
    player.apply(play("bgm", "m01", true, 1, 1000), { instant: true });
    expect(created[0]!.volume).toBe(1);
    player.apply({ kind: "fade", channel: "bgm", volume: 0.2, time: 5000 }, { instant: true });
    expect(created[0]!.volume).toBeCloseTo(0.2);
    player.apply({ kind: "stop", channel: "bgm", fadeOut: 1000 }, { instant: true });
    expect(created[0]!.paused).toBe(true);
  });

  it("waitFor résout si canal vide ou en boucle", async () => {
    await player.waitFor("se:3", live);
    player.apply(play("se:0", "a", true), { instant: false });
    await player.waitFor("se:0", live);
  });

  it("waitFor attend la fin d'un son non bouclé", async () => {
    player.apply(play("se:0", "a", false), { instant: false });
    let done = false;
    const p = player.waitFor("se:0", live).then(() => (done = true));
    await Promise.resolve();
    expect(done).toBe(false);
    created[0]!.emit("ended");
    await p;
    expect(done).toBe(true);
  });

  it("waitFor résout sur abort", async () => {
    player.apply(play("voice", "v", false), { instant: false });
    const ctrl = new AbortController();
    const p = player.waitFor("voice", ctrl.signal);
    ctrl.abort();
    await p;
  });

  it("restore remplace l'état par les boucles du snapshot", () => {
    player.apply(play("se:0", "old", true), { instant: false });
    player.restore({ loops: [{ channel: "bgm", storage: "m01", volume: 0.7 }, { channel: "se:1", storage: "rain", volume: 1 }] });
    expect(created[0]!.paused).toBe(true);
    expect(created[1]!.volume).toBeCloseTo(0.7);
    expect(created[2]!.src).toBe("/assets/se/rain.ogg");
    expect(created[2]!.loop).toBe(true);
  });

  it("setSettings met à jour les volumes et le mute", () => {
    player.apply(play("bgm", "m01", true, 0.5), { instant: false });
    player.setSettings(settings({ master: 0.5 }));
    expect(created[0]!.volume).toBeCloseTo(0.25);
    player.setSettings(settings({ muted: true }));
    expect(created[0]!.volume).toBe(0);
  });

  it("suspend/resume met en pause puis relance", () => {
    player.apply(play("bgm", "m01", true), { instant: false });
    player.suspend();
    expect(created[0]!.paused).toBe(true);
    player.resume();
    expect(created[0]!.paused).toBe(false);
  });

  it("réessaie aussi après une exception synchrone de play", async () => {
    const audio = new FakeAudio("test");
    const start = vi.spyOn(audio, "play").mockImplementationOnce(() => {
      throw new DOMException("geste requis", "NotAllowedError");
    });
    const engine = new WebAudioPlayer({ resolver: createAssetResolver() }, () => audio);
    engine.apply(play("bgm", "m01", true), { instant: false });
    await engine.unlock();
    expect(start).toHaveBeenCalledTimes(2);
    engine.dispose();
  });

  it("unlock relance les lectures bloquées par l'autoplay", async () => {
    const blockedFactory = new WebAudioPlayer({ resolver: createAssetResolver() }, (url) => {
      const a = new FakeAudio(url);
      a.rejectPlay = true;
      created.push(a);
      return a;
    });
    blockedFactory.apply(play("bgm", "m01", true), { instant: false });
    await Promise.resolve();
    created[0]!.rejectPlay = false;
    await blockedFactory.unlock();
    expect(created[0]!.paused).toBe(false);
    expect(created[0]!.playCalls).toBe(2);
  });

  it("stopAll et dispose arrêtent tout", () => {
    player.apply(play("bgm", "m01", true), { instant: false });
    player.apply(play("se:0", "a", true), { instant: false });
    player.stopAll();
    expect(created.every((a) => a.paused)).toBe(true);
    player.dispose();
    player.apply(play("bgm", "m02", true), { instant: false });
    expect(created).toHaveLength(2);
  });

  it("retarde la lecture avec delay", () => {
    player.apply({ kind: "play", channel: "se:0", storage: "a", loop: false, volume: 1, delay: 500 }, { instant: false });
    expect(created).toHaveLength(0);
    vi.advanceTimersByTime(499);
    expect(created).toHaveLength(0);
    vi.advanceTimersByTime(2);
    expect(created).toHaveLength(1);
    expect(created[0]!.paused).toBe(false);
  });

  it("annule le delay si un autre play arrive sur le même canal", () => {
    player.apply({ kind: "play", channel: "se:0", storage: "a", loop: false, volume: 1, delay: 500 }, { instant: false });
    player.apply({ kind: "play", channel: "se:0", storage: "b", loop: false, volume: 1, delay: 100 }, { instant: false });
    vi.advanceTimersByTime(500);
    expect(created).toHaveLength(1);
    expect(created[0]!.src).toBe("/assets/se/b.ogg");
  });

  it("@sestop sans storage (allSe) annule les SE différés pas encore démarrés", () => {
    player.apply({ kind: "play", channel: "se:0", storage: "a", loop: false, volume: 1, delay: 500 }, { instant: false });
    player.apply({ kind: "play", channel: "se:1", storage: "b", loop: true, volume: 1, delay: 800 }, { instant: false });
    player.apply({ kind: "stop", channel: "allSe" }, { instant: false });
    vi.advanceTimersByTime(2000);
    expect(created).toHaveLength(0);
  });

  it("@sestop allSe ne touche pas au délai d'un BGM", () => {
    player.apply({ kind: "play", channel: "bgm", storage: "m01", loop: true, volume: 1, delay: 300 }, { instant: false });
    player.apply({ kind: "stop", channel: "allSe" }, { instant: false });
    vi.advanceTimersByTime(400);
    expect(created).toHaveLength(1);
  });

  it("joue les événements audio des fixtures sans erreur", () => {
    for (const step of fixtures) {
      for (const ev of step.events) {
        if (ev.kind === "audio") player.apply((ev as unknown as { event: AudioEvent }).event, { instant: false });
      }
    }
    vi.advanceTimersByTime(3000);
    expect(created.length).toBeGreaterThan(0);
  });

  it("retour d'une ligne : la même musique continue, seules les ambiances changent", () => {
    player.apply(play("bgm", "m02", true), { instant: false });
    player.apply(play("se:1", "rain", true), { instant: false });
    player.apply(play("se:2", "wind", true), { instant: false });
    const [bgm, rain, wind] = created;

    player.restore(
      { loops: [{ channel: "bgm", storage: "m02", volume: 1 }, { channel: "se:1", storage: "rain", volume: 1 }] },
      { keepPlaying: true },
    );

    expect(created).toHaveLength(3);
    expect(bgm!.paused).toBe(false);
    expect(bgm!.playCalls).toBe(1);
    expect(rain!.paused).toBe(false);
    expect(rain!.playCalls).toBe(1);
    expect(wind!.paused).toBe(true);
  });

  it("retour d'une ligne : la musique suit le point s'il avait une autre piste ou aucune", () => {
    player.apply(play("bgm", "m02", true), { instant: false });
    player.restore({ loops: [{ channel: "bgm", storage: "m01", volume: 1 }] }, { keepPlaying: true });
    expect(created).toHaveLength(2);
    expect(created[0]!.paused).toBe(true);
    expect(created[1]!.paused).toBe(false);

    player.restore({ loops: [] }, { keepPlaying: true });
    expect(created[1]!.paused).toBe(true);
  });

  it("retour d'une ligne : une musique en fondu de sortie ou en pause reprend sans redémarrer", () => {
    player.apply(play("bgm", "m01", true), { instant: false });
    const point = { loops: [{ channel: "bgm" as const, storage: "m01", volume: 0.8 }] };
    for (const event of [
      { kind: "stop", channel: "bgm", fadeOut: 1000 },
      { kind: "pause", channel: "bgm", fadeOut: 1000 },
    ] as const) {
      player.apply(event, { instant: false });
      vi.advanceTimersByTime(500);
      player.restore(point, { keepPlaying: true });
      vi.advanceTimersByTime(2000);
      expect(created).toHaveLength(1);
      expect(created[0]!.paused).toBe(false);
      expect(created[0]!.volume).toBeCloseTo(0.8);
    }
  });

  it("retour d'une ligne : relance la musique du point si plus rien ne joue", () => {
    player.restore({ loops: [{ channel: "bgm", storage: "m01", volume: 1 }] }, { keepPlaying: true });
    expect(created).toHaveLength(1);
    expect(created[0]!.paused).toBe(false);
  });

  describe("audio absent (#143)", () => {
    it("un seul avertissement par asset, même rejoué ou en erreur plusieurs fois", () => {
      const warnings: string[] = [];
      const resolver = createAssetResolver({
        manifest: { version: 1, generatedAt: "", images: {}, audio: {}, scenarios: {} },
        onMissing: (kind, key) => warnings.push(`${kind}:${key}`),
      });
      const p = new WebAudioPlayer({ resolver }, (url) => {
        const a = new FakeAudio(url);
        created.push(a);
        return a;
      });
      for (let i = 0; i < 5; i++) {
        p.apply(play("se:0", "se01", false), { instant: false });
        created[created.length - 1]!.emit("error");
      }
      p.apply(play("se:0", "se02", false), { instant: false });
      created[created.length - 1]!.emit("error");
      expect(warnings).toEqual(["audio:se01", "audio:se02"]);
    });

    it("voix non installées : aucune requête, un seul avertissement, canal libéré", () => {
      const warnings: string[] = [];
      const ended: string[] = [];
      const resolver = createAssetResolver({
        manifest: { version: 1, generatedAt: "", images: {}, audio: {}, scenarios: {} },
        onMissing: (kind, key) => warnings.push(`${kind}:${key}`),
      });
      const before = created.length;
      const p = new WebAudioPlayer({ resolver }, (url) => {
        const a = new FakeAudio(url);
        created.push(a);
        return a;
      });
      p.onChannelEnded((channel) => ended.push(channel));
      p.apply(play("voice", "a10_1_0_0001", false), { instant: false });
      p.apply(play("voice", "a10_1_0_0002", false), { instant: false });
      expect(created).toHaveLength(before);
      expect(warnings).toEqual(["audio:voix (non installées)"]);
      expect(ended).toEqual(["voice", "voice"]);
    });

    it("voix installée : lue depuis son dossier ; une voix isolée absente est nommée", () => {
      const warnings: string[] = [];
      const resolver = createAssetResolver({
        manifest: { version: 1, generatedAt: "", images: {}, audio: {}, scenarios: {} },
        voices: new Map([["a10_1_0_0001", "voice/a10_1_0_0001.opus"]]),
        onMissing: (kind, key) => warnings.push(`${kind}:${key}`),
      });
      const p = new WebAudioPlayer({ resolver }, (url) => {
        const a = new FakeAudio(url);
        created.push(a);
        return a;
      });
      p.apply(play("voice", "a10_1_0_0001", false), { instant: false });
      expect(created.at(-1)!.src).toContain("/assets/voice/a10_1_0_0001.opus");
      p.apply(play("voice", "a10_1_0_0002", false), { instant: false });
      expect(warnings).toEqual(["audio:a10_1_0_0002"]);
    });
  });

  describe("pause et reprise scriptées (@playpause / @playresume)", () => {
    it("fond vers le silence puis suspend la lecture", () => {
      player.apply(play("bgm", "m01", true, 1), { instant: false });
      player.apply({ kind: "pause", channel: "bgm", fadeOut: 1000 }, { instant: false });
      vi.advanceTimersByTime(500);
      expect(created[0]!.volume).toBeLessThan(1);
      expect(created[0]!.paused).toBe(false); // le fondu n'est pas terminé
      vi.advanceTimersByTime(600);
      expect(created[0]!.volume).toBe(0);
      expect(created[0]!.paused).toBe(true);
    });

    it("sans durée, la pause est immédiate", () => {
      player.apply(play("bgm", "m01", true, 1), { instant: false });
      player.apply({ kind: "pause", channel: "bgm" }, { instant: false });
      expect(created[0]!.paused).toBe(true);
    });

    it("la reprise relance la même piste avec un fondu d'entrée, sans la recréer", () => {
      player.apply(play("bgm", "m01", true, 1), { instant: false });
      player.apply({ kind: "pause", channel: "bgm", fadeOut: 100 }, { instant: false });
      vi.advanceTimersByTime(200);
      player.apply({ kind: "resume", channel: "bgm", volume: 0.8, fadeIn: 1000 }, { instant: false });
      expect(created).toHaveLength(1);
      expect(created[0]!.paused).toBe(false);
      expect(created[0]!.volume).toBeLessThan(0.8);
      vi.advanceTimersByTime(1100);
      expect(created[0]!.volume).toBeCloseTo(0.8);
    });

    it("une reprise pendant le fondu de pause annule la suspension", () => {
      player.apply(play("bgm", "m01", true, 1), { instant: false });
      player.apply({ kind: "pause", channel: "bgm", fadeOut: 1000 }, { instant: false });
      vi.advanceTimersByTime(300);
      player.apply({ kind: "resume", channel: "bgm", volume: 1, fadeIn: 200 }, { instant: false });
      vi.advanceTimersByTime(2000);
      expect(created[0]!.paused).toBe(false);
    });

    it("la reprise de l'onglet ne relance pas une piste mise en pause par le script", () => {
      player.apply(play("bgm", "m01", true, 1), { instant: false });
      player.apply({ kind: "pause", channel: "bgm" }, { instant: false });
      player.suspend();
      player.resume();
      expect(created[0]!.paused).toBe(true);
    });

    it("rejouer la même piste pendant la pause la relance", () => {
      player.apply(play("bgm", "m01", true, 1), { instant: false });
      player.apply({ kind: "pause", channel: "bgm" }, { instant: false });
      player.apply(play("bgm", "m01", true, 1), { instant: false });
      expect(created).toHaveLength(1);
      expect(created[0]!.paused).toBe(false);
    });

    it("une pause ou une reprise sans piste est sans effet", () => {
      expect(() => {
        player.apply({ kind: "pause", channel: "bgm", fadeOut: 100 }, { instant: false });
        player.apply({ kind: "resume", channel: "bgm", volume: 1 }, { instant: false });
      }).not.toThrow();
      expect(created).toHaveLength(0);
    });

    it("en mode instantané, pause et reprise s'appliquent sans fondu", () => {
      player.apply(play("bgm", "m01", true, 1), { instant: true });
      player.apply({ kind: "pause", channel: "bgm", fadeOut: 5000 }, { instant: true });
      expect(created[0]!.paused).toBe(true);
      player.apply({ kind: "resume", channel: "bgm", volume: 0.5, fadeIn: 5000 }, { instant: true });
      expect(created[0]!.paused).toBe(false);
      expect(created[0]!.volume).toBeCloseTo(0.5);
    });
  });
});

describe("WebAudioPlayer — waitForFade (@wb, #285)", () => {
  const fadeOut = (channel: "bgm", time: number): AudioEvent => ({
    kind: "stop",
    channel,
    fadeOut: time,
  });

  it("résout immédiatement sans fondu en cours", async () => {
    await player.waitForFade("bgm", live);
    player.apply(play("bgm", "m01", true), { instant: false });
    await player.waitForFade("bgm", live);
  });

  it("attend la fin d'un fondu de sortie", async () => {
    player.apply(play("bgm", "m01", true), { instant: false });
    player.apply(fadeOut("bgm", 1000), { instant: false });
    let done = false;
    const p = player.waitForFade("bgm", live).then(() => (done = true));
    await Promise.resolve();
    expect(done).toBe(false);
    // + une étape de fondu (16 ms) : la résolution se fait au tick qui atteint la cible.
    await vi.advanceTimersByTimeAsync(1050);
    await p;
    expect(done).toBe(true);
  });

  it("attend la fin d'un fondu de volume (@fadebgm)", async () => {
    player.apply(play("bgm", "m01", true), { instant: false });
    player.apply({ kind: "fade", channel: "bgm", volume: 0.2, time: 500 }, { instant: false });
    let done = false;
    const p = player.waitForFade("bgm", live).then(() => (done = true));
    await Promise.resolve();
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(550);
    await p;
    expect(done).toBe(true);
  });

  it("résout sur abort", async () => {
    player.apply(play("bgm", "m01", true), { instant: false });
    player.apply(fadeOut("bgm", 5000), { instant: false });
    const ctrl = new AbortController();
    const p = player.waitForFade("bgm", ctrl.signal);
    ctrl.abort();
    await p;
  });
});


describe("préchargement audio dédupliqué (#394)", () => {
  it("réutilise l'élément préchargé par le lookahead (une seule URL/média)", () => {
    const preloaded = new FakeAudio("/assets/se/se01.ogg");
    const cache = new Map<string, FakeAudio>([["/assets/se/se01.ogg", preloaded]]);
    const created: FakeAudio[] = [];
    const audio = new WebAudioPlayer({ resolver: createAssetResolver(), audioPreloads: cache as never }, (url) => {
      const el = new FakeAudio(url);
      created.push(el);
      return el;
    });
    audio.apply(play("se:0", "se01", false), { instant: false });
    expect(created).toHaveLength(0);
    expect(preloaded.playCalls).toBe(1);
    expect(cache.size).toBe(0); // l'élément préchargé est réclamé par la lecture
    audio.dispose();
  });

  it("politique preload : auto ≤ 300 Ko, metadata au-dessus, BGM streaming", () => {
    expect(audioPreloadPolicy("se", 100 * 1024, "se01")).toBe("auto");
    expect(audioPreloadPolicy("se", AUDIO_PRELOAD_AUTO_MAX_BYTES, "se01")).toBe("auto");
    expect(audioPreloadPolicy("se", AUDIO_PRELOAD_AUTO_MAX_BYTES + 1, "se01.wav")).toBe("metadata");
    expect(audioPreloadPolicy("se", null, "se13010.wav")).toBe("metadata");
    expect(audioPreloadPolicy("se", null, "se01.ogg")).toBe("auto");
    expect(audioPreloadPolicy("bgm", 5 * 1024 * 1024, "m19")).toBe("metadata");
  });
});
