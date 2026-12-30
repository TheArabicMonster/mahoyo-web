import { afterEach, describe, expect, it, vi } from "vitest";
import { loadOptionalJson } from "@/core/optional-json.js";

afterEach(() => { vi.unstubAllGlobals(); });

describe("Fichiers facultatifs du lecteur", () => {
  it("applique le parseur uniquement aux réponses JSON valides", async () => {
    const parse = vi.fn((data: unknown) => Number(data));
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(new Response("7"))
      .mockResolvedValueOnce(new Response("8", { status: 404 }))
      .mockResolvedValueOnce(new Response("<html></html>"))
      .mockRejectedValueOnce(new Error("hors ligne")));
    expect(await loadOptionalJson("/a.json", parse)).toBe(7);
    for (const url of ["/b", "/c", "/d"]) expect(await loadOptionalJson(url, parse)).toBeNull();
    expect(parse).toHaveBeenCalledTimes(1);
  });

  it("tolère une réponse rejetée par le parseur", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}")));
    const result = await loadOptionalJson("/a", () => { throw new Error("format inconnu"); });
    expect(result).toBeNull();
  });
});
