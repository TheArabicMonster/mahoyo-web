/**
 * Recherche dans le manifest avec repli sur la clé « repliée » (#153).
 * Les noms ci-dessous sont inventés.
 */
import { describe, it, expect } from "vitest";
import { foldKey, listAudio, listImages, lookupAudio, lookupImage, lookupImageThumb, type AssetManifest } from "@/core/asset-manifest.js";
import { createAssetResolver } from "@/core/asset-resolver.js";
import { storageKey } from "@/core/storage-key.js";

const entry = (url: string) => ({ url, source: url, kind: "image" as const });

const manifest: AssetManifest = {
  version: 1,
  generatedAt: "2026-01-01T00:00:00Z",
  images: {
    // Fichier dont le nom contient une lettre pleine chasse, référencé en ASCII par un script.
    "im99ｌ série test": entry("image/a.png"),
    "im98lettre ascii": entry("image/b.png"),
    // Clé générée avant que storageKey ne retire l'espace avant l'extension.
    "bg99décor test-(nuit) ": { url: "bg/c.png", source: "bg/c.png", kind: "bg" },
    "normale": entry("image/d.png"),
  },
  audio: {
    "voix test ": { url: "bgm/e.ogg", source: "bgm/e.ogg", kind: "bgm" },
  },
  scenarios: {},
};

describe("foldKey", () => {
  it("replie la pleine chasse, les espaces de bordure et la casse", () => {
    expect(foldKey("ＩＭ１ｌ  ")).toBe("im1l");
    expect(foldKey("a（b）")).toBe("a(b)");
  });
});

describe("lookupImage / lookupAudio — repli sur la clé repliée", () => {
  it("trouve la clé exacte sans passer par le repli", () => {
    expect(lookupImage(manifest, "normale")).toBe("image/d.png");
  });

  it("référence ASCII, fichier pleine chasse", () => {
    expect(lookupImage(manifest, storageKey("im99l série test"))).toBe("image/a.png");
  });

  it("référence pleine chasse, fichier ASCII", () => {
    expect(lookupImage(manifest, storageKey("im98ｌettre ascii"))).toBe("image/b.png");
  });

  it("clé de manifest avec espace final, référence sans espace", () => {
    expect(lookupImage(manifest, storageKey("bg99décor test-(nuit)"))).toBe("bg/c.png");
  });

  it("s'applique aussi à l'audio", () => {
    expect(lookupAudio(manifest, "voix test")).toBe("bgm/e.ogg");
  });

  it("une vraie absence reste une absence", () => {
    expect(lookupImage(manifest, "im99-inconnue")).toBeNull();
    expect(lookupImage(manifest, "constructor")).toBeNull();
    expect(lookupAudio(manifest, "")).toBeNull();
    expect(lookupImage(undefined, "normale")).toBeNull();
  });
});

describe("lookupImage — replis structurels Remaster → PC 2012", () => {
  const remasterManifest: AssetManifest = {
    version: 1,
    generatedAt: "2026-01-01T00:00:00Z",
    images: {
      "im14test": entry("image/im14test.webp"),
      "bg01ltest-(nuit)": { url: "bg/bg01ltest.webp", source: "bg/bg01ltest.tlg", kind: "bg" },
      "imconte_a": entry("image/imconte_a.webp"),
      "perso01a(近)": entry("image/perso01a_near.webp"),
      "perso01a(全)": entry("image/perso01a_full.webp"),
      "perso02(全)": entry("image/perso02_full.webp"),
      "perso03c(大)": entry("image/perso03c_large.webp"),
      "im11oiseau01b": entry("image/im11oiseau01b.webp"),
      "ev05(obj)a2": entry("image/ev05_a2.webp"),
      "im14exact": entry("image/im14exact.webp"),
      "im14lexact": entry("image/im14lexact.webp"),
    },
    audio: {},
    scenarios: {},
  };

  it("bascule le préfixe imNNl ↔ imNN et bgNN ↔ bgNNl", () => {
    expect(lookupImage(remasterManifest, "im14ltest")).toBe("image/im14test.webp");
    expect(lookupImage(remasterManifest, "bg01test-(nuit)")).toBe("bg/bg01ltest.webp");
  });

  it("privilégie toujours la correspondance exacte sur le repli", () => {
    expect(lookupImage(remasterManifest, "im14exact")).toBe("image/im14exact.webp");
    expect(lookupImage(remasterManifest, "im14lexact")).toBe("image/im14lexact.webp");
  });

  it("résout le suffixe 02 des illustrations Remaster", () => {
    expect(lookupImage(remasterManifest, "imconte_02a")).toBe("image/imconte_a.webp");
    expect(lookupImage(remasterManifest, "im11oiseau02")).toBe("image/im11oiseau01b.webp");
    expect(lookupImage(remasterManifest, "ev05(obj)a1")).toBe("image/ev05_a2.webp");
  });

  it("retire ou permute la lettre de sous-pose avant le cadrage et replie sur un plan voisin", () => {
    expect(lookupImage(remasterManifest, "perso02b(全)")).toBe("image/perso02_full.webp");
    expect(lookupImage(remasterManifest, "perso03b(大)")).toBe("image/perso03c_large.webp");
    expect(lookupImage(remasterManifest, "perso01a(中)")).toBe("image/perso01a_near.webp");
    expect(lookupImage(remasterManifest, "perso01a(遠)")).toBe("image/perso01a_full.webp");
    expect(lookupImage(remasterManifest, "perso02b(遠)")).toBe("image/perso02_full.webp");
  });
});

describe("AssetResolver — noms qui diffèrent du fichier", () => {
  it("résout l'image au lieu de la signaler absente", () => {
    const missing: string[] = [];
    const resolver = createAssetResolver({ manifest, onMissing: (_k, n) => missing.push(n) });
    expect(resolver.image("im98ｌettre ascii")).toBe("/assets/image/b.png");
    expect(resolver.background("bg99décor test-(nuit)")).toBe("/assets/bg/c.png");
    expect(resolver.bgm("voix test")).toBe("/assets/bgm/e.ogg");
    expect(missing).toEqual([]);
  });

  it("signale toujours une image réellement absente", () => {
    const missing: string[] = [];
    const resolver = createAssetResolver({ manifest, onMissing: (_k, n) => missing.push(n) });
    resolver.image("im99-inconnue");
    expect(missing).toEqual(["im99-inconnue"]);
  });
});

describe("listImages — galerie CG (HUD-15, #208)", () => {
  it("aplatit les images du manifeste avec clé, URL, kind et source, triées par clé", () => {
    const listed = listImages(manifest);
    expect(listed.map((image) => image.key)).toEqual([
      "bg99décor test-(nuit) ",
      "im98lettre ascii",
      "im99ｌ série test",
      "normale",
    ]);
    expect(listed.find((image) => image.key === "normale")).toEqual({
      key: "normale",
      url: "image/d.png",
      kind: "image",
      source: "image/d.png",
    });
  });

  it("sans manifeste : liste vide", () => {
    expect(listImages(undefined)).toEqual([]);
  });
});

describe("listAudio — galerie sonore (HUD-16, #209)", () => {
  it("aplatit les sons du manifeste, triés par clé, avec les métadonnées utilisateur éventuelles", () => {
    const withMetadata: AssetManifest = {
      version: 1,
      generatedAt: "2026-01-01T00:00:00Z",
      images: {},
      audio: {
        bgm02: { url: "bgm/b.webp", source: "bgm/b.ogg", kind: "bgm" },
        bgm01: { url: "bgm/a.webp", source: "bgm/a.ogg", kind: "bgm", title: "Titre utilisateur", composer: "Compositeur" },
        se01: { url: "se/s.ogg", source: "sound/s.wav", kind: "se" },
      },
      scenarios: {},
    };
    expect(listAudio(withMetadata)).toEqual([
      { key: "bgm01", url: "bgm/a.webp", kind: "bgm", source: "bgm/a.ogg", title: "Titre utilisateur", composer: "Compositeur" },
      { key: "bgm02", url: "bgm/b.webp", kind: "bgm", source: "bgm/b.ogg" },
      { key: "se01", url: "se/s.ogg", kind: "se", source: "sound/s.wav" },
    ]);
  });

  it("sans manifeste : liste vide", () => {
    expect(listAudio(undefined)).toEqual([]);
  });
});

describe("lookupImageThumb & resolver.thumbnail — miniatures légères", () => {
  it("renvoie entry.thumb si présent, sinon repli sur uiImage", () => {
    const m: AssetManifest = {
      version: 1,
      generatedAt: "2026-01-01T00:00:00Z",
      images: {
        bg01: { url: "bg/bg01.webp", source: "bg/bg01.tlg", kind: "bg", thumb: "thumbs/abc123.webp" },
        bg02: { url: "bg/bg02.webp", source: "bg/bg02.tlg", kind: "bg" },
      },
      audio: {},
      scenarios: {},
    };
    expect(lookupImageThumb(m, "bg01")).toBe("thumbs/abc123.webp");
    expect(lookupImageThumb(m, "BG01")).toBe("thumbs/abc123.webp");
    expect(lookupImageThumb(m, "bg02")).toBeNull();
    const resolver = createAssetResolver({ baseUrl: "/assets", manifest: m });
    expect(resolver.thumbnail?.("bg01")).toBe("/assets/thumbs/abc123.webp");
    expect(resolver.thumbnail?.("bg02")).toBe("/assets/bg/bg02.webp");
    expect(resolver.thumbnail?.("absent")).toBeNull();
  });
});
