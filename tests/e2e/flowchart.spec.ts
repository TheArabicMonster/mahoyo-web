import { test, expect, type Page } from "@playwright/test";

/**
 * FLOW-06 (#202) : centrage, clic sur un nœud et « Relire depuis ici », à 1280×720.
 * Le graphe est un graphe factice original (aucun texte du jeu), servi à la place de `story-graph.json` ;
 * le script courant `1-0` (seul script des placeholders) est placé au niveau 30, donc loin en bas dans la carte.
 */

const ids = ["pre0", ...Array.from({ length: 29 }, (_, i) => `pre${i + 1}`), "1-0", "post1", "post2", "post3", "post4", "post5"];
const nodes = ids.map((id) => ({ id, file: id === "1-0" ? "1-0.ks" : `${id}.ks`, kind: "normal", chapter: "c1", arc: "ARC-TEST" }));
nodes.push({ id: "fork", file: "fork.ks", kind: "choice", chapter: "c1", arc: "ARC-TEST" }, { id: "optA", file: "optA.ks", kind: "normal", chapter: "c1", arc: "ARC-TEST" }, { id: "optB", file: "optB.ks", kind: "normal", chapter: "c1", arc: "ARC-TEST" });
const edges: { from: string; to: string; kind: string; choice?: string }[] = [];
for (let i = 0; i < ids.length - 1; i++) edges.push({ from: ids[i]!, to: ids[i + 1]!, kind: "normal" });
edges.push({ from: "pre3", to: "fork", kind: "normal" }, { from: "fork", to: "optA", kind: "choice", choice: "OPTION-TEST-A" }, { from: "fork", to: "optB", kind: "choice", choice: "OPTION-TEST-B" });
edges.push({ from: "optA", to: "pre5", kind: "normal" }, { from: "optB", to: "pre5", kind: "normal" });
const graph = { version: 1, first: "pre0", nodes, edges };

const visited = [...ids.slice(0, 31), "fork", "optA"];
const progress = { visited, finished: visited.slice(0, 30), choices: [{ from: "fork", to: "optA" }], endings: [] };

async function setup(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.route("**/story-graph.json", (route) => route.fulfill({ json: graph }));
  await page.addInitScript((p) => {
    if (!localStorage.getItem("mahoyo.story-progress")) localStorage.setItem("mahoyo.story-progress", JSON.stringify(p));
  }, progress);
  await page.goto("/");
  await page.locator(".mh-ui-new-game").click();
  await expect(page.locator("#text")).toContainText(/\S{5}/, { timeout: 15000 });
  await page.keyboard.press("Escape");
  await page.locator('[data-entry="flowchart"]').click();
  await page.locator(".mh-flow-node").first().waitFor();
}

const scroller = (page: Page) => page.locator(".mh-flow-scroll");

test.describe("Flowchart : interactions (FLOW-06)", () => {
  test("« Ma position » ramène le nœud courant au centre de la carte", async ({ page }) => {
    await setup(page);
    const centerOffset = () =>
      page.evaluate(() => {
        const s = document.querySelector(".mh-flow-scroll")!.getBoundingClientRect();
        const n = document.querySelector('.mh-flow-stage .mh-flow-node[data-state="current"]')!.getBoundingClientRect();
        return Math.abs(n.y + n.height / 2 - (s.y + s.height / 2));
      });
    await expect.poll(centerOffset).toBeLessThan(5);

    await scroller(page).evaluate((el) => (el.scrollTop = 0));
    expect(await centerOffset()).toBeGreaterThan(100);
    await page.locator(".mh-flow-center").click();
    await expect.poll(centerOffset).toBeLessThan(5);
  });

  test("clic : volet pour un nœud visité, rien pour une silhouette ; Échap ferme le volet puis l'écran", async ({ page }) => {
    await setup(page);
    const silhouette = page.locator('.mh-flow-stage .mh-flow-node[data-state="hidden"]').first();
    await silhouette.scrollIntoViewIfNeeded();
    // Depuis FLOW-07 (#206), la silhouette est un bouton `aria-disabled` (annoncée « scène non découverte »,
    // focusable au clavier) : Playwright considère un tel bouton comme désactivé et refuse `.click()`.
    // On vérifie tout de même qu'un clic utilisateur ne déclenche rien, via l'événement natif.
    await silhouette.dispatchEvent("click");
    await expect(page.locator(".mh-flow-detail")).toHaveCount(0);
    expect(await silhouette.evaluate((el) => el.hasAttribute("data-id"))).toBe(false);

    const visitedNode = page.locator('.mh-flow-node[data-id="pre2"]');
    await visitedNode.scrollIntoViewIfNeeded();
    await visitedNode.click();
    const detail = page.locator(".mh-flow-detail");
    await expect(detail).toBeVisible();
    await expect(detail).toContainText("pre2");
    await expect(detail).toContainText("ARC-TEST");
    // Dans la carte, sans masquer la barre de « Retour ».
    const d = (await detail.boundingBox())!;
    const m = (await scroller(page).boundingBox())!;
    expect(d.x).toBeGreaterThanOrEqual(m.x);
    expect(d.x + d.width).toBeLessThanOrEqual(m.x + m.width);

    await page.keyboard.press("Escape");
    await expect(detail).toHaveCount(0);
    await expect(page.locator(".mh-flow-screen")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator(".mh-flow-screen")).toHaveCount(0);
  });

  test("« Relire depuis ici » : Non par défaut ne lance rien, Oui relance le script", async ({ page }) => {
    await setup(page);
    const current = page.locator('.mh-flow-node[data-id="1-0"]');
    await current.scrollIntoViewIfNeeded();
    await current.click();
    await page.locator(".mh-flow-replay").click();
    await expect(page.locator(".mh-ui-confirm")).toBeVisible();
    await expect(page.locator(".mh-ui-confirm-no")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator(".mh-ui-confirm")).toHaveCount(0);
    await expect(page.locator(".mh-flow-screen")).toBeVisible();

    await page.locator(".mh-flow-replay").click();
    await page.locator(".mh-ui-confirm-yes").click();
    await expect(page.locator(".mh-flow-screen")).toHaveCount(0);
    await expect(page.locator("#text")).toContainText(/\S{5}/, { timeout: 15000 });
  });
});
