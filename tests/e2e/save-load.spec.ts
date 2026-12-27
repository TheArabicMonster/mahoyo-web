import { test, expect, type Page } from "@playwright/test";

/** Ouvre l'écran de sauvegarde depuis le jeu (clic droit puis menu rapide). */
async function openSaveScreen(page: Page): Promise<void> {
  await page.mouse.click(640, 360, { button: "right" });
  await page.locator("[data-quick-menu='save']").click();
  await expect(page.locator(".mh-sl-save").first()).toBeVisible();
}

test.describe("Écrans de sauvegarde et de chargement (#196)", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.addInitScript(() => {
      // Le player doit repartir d'un stockage vide au premier chargement seulement (pas après `reload`).
      if (!sessionStorage.getItem("e2e-cleared")) {
        localStorage.clear();
        sessionStorage.setItem("e2e-cleared", "1");
      }
    });
  });

  test("aller-retour : sauvegarder dans un emplacement, recharger la page, charger", async ({ page }) => {
    await page.goto("/");
    await page.locator(".mh-ui-new-game").click();
    const text = page.locator("#text");
    await expect(text).toContainText(/\S{5}/, { timeout: 15000 });
    // Le menu met la lecture en pause : il faut avoir atteint le premier point d'arrêt (une sauvegarde le requiert).
    await expect(page.locator("#textbox-indicator")).toBeVisible({ timeout: 20000 });

    await openSaveScreen(page);
    const slot3 = page.locator("[data-slot='3']");
    await slot3.locator(".mh-sl-row").click();
    await slot3.locator(".mh-sl-save").click();
    await expect(page.locator("#ui-toast")).toContainText("Sauvegardé");
    // L'écran se rafraîchit : la fiche est pleine, avec titre de scène et date au format de l'original.
    await expect(slot3.locator("time")).toHaveText(/^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2}$/);
    await expect(slot3.locator(".mh-sl-scene")).not.toBeEmpty();
    const title = (await slot3.locator(".mh-sl-scene").textContent()) ?? "";

    const name = slot3.locator(".mh-sl-detail-title");
    await name.fill("  Mon passage  ");
    await name.press("Enter");
    await expect(slot3.locator(".mh-sl-scene")).toHaveText("Mon passage");
    await name.fill("Brouillon");
    await name.press("Escape");
    await expect(name).toHaveValue("Mon passage");

    // Commentaire et verrou persistent après rechargement.
    await slot3.locator(".mh-sl-comment").fill("Avant le choix");
    await slot3.locator(".mh-sl-comment").press("Enter");
    await slot3.locator(".mh-sl-lock input").check();
    await expect(slot3.locator(".mh-sl-delete")).toBeDisabled();
    await page.waitForTimeout(150);

    await page.reload();
    await page.locator("[data-entry='load']").click();
    const loaded = page.locator("[data-slot='3']");
    await loaded.locator(".mh-sl-row").click();
    await expect(loaded.locator(".mh-sl-scene")).toHaveText("Mon passage");
    await loaded.locator(".mh-sl-detail-title").fill("");
    await loaded.locator(".mh-sl-detail-title").press("Enter");
    await expect(loaded.locator(".mh-sl-scene")).toHaveText(title);
    await expect(loaded.locator(".mh-sl-comment")).toHaveValue("Avant le choix");
    await expect(loaded.locator(".mh-sl-lock input")).toBeChecked();
    await expect(loaded.locator(".mh-sl-delete")).toBeDisabled();

    // Charger : confirmation (Oui présélectionné), puis retour en jeu.
    await loaded.locator(".mh-sl-load").click();
    const yes = page.locator(".mh-ui-confirm-yes");
    await expect(yes).toBeVisible();
    await expect(yes).toBeFocused();
    await yes.click();
    await expect(page.locator("#ui-overlay")).toHaveAttribute("data-screen", "game", { timeout: 15000 });
    await expect(text).toContainText(/\S{5}/);
    // Les calques de la scène sont restaurés avec le texte : l'ouverture du prologue (fixture
    // placeholders) pose un `@partbg`, il doit être de nouveau affiché après le chargement (#91).
    await expect(page.locator(".mh-stage-partbg")).toBeVisible();
  });

  test("le survol ne déplace ni le focus ni l'aperçu", async ({ page }) => {
    await page.goto("/");
    await page.locator("[data-entry='load']").click();
    const auto = page.locator("[data-slot='auto']");
    await auto.focus();
    await page.locator("[data-slot='2'] .mh-sl-row").hover();
    await expect(auto).toBeFocused();
    await expect(auto).toHaveAttribute("aria-current", "true");
  });

  test("navigation entre pages, clavier, et géométrie à 1280×720 sans débordement", async ({ page }) => {
    await page.goto("/");
    await page.locator("[data-entry='load']").click();
    await expect(page.locator(".mh-sl")).toBeVisible();

    await expect(page.locator("article.mh-sl-card")).toHaveCount(8);
    await expect(page.locator(".mh-sl-page")).toHaveCount(15);
    await page.locator(".mh-sl-page").nth(14).click();
    await expect(page.locator("[data-slot='118']")).toBeVisible();
    await expect(page.locator(".mh-sl-page[aria-current='page']")).toHaveText("15");
    await page.keyboard.press("PageUp");
    await expect(page.locator(".mh-sl-page[aria-current='page']")).toHaveText("14");

    // Flèches dans la liste puis Échap.
    await page.locator(".mh-sl-page").nth(0).click();
    await page.locator("[data-slot='auto']").focus();
    await page.keyboard.press("ArrowDown");
    await expect(page.locator("[data-slot='quick']")).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.locator("[data-slot='1']")).toBeFocused();

    const geo = await page.evaluate(() => {
      const vp = document.querySelector("#viewport")!.getBoundingClientRect();
      const rel = (el: Element) => {
        const b = el.getBoundingClientRect();
        return { l: b.left - vp.left, t: b.top - vp.top, r: b.right - vp.left, b: b.bottom - vp.top, w: b.width, h: b.height };
      };
      const cards = [...document.querySelectorAll(".mh-sl-row")].map(rel);
      const screen = document.querySelector(".mh-sl") as HTMLElement;
      return {
        vp: { w: vp.width, h: vp.height },
        cards,
        pager: rel(document.querySelector(".mh-sl-pager")!),
        back: rel(document.querySelector(".mh-sl-back")!),
        scroll: { w: screen.scrollWidth, h: screen.scrollHeight },
        inner: [...document.querySelectorAll(".mh-sl-card")].some((c) => c.scrollHeight > c.clientHeight + 1 || c.scrollWidth > c.clientWidth + 1),
        night: document.querySelector("#ui-menu")!.classList.contains("mh-ui-night"),
      };
    });
    expect(geo.night).toBe(true);
    expect(geo.cards).toHaveLength(8);
    // Lignes de 500 × 66 px dans le repère logique 1280×720, une colonne de 8.
    for (const c of geo.cards) {
      expect(Math.abs(c.w - 500)).toBeLessThanOrEqual(2);
      expect(Math.abs(c.h - 66)).toBeLessThanOrEqual(2);
      expect(c.l).toBeGreaterThanOrEqual(0);
      expect(c.r).toBeLessThanOrEqual(geo.vp.w);
      expect(c.t).toBeGreaterThanOrEqual(0);
      expect(c.b).toBeLessThanOrEqual(geo.vp.h);
    }
    expect(new Set(geo.cards.map((c) => Math.round(c.l))).size).toBe(1);
    expect(new Set(geo.cards.map((c) => Math.round(c.t))).size).toBe(8);
    expect(geo.pager.b).toBeLessThanOrEqual(geo.vp.h);
    expect(geo.back.b).toBeLessThanOrEqual(geo.vp.h);
    expect(geo.back.r).toBeLessThanOrEqual(geo.vp.w);
    expect(geo.scroll.w).toBeLessThanOrEqual(geo.vp.w);
    expect(geo.scroll.h).toBeLessThanOrEqual(geo.vp.h);
    expect(geo.inner).toBe(false);

    await page.keyboard.press("Escape");
    await expect(page.locator(".mh-sl")).toHaveCount(0);
  });
});

test("en portrait, la pagination au clavier garde le numéro sélectionné à l’écran", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.locator('[data-entry="load"]').click();
  await page.locator(".mh-sl-page").first().click();
  for (let n = 1; n < 12; n++) await page.keyboard.press("ArrowRight");
  const selected = page.locator('.mh-sl-page[aria-current="page"]');
  await expect(selected).toHaveText("12");
  await expect(selected).toBeFocused();
  await expect(selected).toBeInViewport({ ratio: 0.9 });
});

test("en portrait, la vignette d’une fiche pleine ne recouvre pas ses informations", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/");
  await page.locator(".mh-ui-new-game").click();
  await expect(page.locator("#textbox-indicator")).toBeVisible({ timeout: 20000 });
  await openSaveScreen(page);
  const slot = page.locator("[data-slot='1']");
  await slot.locator(".mh-sl-row").click();
  await slot.locator(".mh-sl-save").click();
  await expect(slot.locator("time")).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await slot.scrollIntoViewIfNeeded();
  const thumb = await slot.locator(".mh-sl-thumb").boundingBox();
  const info = await slot.locator(".mh-sl-info").boundingBox();
  expect(thumb && info).toBeTruthy();
  expect(thumb!.x + thumb!.width).toBeLessThanOrEqual(info!.x + 0.5);
});
