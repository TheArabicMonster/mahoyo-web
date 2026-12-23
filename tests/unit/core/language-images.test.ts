import { describe, expect, it } from "vitest";
import { createAssetResolver } from "@/core/asset-resolver.js";
import { parseLanguageImages } from "@/core/language-images.js";
import { parseVoiceIndex } from "@/core/voice-index.js";
import type { AssetManifest } from "@/core/asset-manifest.js";

const image = (url: string) => ({ url, source: url, kind: "image" as const });
const manifest: AssetManifest = {
  version: 1,
  generatedAt: "",
  images: { titre: image("bg/titre.webp"), "pose02(近)": image("image/pose02(近).webp") },
  audio: {},
  scenarios: {},
};
const fr = parseLanguageImages({
  version: 1,
  language: "fr",
  images: {
    titre: { url: "lang/fr/image/titre.webp", width: 10, height: 20, replaces: true },
    "pose02b(近)": { url: "lang/fr/image/pose02b(近).webp", width: 30, height: 40 },
  },
})!;

describe("images de langue", () => {
  it("image ajoutée : prime sur la pose voisine, dans toutes les langues", () => {
    expect(createAssetResolver({ manifest }).image("pose02b(近)")).toBe("/assets/image/pose02(近).webp");
    const resolver = createAssetResolver({ manifest, languageImages: [fr] });
    expect(resolver.image("Pose02b(近)|c")).toBe("/assets/lang/fr/image/pose02b(近).webp");
    expect(resolver.imageSize!("pose02b(近)")).toEqual({ width: 30, height: 40 });
    expect(resolver.image("pose02(近)")).toBe("/assets/image/pose02(近).webp");
  });

  it("variante traduite : seulement dans sa langue", () => {
    const resolver = createAssetResolver({ manifest, languageImages: [fr] });
    expect(resolver.background("titre")).toBe("/assets/bg/titre.webp");
    expect(resolver.imageSize!("titre")).toBeNull();
    resolver.setLanguage!("fr");
    expect(resolver.background("titre")).toBe("/assets/lang/fr/image/titre.webp");
    expect(resolver.imageSize!("titre")).toEqual({ width: 10, height: 20 });
    resolver.setLanguage!("ja");
    expect(resolver.background("titre")).toBe("/assets/bg/titre.webp");
  });

  it("rejette un index mal formé et ignore les entrées incomplètes", () => {
    expect(parseLanguageImages(null)).toBeNull();
    expect(parseLanguageImages({ version: 2, language: "fr", images: {} })).toBeNull();
    expect(parseLanguageImages({ version: 1, language: "fr", images: { a: { url: "x" } } })!.images).toEqual({});
  });
});

describe("index des voix", () => {
  it("résout les voix installées et signale leur présence", () => {
    const voices = parseVoiceIndex({ version: 1, files: ["a10_1_0_0000.opus", "../x.opus", 3] });
    const resolver = createAssetResolver({ manifest, voices });
    expect(resolver.hasVoices!()).toBe(true);
    expect(resolver.hasAudio("A10_1_0_0000.opus")).toBe(true);
    expect(resolver.se("A10_1_0_0000.opus")).toBe("/assets/voice/a10_1_0_0000.opus");
    expect(resolver.hasAudio("a10_1_0_0001")).toBe(false);
    expect(voices!.size).toBe(1);
  });

  it("sans index : aucune voix", () => {
    expect(parseVoiceIndex("<!doctype html>")).toBeNull();
    expect(createAssetResolver({ manifest, voices: null }).hasVoices!()).toBe(false);
  });
});
