import { describe, it, expect } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  compareJournals,
  comparePage,
  formatReport,
  normStorageKey,
  parseJournal,
  recordKey,
  type OraclePage,
  type OracleRecord,
} from "../../../tools/oracle-lib.js";
import { decodeScenario, replayScript } from "../../../tools/oracle-port.js";

const page = (bg: string, layers: OraclePage["layers"] = [], left = 0, top = 0): OraclePage => ({
  base: { kind: "base", storage: bg, left, top },
  layers,
});
const record = (fore: OraclePage, extra: Partial<OracleRecord> = {}): OracleRecord => ({
  v: 1,
  script: "t.ks",
  label: "*page1",
  n: 0,
  tag: "l",
  fore,
  back: page("black"),
  ...extra,
});

describe("oracle PC — normalisation", () => {
  it("clé de fichier sans extension, sans parties d'expression, en minuscules", () => {
    expect(normStorageKey("Perso01a(近)|c")).toBe("perso01a(近)");
    expect(normStorageKey("BG01.tlg")).toBe("bg01");
  });

  it("alignement par script, label sans `*` ni titre, et rang", () => {
    expect(recordKey({ script: "data/1-0.KS", label: "*page3|titre", n: 2, tag: "l" })).toBe("1-0.ks#page3#2");
    expect(recordKey({ script: "1-0.ks", label: "page3", n: 2, tag: "p" })).toBe("1-0.ks#page3#2");
  });
});

describe("oracle PC — comparaison", () => {
  const perso = { kind: "fg" as const, storage: "perso", center: 300, vcenter: 288, absolute: 1000, opacity: 255 };

  it("états identiques (aux tolérances près) : aucun écart", () => {
    expect(comparePage(page("fond", [perso]), page("Fond", [{ ...perso, center: 301 }]), "fore")).toEqual([]);
  });

  it("détecte fond différent, calque manquant ou en trop, position, opacité et z", () => {
    expect(comparePage(page("a"), page("b"), "fore").map((d) => d.kind)).toEqual(["bg.storage"]);
    expect(comparePage(page("a", [perso]), page("a"), "fore").map((d) => d.kind)).toEqual(["layer.missing"]);
    expect(comparePage(page("a"), page("a", [perso]), "fore").map((d) => d.kind)).toEqual(["layer.extra"]);
    const moved = { ...perso, center: 400, opacity: 128, absolute: 2000 };
    expect(comparePage(page("a", [perso]), page("a", [moved]), "fore").map((d) => d.kind).sort()).toEqual([
      "layer.opacity",
      "layer.position",
      "layer.z",
    ]);
  });

  it("calque encore animé côté PC : seules les profondeurs sont comparées", () => {
    const acting = { ...perso, opacity: 0, center: 100, acting: 1 };
    expect(comparePage(page("a", [acting]), page("a", [perso]), "fore")).toEqual([]);
    expect(comparePage(page("a", [{ ...acting, absolute: 5 }]), page("a", [perso]), "fore").map((d) => d.kind)).toEqual(["layer.z"]);
  });

  it("zoom absent = 100 : pas d'écart entre « absent » et 100", () => {
    expect(comparePage(page("a", [{ ...perso, zoomx: 100 }]), page("a", [perso]), "fore")).toEqual([]);
  });

  it("transition en cours côté PC : la page d'arrivée (back) est comparée au fore du port", () => {
    const pc = record(page("ancien"), { trans: 1, back: page("nouveau") });
    const port = record(page("nouveau"));
    expect(compareJournals([pc], [port]).totals.stopsWithDiff).toBe(0);
  });

  it("rapport : arrêts alignés, présents d'un seul côté, exemples", () => {
    const pc = [record(page("a")), record(page("a"), { n: 1 }), record(page("a"), { n: 2 })];
    const port = [record(page("a")), record(page("b"), { n: 1 }), record(page("a"), { label: "page9" })];
    const report = compareJournals(pc, port);
    expect(report.totals).toMatchObject({ aligned: 2, stopsWithDiff: 1, byKind: { "bg.storage": 1 } });
    expect(report.scripts[0]).toMatchObject({ pcOnly: 1, portOnly: 1 });
    expect(formatReport(report)).toContain("bg.storage");
  });
});

describe("oracle PC — journaux", () => {
  it("lit un journal UTF-16 avec BOM (écrit par KiriKiri) comme un journal UTF-8", () => {
    const line = JSON.stringify(record(page("a")));
    const utf16 = new Uint8Array([0xff, 0xfe, ...new Uint8Array(Buffer.from(`${line}\r\n`, "utf16le"))]);
    expect(parseJournal(utf16)).toEqual(parseJournal(new TextEncoder().encode(`${line}\n`)));
  });

  it("décode les scripts d'origine UTF-16 et Shift-JIS", () => {
    const text = "@bg storage=背景\n";
    expect(decodeScenario(new Uint8Array([0xff, 0xfe, ...Buffer.from(text, "utf16le")]))).toBe(text);
    // « 背景 » en Shift-JIS.
    const sjis = new Uint8Array([0x40, 0x62, 0x67, 0x20, 0x94, 0x77, 0x8c, 0x69]);
    expect(decodeScenario(sjis)).toBe("@bg 背景");
  });
});

describe("oracle PC — rejeu du port", () => {
  it("un enregistrement par arrêt, rangé dans la page où il a eu lieu (y compris [p])", async () => {
    const dir = mkdtempSync(join(tmpdir(), "oracle-"));
    writeFileSync(
      join(dir, "t.ks"),
      ["*page0|", "@bg storage=fond page=fore", "a[l]b[p]", "*page1|", "@fg storage=perso center=300 vcenter=288 index=1000 page=fore", "c[p]"].join("\n"),
    );
    const records = await replayScript(dir, "t.ks");
    expect(records.map((r) => `${r.label}#${r.n}#${r.tag}`)).toEqual(["page0#0#l", "page0#1#p", "page1#0#p"]);
    expect(records[2]!.fore.layers.map((l) => l.storage)).toEqual(["perso"]);
    // Un calque créé par @fgact prend la profondeur par défaut du moteur (1000).
    writeFileSync(join(dir, "u.ks"), ["*page0|", "@fgact page=fore storage=anim props=storage,center,vcenter keys=(0,anim,512,288)(100,,600,288)", "x[p]"].join("\n"));
    const act = await replayScript(dir, "u.ks");
    expect(act[0]!.fore.layers.map((l) => [l.storage, l.absolute])).toEqual([["anim", 1000]]);
    // `@partbg bgstorage=` recharge le fond sans la position ni le zoom du fond précédent.
    writeFileSync(
      join(dir, "v.ks"),
      ["*page0|", "@bg storage=fond left=300 top=-200 zoomx=-400 zoomy=140 rotate=2 page=fore", "@partbg storage=pb srctop=48 width=496 height=576 center=750 bgstorage=black page=fore id=pb1", "x[p]"].join("\n"),
    );
    const bg = (await replayScript(dir, "v.ks"))[0]!.fore.base;
    expect([bg.storage, bg.zoomx, bg.zoomy, bg.rotate]).toEqual(["black", undefined, undefined, undefined]);
    // Le port comparé à lui-même : aucun écart.
    expect(compareJournals(records, records).totals.stopsWithDiff).toBe(0);
  });
});
