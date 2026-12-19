import { describe, it, expect } from "vitest";
import { buildSpriteMeta, parseKagTags, readTlgTagsBytes } from "../../../tools/sprite-meta-lib.js";

/** Construit un faux TLG0.0 (image interne factice) suivi d'une section `tags`, éventuellement chiffré. */
function fakeTlg(tags: string, headerKey = 0, tagsKey = headerKey): Uint8Array {
  const enc = (s: string): number[] => [...Buffer.from(s, "latin1")];
  const inner = enc("TLG5.0\0raw\x1a").concat([4, 1, 0, 0, 0, 1, 0, 0, 0]);
  const header = enc("TLG0.0\0sds\x1a").concat([inner.length & 0xff, 0, 0, 0]);
  const body = [...Buffer.from(tags, "latin1")];
  const len = body.length;
  const chunk = enc("tags").concat([len & 0xff, (len >> 8) & 0xff, 0, 0], body);
  const head = [...header, ...inner].map((b) => b ^ headerKey);
  return Uint8Array.from([...head, ...chunk.map((b) => b ^ tagsKey)]);
}

const BASE_TAGS = "15:verticalCorrect=3:-84,13:centerCorrect=3:-56,8:monoList=6:a@b@c2,";

describe("readTlgTagsBytes", () => {
  it("lit les tags d'un TLG en clair", () => {
    const bytes = readTlgTagsBytes(fakeTlg(BASE_TAGS));
    expect(bytes && Buffer.from(bytes).toString("latin1")).toBe(BASE_TAGS);
  });

  it("déchiffre un TLG chiffré par XOR, avec une clé différente pour la section tags", () => {
    const bytes = readTlgTagsBytes(fakeTlg(BASE_TAGS, 0x74, 0xfa));
    expect(bytes && Buffer.from(bytes).toString("latin1")).toBe(BASE_TAGS);
  });

  it("retrouve la section quand un octet de la taille de l'en-tête est altéré", () => {
    const buf = fakeTlg(BASE_TAGS, 0x74, 0xfa);
    buf[11] = buf[11]! ^ 0x55;
    const bytes = readTlgTagsBytes(buf);
    expect(bytes && Buffer.from(bytes).toString("latin1")).toBe(BASE_TAGS);
  });

  it("retourne null hors conteneur TLG0.0", () => {
    expect(readTlgTagsBytes(Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]))).toBeNull();
  });
});

describe("parseKagTags", () => {
  it("analyse les paires longueur:nom=longueur:valeur (longueurs en octets)", () => {
    expect(parseKagTags(Buffer.from(BASE_TAGS, "latin1"))).toEqual({
      verticalCorrect: "-84",
      centerCorrect: "-56",
      monoList: "a@b@c2",
    });
  });

  it("compte les longueurs en octets Shift-JIS", () => {
    // « 顔 » = 2 octets en Shift-JIS (0x8a 0xe7).
    const bytes = Uint8Array.from([...Buffer.from("4:name=2:"), 0x8a, 0xe7, 0x2c]);
    expect(parseKagTags(bytes)).toEqual({ name: "顔" });
  });

  it("rejette une section malformée", () => {
    expect(parseKagTags(Buffer.from("4:name=9:abc,", "latin1"))).toBeNull();
  });
});

describe("buildSpriteMeta", () => {
  it("rattache la bande -mono à son image de base", () => {
    const meta = buildSpriteMeta(
      new Map<string, Record<string, string>>([
        ["山城01(近)", { centerCorrect: "-56", verticalCorrect: "-84", groundLevel: "199", monoList: "a@a2@c" }],
        ["山城01(近)-mono", { left: "201", top: "211", width: "232", height: "211", names: "@a@a2@c" }],
      ]),
      "2026-01-01T00:00:00.000Z",
    );
    expect(meta.sprites["山城01(近)"]).toEqual({
      centerCorrect: -56,
      verticalCorrect: -84,
      groundLevel: 199,
      monoList: ["a", "a2", "c"],
      mono: { left: 201, top: 211, width: 232, height: 211, names: ["", "a", "a2", "c"] },
    });
  });
});
