import { expect, test } from "@playwright/test";

test("#451 — la bande défile dans une fenêtre fixe, y compris à échelle fractionnaire", async ({ page }) => {
  await page.setViewportSize({ width: 1188, height: 708 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/");
  await page.locator(".mh-ui-new-game").click();
  const icon = page.locator("#textbox-indicator.mh-glyph-line-ok.mh-glyph-page-ok");
  await expect(icon).toBeVisible({ timeout: 20000 });
  for (const [style, width] of [["line", 24], ["page", 32]] as const) {
    await icon.evaluate((el, value) => {
      el.dataset.style = value;
    }, style);
    const geometry = await icon.evaluate((node) => {
      const el = node as HTMLElement;
      const strip = getComputedStyle(el, "::before");
      return [el.offsetWidth, el.offsetHeight, getComputedStyle(el).overflow, parseFloat(strip.width), strip.animationName];
    });
    expect(geometry).toEqual([width, 24, "hidden", width * 40, "mh-glyph-scroll"]);
    const position = () => icon.evaluate((el) => getComputedStyle(el, "::before").transform);
    const start = await position();
    await expect.poll(position).not.toBe(start);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect.poll(position).toBe("none");
    await page.emulateMedia({ reducedMotion: "no-preference" });
  }
});
