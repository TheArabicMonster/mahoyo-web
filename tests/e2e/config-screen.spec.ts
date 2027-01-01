import { test, expect, type Page } from "@playwright/test";

/**
 * HUD-09 (#200) : écran de configuration au design d'origine à 1280×720 (docs/ANALYSE_HUD_ORIGINAL.md §2.9,
 * docs/DESIGN.md §9.10), clavier, bascule « tout révéler » persistée, réglages par défaut avec confirmation.
 * Les placeholders n'ont pas les images d'interface : c'est le repli CSS qui est mesuré.
 */

async function openConfig(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/");
  await page.locator(".mh-ui-title-screen").waitFor({ timeout: 15000 });
  await page.getByRole("button", { name: "Réglages" }).first().click();
  await page.locator(".mh-cfg").waitFor();
}

const storedSettings = (page: Page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem("mahoyo.settings") ?? "{}") as { flowchartRevealAll?: boolean });

test.describe("Configuration (HUD-09)", () => {
  test("catégories à gauche, panneau à droite, aperçu dessous, « Retour » en bas à droite", async ({ page }) => {
    await openConfig(page);
    // L'aperçu n'accompagne que la catégorie des réglages de texte.
    await page.locator('.mh-cfg-tab[data-tab="message"]').click();
    const rects = await page.evaluate(() => {
      const vp = document.querySelector("#viewport")!.getBoundingClientRect();
      const r = (el: Element) => {
        const b = el.getBoundingClientRect();
        return { x: b.left - vp.left, y: b.top - vp.top, right: b.right - vp.left, bottom: b.bottom - vp.top };
      };
      return {
        tabs: [...document.querySelectorAll(".mh-cfg-tab")].map(r),
        body: r(document.querySelector(".mh-cfg-body")!),
        preview: r(document.querySelector(".mh-cfg-preview")!),
        back: r(document.querySelector(".mh-cfg-back")!),
        reset: r(document.querySelector(".mh-cfg-reset")!),
        night: document.querySelector("#ui-menu")!.classList.contains("mh-ui-night"),
      };
    });
    expect(rects.night).toBe(true);
    expect(rects.tabs).toHaveLength(5);
    for (let i = 1; i < rects.tabs.length; i++) expect(rects.tabs[i]!.y).toBeGreaterThanOrEqual(rects.tabs[i - 1]!.bottom);
    for (const t of rects.tabs) expect(t.right).toBeLessThanOrEqual(rects.body.x);
    expect(rects.preview.y).toBeGreaterThan(rects.body.bottom);
    expect(rects.back.y).toBeGreaterThan(rects.preview.bottom);
    expect(rects.back.x).toBeGreaterThan(1000);
    expect(rects.reset.right).toBeLessThan(rects.back.x);
  });

  test("catégories au clavier, sans cadre de focus", async ({ page }) => {
    await openConfig(page);
    await expect(page.locator('[data-tab="system"]')).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.locator('[data-tab="message"]')).toBeFocused();
    await expect(page.locator('[data-tab="message"]')).toHaveAttribute("aria-selected", "true");
    await expect(page.locator('input[name="textSpeedUnread"]')).toBeVisible();
    await page.keyboard.press("End");
    await page.keyboard.press("ArrowUp");
    await expect(page.locator('[data-tab="shortcuts"]')).toBeFocused();
    await expect(page.locator(".mh-cfg-keyrow")).toHaveCount(14);
    await expect(page.locator(".mh-ui-key")).toHaveCount(28);
    await expect(page.locator('.mh-ui-key[data-action="flowchart"]').first()).toHaveText("M");
    await expect(page.locator('.mh-ui-key[data-action="quit"]')).toHaveCount(0);
    await expect(page.locator('[data-tab="shortcuts"]')).toHaveCSS("outline-style", "none");
    await page.keyboard.press("ArrowRight");
    await expect(page.locator('[name="mouseMode"][data-value="menu"]')).toBeFocused();
  });

  test("les flèches s'affectent à un raccourci, et un curseur change de valeur avec ↑ ↓", async ({ page }) => {
    await openConfig(page);
    await page.locator('[data-tab="shortcuts"]').click();
    const key = page.locator(".mh-cfg-key").first();
    await key.click();
    await expect(key).toHaveClass(/capturing/);
    await page.locator('[data-tab="system"]').hover();
    await expect(key).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.locator(".mh-cfg-key").first()).toHaveText("ArrowDown");

    await page.locator('[data-tab="system"]').click();
    const slider = page.locator('input[name="textboxOpacity"]');
    await slider.focus();
    const before = Number(await slider.inputValue());
    await page.keyboard.press("ArrowDown");
    await expect(slider).toBeFocused();
    expect(Number(await slider.inputValue())).toBeLessThan(before);
  });

  test("« tout révéler » est persisté, « Réglages par défaut » le remet à false après confirmation", async ({ page }) => {
    await openConfig(page);
    await page.locator('[data-tab="comfort"]').click();
    const toggle = page.locator('input[name="flowchartRevealAll"]');
    await expect(toggle).not.toBeChecked();
    await toggle.check();
    await expect.poll(async () => (await storedSettings(page)).flowchartRevealAll).toBe(true);

    // Rechargé : la valeur est restituée. Depuis WEB-04 (#204) le hash `#/config` est routé : le
    // rechargement rouvre directement l'écran de configuration (plus d'écran titre intermédiaire).
    await page.reload();
    await expect(page).toHaveURL(/#\/config$/);
    await page.locator(".mh-cfg").waitFor({ timeout: 15000 });
    await page.locator('[data-tab="comfort"]').click();
    await expect(page.locator('input[name="flowchartRevealAll"]')).toBeChecked();

    // Non (présélectionné) : rien ne change.
    await page.locator(".mh-ui-reset").click();
    await expect(page.locator(".mh-ui-confirm-no")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator(".mh-ui-confirm-box")).toHaveCount(0);
    await expect(page.locator('input[name="flowchartRevealAll"]')).toBeChecked();

    // Oui : réglages par défaut.
    await page.locator(".mh-ui-reset").click();
    await page.locator(".mh-ui-confirm-yes").click();
    await expect(page.locator('input[name="flowchartRevealAll"]')).not.toBeChecked();
    await expect.poll(async () => (await storedSettings(page)).flowchartRevealAll).toBe(false);
  });

  test("« Retour » et Échap ferment l'écran", async ({ page }) => {
    await openConfig(page);
    await page.locator(".mh-cfg-back").click();
    await expect(page.locator(".mh-cfg")).toHaveCount(0);
    await page.getByRole("button", { name: "Réglages" }).first().click();
    await page.keyboard.press("Escape");
    await expect(page.locator(".mh-cfg")).toHaveCount(0);
  });
});

test("en portrait, les cinq catégories sont visibles et le survol respecte la confirmation au clavier", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.locator('[data-entry="config"]').click();
  await expect(page.locator(".mh-cfg-tab").last()).toBeInViewport({ ratio: 0.98 });
  await page.locator(".mh-cfg-reset").click();
  await page.keyboard.press("ArrowUp");
  await page.locator(".mh-ui-confirm-no").hover();
  await expect(page.locator(".mh-ui-confirm-yes")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.locator(".mh-ui-confirm-no")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator(".mh-cfg-reset")).toBeFocused();
});
