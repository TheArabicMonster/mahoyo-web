/** Images et voix d'une traduction : sélection, installation, index. Données inventées. */
import { afterAll, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { installLanguageImages, referencedKeys, selectReferencedImages, withLanguageImages } from "../../../tools/translation-images.js";
import { encodePng } from "../../../tools/tlg-decode.js";
import { isOggAudio, planVoices, referencedVoices } from "../../../tools/voices-lib.js";

const dir = mkdtempSync(join(tmpdir(), "mahoyo-lang-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("images d'une traduction", () => {
  const script = '@fg storage=Pose01b(近)|c center=10\nTexte[ruby text=x]=non\n@bg storage="titre" time=500\n[fg storage=objet]\n';

  it("ne retient que les images appelées et leurs bandes d'expression", () => {
    const refs = referencedKeys([script]);
    const files = ["p/pose01b(近).tlg", "p/pose01b(近)-mono.tlg", "p/Titre.jpg", "p/objet.png", "p/autre.tlg", "p/objet.txt"];
    expect(selectReferencedImages(files, refs)).toEqual(files.slice(0, 4));
  });

  it("distingue image ajoutée et variante traduite, signale les échecs", async () => {
    const png = encodePng(2, 3, new Uint8Array(24));
    const files = ["titre.png", "objet.png", "casse.png"].map((name) => join(dir, name));
    writeFileSync(files[0]!, png);
    writeFileSync(files[1]!, png);
    writeFileSync(files[2]!, "rien");
    const outDir = join(dir, "lang", "fr");
    mkdirSync(outDir, { recursive: true });
    const manifest = {
      version: 1 as const,
      generatedAt: "",
      images: { titre: { url: "bg/titre.webp", source: "", kind: "bg" as const } },
      audio: {},
      scenarios: {},
    };
    const report = await installLanguageImages({ language: "fr", files, outDir, manifest, encoder: null });
    expect(report).toMatchObject({ added: 1, replaced: 1 });
    expect(report.failed.map((f) => f.file)).toEqual(["casse.png"]);
    expect(JSON.parse(readFileSync(join(outDir, "images.json"), "utf-8")).images).toEqual({
      titre: { url: "lang/fr/image/titre.png", width: 2, height: 3, replaces: true },
      objet: { url: "lang/fr/image/objet.png", width: 2, height: 3 },
    });
    expect(existsSync(join(outDir, "image", "objet.png"))).toBe(true);
    const merged = withLanguageImages(manifest, report.index);
    expect(merged.images.titre!.url).toBe("bg/titre.webp");
    expect(merged.images.objet!.url).toBe("lang/fr/image/objet.png");
  });
});

describe("voix d'une traduction", () => {
  it("relève les voix appelées, sans les SE du jeu", () => {
    const refs = referencedVoices(["@se storage=A10_1_0_0000.opus\r\n@se storage=se01019\r\n@se storage=BA0_1_0_0001.opus\n"]);
    expect([...refs]).toEqual(["a10_1_0_0000", "ba0_1_0_0001"]);
    const plan = planVoices(["x/A10_1_0_0000.opus", "x/z99_1.opus"], refs);
    expect([...plan.install]).toEqual([["a10_1_0_0000", "x/A10_1_0_0000.opus"]]);
    expect(plan.unused).toEqual(["x/z99_1.opus"]);
  });

  it("refuse un fichier chiffré", () => {
    expect(isOggAudio(Buffer.from("OggS" + "\0".repeat(24) + "OpusHead", "latin1"))).toBe(true);
    expect(isOggAudio(Buffer.from("\x8f\x12données chiffrées", "latin1"))).toBe(false);
  });
});
