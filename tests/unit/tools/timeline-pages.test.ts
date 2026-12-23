import { describe, expect, it } from "vitest";
import { buildTimelineScenes, extractTla } from "../../../tools/timeline-lib.js";
import { parseTimelineData, usePageComposite } from "@/core/timeline.js";

const obj = (className: string, props: string[], rows: string[], children = "", page?: number): string =>
  `%[ "className" => "${className}", "name" => "o", ${page === undefined ? "" : `"page" => ${page}, `}` +
  `${children ? `"children" => [ ${children} ], ` : ""}"timeline" => [ [${props.map((p) => `"${p}"`).join(",")}], [ ${rows.join(", ")} ], 200 ] ]`;
/** [instant, masqué, interpolation, accélération, 4ᵉ indicateur, valeurs…] */
const row = (at: number, interp: number, ...values: unknown[]): string =>
  `[${[at, 0, interp, 0, 1, ...values.map((v) => (typeof v === "string" ? `"${v}"` : (v ?? "null")))].join(",")}]`;

function scene(page1?: string[]) {
  const bg = ["storage", "left", "top"];
  const layer = obj("LayerObject", ["storage", "center", "vcenter", "absolute", "opacity"], [row(0, 0, "perso", 100, 200, 10, 255)]);
  const roots = [
    obj("PageObject", ["page"], [row(0, 0, 0), row(40, 1, 0), row(80, 0, 1)]),
    obj("BGObject", bg, [row(0, 0, "black", 0, 0)], "", 0),
    obj("BGObject", bg, page1 ?? [row(0, 1, "pano", -48, -48), row(100, 0, null, -148, null)], layer, 1),
  ];
  const tla = `(const) %[ "baseWidth" => 1024, "scenes" => [ 4, [ [ ${roots.join(", ")} ], void, 20, 0, "A", void ] ] ]`;
  const text = `@iscript\nglobal.__tmp_tla = Scripts.eval('${tla.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}');\nglobal.__tla_name = "demo";\n@endscript\n`;
  return buildTimelineScenes(extractTla(text)!.graph)["4"]!;
}

describe("composition page par page (#425)", () => {
  it("donne à chaque page son fond et ses calques à leur opacité propre", () => {
    const pages = scene().pages!;
    expect(pages.filter((k) => k.id === "@page1")).toEqual([
      expect.objectContaining({ at: 0, opacity: 0, time: 0 }),
      expect.objectContaining({ at: 2000, opacity: 1, time: 2000 }),
    ]);
    expect(pages.find((k) => k.id === "@bg1" && k.at === 0 && k.time === 5000)).toMatchObject({ storage: "pano", x: -148, y: -48, page: 1, corner: true });
    // Avant même le fondu, le calque de la page 1 garde sa propre opacité.
    expect(pages.find((k) => k.storage === "perso")).toMatchObject({ at: 0, opacity: 1, page: 1 });
  });

  it("un changement d'image au début d'un panoramique ne l'annule pas", () => {
    const pages = scene([row(0, 0, "pano", -48, -48), row(60, 1, "autre", -48, -48), row(160, 0, null, -148, null)]).pages!;
    const at = pages.filter((k) => k.id === "@bg1" && k.at === 3000);
    expect(at.at(-1)).toMatchObject({ storage: "autre", x: -148, time: 5000 });
  });

  it("remplace fond et calques à la demande, et garde le dernier fond pour la fin", () => {
    const built = scene();
    const data = parseTimelineData({ version: 1, scripts: { "a.ks": { "4": built } } })!;
    const composed = usePageComposite(data).scripts["a.ks"]!["4"]!;
    expect(composed.layers).toEqual(built.pages);
    expect(composed.moves).toEqual([]);
    expect(composed.bg).toHaveLength(2);
    expect(composed.bg[1]).toMatchObject({ at: built.duration, fade: 0, storage: "pano", left: -148 });
  });
});
