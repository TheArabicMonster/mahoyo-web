import { test, expect, type Page } from "@playwright/test";

/** HUD-06 (#194) : menu système plein cadre (clic droit, Échap, retour au titre avec confirmation). */

async function startGame(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/");
  await page.locator(".mh-ui-new-game").click();
  await expect(page.locator("#text")).toContainText(/\S{5}/, { timeout: 15000 });
}

const menu = (page: Page) => page.locator(".mh-sysmenu");

test.describe("Menu système (HUD-06)", () => {
  test("le clic droit ouvre le menu, un second clic droit le referme", async ({ page }) => {
    await startGame(page);
    await expect(menu(page)).toHaveCount(0);
    await page.mouse.click(400, 300, { button: "right" });
    await expect(menu(page)).toBeVisible();
    await expect(page.locator("#ui-pause")).toHaveClass(/mh-ui-night-veil/);
    await page.mouse.click(400, 300, { button: "right" });
    await expect(menu(page)).toHaveCount(0);
    await expect(page.locator("#ui-pause")).not.toHaveClass(/mh-ui-night/);
  });

  test("Échap ouvre puis ferme le menu ; « Back » le referme aussi", async ({ page }) => {
    await startGame(page);
    await page.keyboard.press("Escape");
    await expect(menu(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu(page)).toHaveCount(0);

    await page.keyboard.press("Escape");
    await expect(menu(page)).toBeVisible();
    await page.locator(".mh-sysmenu-back").click();
    await expect(menu(page)).toHaveCount(0);
  });

  test("« Reprendre » puis les entrées dans l'ordre attendu, sans exitgame ; le focus clavier est visible et piégé", async ({ page }) => {
    await startGame(page);
    await page.keyboard.press("Escape");
    const ids = await page.locator(".mh-sysmenu-entry").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.entry));
    expect(ids).toEqual(["resume", "save", "load", "backlog", "flowchart", "config", "auto", "skip", "graphic", "fullscreen", "title"]);

    // Focus initial sur la première entrée : lumière, sans cadre.
    await expect(page.locator('[data-entry="resume"]')).toBeFocused();
    const outline = await page.locator('[data-entry="resume"]').evaluate((e) => getComputedStyle(e).outlineStyle);
    expect(outline).toBe("none");
    await expect(page.locator('[data-entry="resume"]')).not.toHaveCSS("text-shadow", "none");

    // Maj+Tab depuis la première entrée boucle sur « Back » ; Tab depuis « Back » revient à la première.
    await page.keyboard.press("Shift+Tab");
    await expect(page.locator(".mh-sysmenu-back")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.locator('[data-entry="resume"]')).toBeFocused();
  });

  test("retour au titre : confirmation avec Non par défaut, Non reste dans le menu", async ({ page }) => {
    await startGame(page);
    await page.mouse.click(400, 300, { button: "right" });
    await page.locator('[data-entry="title"]').click();
    const dialog = page.locator(".mh-ui-confirm-box");
    await expect(dialog).toBeVisible();
    await expect(page.locator(".mh-ui-confirm-no")).toBeFocused();

    await page.keyboard.press("Enter"); // Non
    await expect(dialog).toHaveCount(0);
    await expect(menu(page)).toBeVisible();
  });

  test("retour au titre : Oui ramène à l'écran titre", async ({ page }) => {
    await startGame(page);
    await page.mouse.click(400, 300, { button: "right" });
    await page.locator('[data-entry="title"]').click();
    await page.locator(".mh-ui-confirm-yes").click();
    await expect(page.locator(".mh-ui-new-game")).toBeVisible({ timeout: 15000 });
    await expect(menu(page)).toHaveCount(0);
  });

  test("à 1280×720 : la scène est à gauche, les actions à droite, le pied en bas", async ({ page }) => {
    await startGame(page);
    await page.keyboard.press("Escape");
    const box = async (sel: string) => (await page.locator(sel).boundingBox())!;
    await expect.poll(async () => Math.round((await box(".mh-sysmenu-shot")).width)).toBe(620);
    expect((await box(".mh-sysmenu-main")).x).toBeGreaterThan(640);
    expect((await box(".mh-sysmenu-shot")).x).toBeLessThan(100);
    expect((await box(".mh-sysmenu-back")).y).toBeGreaterThan(650);
  });

  test("sans animation sous prefers-reduced-motion", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await startGame(page);
    await page.mouse.click(400, 300, { button: "right" });
    const animation = await page.locator("#ui-pause").evaluate((e) => getComputedStyle(e).animationName);
    expect(animation).toBe("none");
  });
});

test("Pause affiche les touches personnalisées et ne rejoue pas le dézoom après les réglages", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("mahoyo.settings", JSON.stringify({
    shortcuts: { saveMenu: ["x", "F2"] },
  })));
  await startGame(page);
  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveClass(/is-zooming/);
  const save = page.locator('[data-entry="save"]');
  await save.hover();
  const hint = save.locator("kbd");
  expect(await hint.isVisible()).toBe(false);
  await expect(hint).toHaveCSS("transition-delay", "0.35s");
  await expect(hint).toBeVisible();
  await page.mouse.move(400, 300);
  expect(await hint.isVisible()).toBe(false);
  await expect(save).toHaveAttribute("aria-keyshortcuts", "x");
  await page.keyboard.press("c");
  await expect(page.locator(".mh-cfg")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu(page)).toBeVisible();
  await expect(menu(page).locator(".mh-sysmenu-image")).toHaveAttribute("src", /.+/);
  await expect(menu(page)).not.toHaveClass(/is-waiting|is-zooming/);
  await expect(menu(page).locator(".mh-sysmenu-shot")).toHaveCSS("animation-name", "none");
  await page.keyboard.press("x");
  await expect(page.locator(".mh-sl")).toBeVisible();
});

test("Réglages, historique et pause gardent un fond opaque et la même vignette", async ({ page }) => {
  await startGame(page);
  await expect(page.locator("#textbox-indicator[data-style]")).toBeVisible({ timeout: 15000 });
  await page.keyboard.press("Escape");
  const preview = menu(page).locator(".mh-sysmenu-image");
  await expect(menu(page)).toHaveClass(/is-zooming/);
  const source = await preview.getAttribute("src");
  for (const [key, screen] of [["c", "settings"], ["r", "backlog"], ["Escape", "settings"],
    ["Escape", "pause"], ["r", "backlog"], ["Escape", "pause"]]) {
    await page.keyboard.press(key);
    await expect(page.locator("#ui-overlay")).toHaveAttribute("data-screen", screen);
    if (screen !== "pause") {
      await expect(page.locator("#ui-menu")).toHaveCSS("animation-name", "none");
      await expect(page.locator("#ui-menu")).toHaveCSS("opacity", "1");
    } else {
      await expect(preview).toHaveAttribute("src", source!);
      await expect(menu(page).locator(".mh-sysmenu-shot")).toHaveCSS("opacity", "1");
      await expect(menu(page)).not.toHaveClass(/is-zooming/);
    }
  }
});
