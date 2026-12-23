/**
 * Test d'intégration UI : le player démarre le prologue réel dans jsdom.
 *
 * On importe src/main.ts après avoir mocké fetch pour qu'il trouve le manifest
 * et le scénario 1-0.ks. On vérifie ensuite que le viewport et le texte
 * s'affichent dans le DOM.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import { hasAssets, manifestPath, scenarioDir } from "./skip-if-no-assets.js";

describe.skipIf(!hasAssets)("Player UI — prologue", () => {
  const MANIFEST = hasAssets
    ? JSON.parse(readFileSync(join(manifestPath), "utf-8"))
    : null;
  const SCENARIO_1_0 = hasAssets ? readFileSync(join(scenarioDir, "1-0.ks"), "utf-8") : "";

  beforeEach(() => {
    // L'index de langue répond 404 : le player retombe sur le japonais malgré le français par défaut.
    // Nettoie le DOM entre les tests.
    document.body.innerHTML = '<div id="app"></div>';

    // Mock fetch pour les assets locaux.
    globalThis.fetch = vi.fn(async (url: RequestInfo | URL) => {
      const path = typeof url === "string" ? url : url.toString();
      if (path.endsWith("/asset-manifest.json")) {
        return new Response(JSON.stringify(MANIFEST), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (path.endsWith("/scenario/1-0.ks")) {
        return new Response(SCENARIO_1_0, { status: 200, headers: { "Content-Type": "text/plain" } });
      }
      // Images/audio : retourne 404 (jsdom ne les chargera pas de toute façon).
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;
  });

  it("démarre le prologue et affiche du texte", async () => {
    // Importe main.ts qui démarre automatiquement le player.
    await import("@/main.js");

    // Depuis l'écran titre, le prologue démarre sur « Nouvelle partie ».
    let newGame: HTMLElement | null = null;
    for (let i = 0; i < 50 && !newGame; i++) {
      newGame = document.querySelector<HTMLElement>(".mh-ui-new-game");
      if (!newGame) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(newGame).toBeTruthy();
    newGame!.click();

    // Attendre le premier texte : fondu du titre (≈ 2,3 s) puis ouverture du prologue.
    for (let i = 0; i < 120 && !document.getElementById("text")?.textContent; i++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    const viewport = document.getElementById("viewport");
    expect(viewport).toBeTruthy();

    // Le texte du prologue doit être présent dans la textbox.
    const textEl = document.getElementById("text");
    expect(textEl).toBeTruthy();
    // Comparé au script chargé à l'exécution : aucune réplique du jeu n'est figée dans le dépôt.
    const firstLine = SCENARIO_1_0.split("\n").find((line) => line.startsWith("\u3000"))!;
    const opening = firstLine.slice(1).split("[")[0]!.slice(0, 8);
    expect(opening.length).toBeGreaterThan(0);
    expect(textEl!.textContent).toContain(opening);
  }, 20_000);
});
