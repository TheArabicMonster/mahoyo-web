import { createFakeStorage } from "../../fixtures/storage.js";
import { describe, it, expect, vi } from "vitest";
import {
  DEFAULT_SETTINGS,
  createLocalSettingsStore,
  createMemorySettingsStore,
  mergeSettings,
  normalizeSeenCg,
} from "@/player/settings-store.js";

describe("mergeSettings", () => {
  it("conserve la langue par défaut", () => {
    const merged = mergeSettings(DEFAULT_SETTINGS, {});
    expect(merged.language).toBe("fr");
  });

  it("accepte fr", () => {
    const merged = mergeSettings(DEFAULT_SETTINGS, { language: "fr" });
    expect(merged.language).toBe("fr");
  });

  it("accepte en", () => {
    const merged = mergeSettings(DEFAULT_SETTINGS, { language: "en" });
    expect(merged.language).toBe("en");
  });

  it("garde la langue de base si la langue est inconnue", () => {
    const merged = mergeSettings(DEFAULT_SETTINGS, { language: "de" as never });
    expect(merged.language).toBe("fr");
  });

  it("garde la langue par défaut si la langue est invalide dans le store", () => {
    const stored = { ...DEFAULT_SETTINGS, language: "xx" as never };
    const merged = mergeSettings(DEFAULT_SETTINGS, stored);
    expect(merged.language).toBe("fr");
  });

  it("migre les anciens réglages textSpeed/autoDelay (#177)", () => {
    const legacy = {
      display: { textSpeed: 40, autoDelay: 500, fontScale: 1, textboxOpacity: 0.8 },
      audio: { master: 1, bgm: 0.8, se: 0.8, voice: 1, muted: false },
      skipUnread: false,
      language: "fr",
    } as never;
    const merged = mergeSettings(DEFAULT_SETTINGS, legacy);
    expect(merged.display.textSpeedUnread).toBe(40);
    expect(merged.display.textSpeedRead).toBe(30);
    expect(merged.display.autoPageDelay).toBe(500);
    expect(merged.display.autoLineDelay).toBe(500);
    expect(merged.audio.system).toBe(DEFAULT_SETTINGS.audio.system);
    expect(merged.audio.bgmMuted).toBe(false);
    expect(merged.display.fullscreenMode).toBe("fit");
  });

  describe("réduction des animations (#99)", () => {
    it("est désactivée par défaut", () => {
      expect(DEFAULT_SETTINGS.display.reduceMotion).toBe(false);
      expect(mergeSettings(DEFAULT_SETTINGS, {}).display.reduceMotion).toBe(false);
    });

    it("s'active et se désactive par patch", () => {
      const on = mergeSettings(DEFAULT_SETTINGS, { display: { reduceMotion: true } as never });
      expect(on.display.reduceMotion).toBe(true);
      expect(mergeSettings(on, { display: { reduceMotion: false } as never }).display.reduceMotion).toBe(false);
    });

    it("normalise une valeur persistée non booléenne en false", () => {
      const corrupted = { display: { reduceMotion: "true" } } as never;
      expect(mergeSettings(DEFAULT_SETTINGS, corrupted).display.reduceMotion).toBe(false);
    });
  });

  it("fusionne les raccourcis action par action", () => {
    const merged = mergeSettings(DEFAULT_SETTINGS, {
      shortcuts: { saveMenu: ["x"] } as never,
    });
    expect(merged.shortcuts.saveMenu).toEqual(["x"]);
    expect(merged.shortcuts.loadMenu).toEqual(DEFAULT_SETTINGS.shortcuts.loadMenu);
  });
});

describe("progression CG vue (HUD-15, #208)", () => {
  it("persiste et relit l'ensemble des clés de CG vues", async () => {
    const storage = createFakeStorage();
    const store = createLocalSettingsStore(storage, "test.");
    await store.saveSeenCg(new Set(["cg01", "bg_a"]));
    expect(JSON.parse(storage.getItem("test.cg")!)).toEqual(["cg01", "bg_a"]);
    expect(await createLocalSettingsStore(storage, "test.").loadSeenCg()).toEqual(new Set(["cg01", "bg_a"]));
  });

  it("ignore une donnée corrompue, non-tableau ou non textuelle", async () => {
    const storage = createFakeStorage();
    const store = createLocalSettingsStore(storage, "test.");
    storage.setItem("test.cg", "{oops");
    expect(await store.loadSeenCg()).toEqual(new Set());
    storage.setItem("test.cg", JSON.stringify({ cg01: true }));
    expect(await store.loadSeenCg()).toEqual(new Set());
    storage.setItem("test.cg", JSON.stringify([1, null, "", "  ", "cg01", "cg01"]));
    expect(await store.loadSeenCg()).toEqual(new Set(["cg01"]));
  });

  it("normalise une valeur inconnue sans lever", () => {
    expect(normalizeSeenCg(undefined)).toEqual(new Set());
    expect(normalizeSeenCg("cg01")).toEqual(new Set());
    expect(normalizeSeenCg(["a", 3, "b"])).toEqual(new Set(["a", "b"]));
  });

  it("store en mémoire : copie défensive (l'ensemble rendu n'est pas modifiable de l'extérieur)", async () => {
    const store = createMemorySettingsStore();
    await store.saveSeenCg(new Set(["cg01"]));
    const loaded = await store.loadSeenCg();
    loaded.add("cg02");
    expect(await store.loadSeenCg()).toEqual(new Set(["cg01"]));
  });
});

it("conserve les réglages pour la session sans localStorage", async () => {
  vi.stubGlobal("localStorage", undefined);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const store = createLocalSettingsStore();
    await store.saveRead(new Set(["demo"]));
    expect(await store.loadRead()).toEqual(new Set(["demo"]));
    expect(warn).toHaveBeenCalledOnce();
  } finally {
    warn.mockRestore();
    vi.unstubAllGlobals();
  }
});
