import { test, expect } from "@playwright/test";

/**
 * HUD-07 (#195) : écran titre à 1280×720 (positions de docs/ANALYSE_HUD_ORIGINAL.md §2.1, ±2 %),
 * clavier, absence d'Exit. HUD-08 (#199) : sous-menu Extra en place, Archive (grisée sans progression,
 * liste de chapitres sinon), absence de Flowchart. Les placeholders n'ont pas les images d'interface :
 * c'est donc le repli CSS qui est mesuré.
 */
test.describe("Écran titre", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto("/");
    await page.locator(".mh-ui-title-screen").waitFor({ timeout: 15000 });
  });

  test("logo en haut à gauche, menu sur une ligne en bas, son et langue en haut à droite", async ({ page }) => {
    const box = async (sel: string) => (await page.locator(sel).first().boundingBox())!;
    const vp = await box("#viewport");
    const logo = await box(".mh-ui-title-logo");
    const quick = await box(".mh-ui-title-quick");
    const tops = await page
      .locator(".mh-ui-title-menu > .mh-ui-title-entry")
      .evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
    expect(logo.x + logo.width / 2).toBeLessThan(vp.x + vp.width / 2);
    expect(quick.x).toBeGreaterThan(vp.x + vp.width / 2);
    expect(new Set(tops).size).toBe(1);
    expect(tops[0]!).toBeGreaterThan(vp.y + vp.height * 0.75);
  });

  test("entrées dans l'ordre, sans Exit", async ({ page }) => {
    const labels = await page.locator(".mh-ui-title-menu button").allTextContents();
    expect(labels).toEqual(["Nouvelle partie", "Charger", "Flowchart", "Réglages", "Bonus"]);
    expect(await page.locator(".mh-ui-title-menu").evaluate((n) => n.tagName)).toBe("NAV");
  });

  test("halo au survol, focus clavier sans anneau", async ({ page }) => {
    const entry = page.locator('[data-entry="load"]');
    await entry.hover();
    await expect(entry).not.toHaveCSS("text-shadow", "none");
    await page.mouse.move(2, 2);
    // La souris partie, plus rien n'est sélectionné : les flèches repartent de la première entrée.
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    const focused = page.locator(".mh-ui-title-menu .mh-ui-title-entry:focus-visible");
    await expect(focused).toHaveText("Charger");
    expect(await focused.evaluate((n) => getComputedStyle(n).outlineStyle)).toBe("none");
    await expect(focused).not.toHaveCSS("text-shadow", "none");
  });

  test("Bonus remplace les entrées sur place : Archive, Cgmode, Soundmode, Back", async ({ page }) => {
    await page.locator('[data-entry="extra"]').click();
    const sub = page.locator(".mh-ui-title-extra-menu");
    await expect(sub).toBeVisible();
    await expect(sub.locator("button")).toHaveText(["Archive", "Cgmode", "Soundmode", "Back"]);
    await expect(page.locator(".mh-ui-title-menu")).toBeHidden(); // une fois le fondu terminé
    await expect(page.locator(".mh-ui-title-logo")).toBeVisible();
  });

  test("fondu croisé d'environ 1 s, sans animation avec prefers-reduced-motion", async ({ page }) => {
    const duration = (sel: string) =>
      page.locator(sel).evaluate((n) => getComputedStyle(n).transitionDuration.split(",")[0]!.trim());
    expect(await duration(".mh-ui-title-extra-menu")).toBe("1s");
    await page.emulateMedia({ reducedMotion: "reduce" });
    expect(await duration(".mh-ui-title-extra-menu")).toBe("0s");
    expect(await duration(".mh-ui-title-menu")).toBe("0s");
  });

  test("sans progression : Archive et Soundmode grisés, inertes ; Cgmode ouvre la galerie ; aucun écran fantôme", async ({ page }) => {
    await page.locator('[data-entry="extra"]').click();
    // Chromium sérialise le mélange en `color(srgb r g b / a)` : on lit la transparence.
    const alpha = (sel: string) =>
      page.locator(sel).evaluate((n) => Number(getComputedStyle(n).color.match(/\/\s*([\d.]+)\)$/)?.[1] ?? 1));
    // Archive (aucune progression) et Soundmode restent grisés et inertes : le manifeste de test du
    // mode placeholders ne contient aucun BGM, donc le catalogue Sound mode (HUD-16, #209) est vide.
    for (const id of ["archive", "soundmode"]) {
      const entry = page.locator(`[data-entry="${id}"]`);
      await expect(entry).toHaveAttribute("aria-disabled", "true");
      expect(await alpha(`[data-entry="${id}"]`)).toBeCloseTo(0.35, 2);
      await entry.hover();
      expect(await alpha(`[data-entry="${id}"]`)).toBeCloseTo(0.35, 2);
      await entry.click({ force: true });
    }
    await expect(page.locator(".mh-ui-title-extra")).toHaveCount(0);
    await expect(page.locator(".mh-ui-title-extra-menu")).toBeVisible();
    // Cgmode (HUD-15, #208) n'est plus une entrée « bientôt » : la galerie est calculée depuis le
    // manifeste (ici les images de test), donc l'entrée est active et ouvre l'écran sans fantôme.
    const cgmode = page.locator('[data-entry="cgmode"]');
    await expect(cgmode).not.toHaveAttribute("aria-disabled", "true");
    expect(await alpha('[data-entry="cgmode"]')).toBe(1);
    await cgmode.click();
    await expect(page.locator("#ui-cg .mh-cg-screen")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("#ui-cg .mh-cg-screen")).toHaveCount(0);
    await expect(cgmode).toBeFocused();
    // Back reste actif (couleur pleine) et ramène au menu principal.
    expect(await alpha('[data-entry="back"]')).toBe(1);
    await page.keyboard.press("Escape");
    await expect(page.locator(".mh-ui-title-menu")).toBeVisible();
    await expect(page.locator('[data-entry="extra"]')).toBeFocused();
  });

  test.describe("avec une progression", () => {
    test.beforeEach(async ({ page }) => {
      await page.addInitScript(() => {
        localStorage.setItem(
          "mahoyo.story-progress",
          JSON.stringify({ visited: ["1-0"], finished: [], choices: [], endings: [] }),
        );
      });
      await page.goto("/");
      await page.locator(".mh-ui-title-screen").waitFor({ timeout: 15000 });
    });

    test("Extra > Archive > chapitre démarre le chapitre, au clavier seul", async ({ page }) => {
      await page.keyboard.press("ArrowUp"); // dernière entrée : Extra
      await page.keyboard.press("Enter");
      const archive = page.locator('[data-entry="archive"]');
      await expect(archive).toBeFocused();
      await expect(archive).not.toHaveAttribute("aria-disabled", "true");
      await expect(archive).toHaveCSS("color", "rgb(255, 255, 255)"); // focus : texte plein, clair
      await page.keyboard.press("Enter");
      await expect(page.locator(".mh-ui-title-extra")).toBeVisible();
      await expect(page.locator(".mh-ui-script").first()).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(page.locator("#text")).toContainText(/\S{5}/, { timeout: 15000 });
    });

    test("Échap : Archive > Extra > menu principal", async ({ page }) => {
      await page.locator('[data-entry="extra"]').click();
      await page.locator('[data-entry="archive"]').click();
      await expect(page.locator(".mh-ui-script[data-file]")).toHaveCount(1);
      await page.keyboard.press("Escape");
      await expect(page.locator(".mh-ui-title-extra")).toHaveCount(0);
      await expect(page.locator('[data-entry="archive"]')).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(page.locator(".mh-ui-title-menu")).toBeVisible();
      await expect(page.locator('[data-entry="extra"]')).toBeFocused();
    });
  });
});

test("la souris reprend la sélection dès qu’elle bouge et le mouvement réduit est respecté", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  const load = page.locator('[data-entry="load"]');
  const config = page.locator('[data-entry="config"]');
  const halo = (button: typeof load) => button.evaluate(el => getComputedStyle(el, "::before").opacity);
  await load.hover();
  await expect.poll(() => halo(load)).toBe("1");
  await page.keyboard.press("ArrowUp");
  const start = page.locator(".mh-ui-new-game");
  await expect(start).toBeFocused();
  await expect.poll(() => halo(start)).toBe("1");
  await expect(start).toHaveCSS("scale", "1");
  await config.hover();
  await expect(config).toBeFocused();
  await expect.poll(() => halo(config)).toBe("1");
  await expect.poll(() => halo(start)).toBe("0");
  await config.click();
  const tab = page.locator(".mh-cfg-tab").nth(1);
  await tab.hover();
  await expect.poll(() => halo(tab)).toBe("1");
  await expect.poll(() => halo(page.locator(".mh-cfg-tab").first())).toBe("0");
});
