import { afterEach, describe, expect, it, vi } from "vitest";
import { loadOptionalJson } from "@/core/optional-json.js";

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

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

  it("distingue une absence normale des erreurs sans exposer les paramètres ni le contenu", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(new Response("", { status: 404 }))
      .mockResolvedValueOnce(new Response("", { status: 503 }))
      .mockResolvedValueOnce(new Response("secret"))
      .mockRejectedValueOnce(new Error("secret")));
    for (let i = 0; i < 4; i++) await loadOptionalJson("/a.json?token=secret", String);
    expect(warn).toHaveBeenCalledTimes(3);
    const messages = warn.mock.calls.flat().join(" ");
    expect(messages).toContain("503");
    expect(messages).toContain("a.json");
    expect(messages).not.toContain("secret");
  });

  it("tolère une réponse rejetée par le parseur", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}")));
    const result = await loadOptionalJson("/a", () => { throw new Error("format inconnu"); });
    expect(result).toBeNull();
  });
});
