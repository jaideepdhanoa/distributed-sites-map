import { expect, test } from "@playwright/test";

const SITE = "/?funnel=pipeline&city=MIA&site=PIPE-MIA-0080&sheet=full";

for (const width of [1440, 390]) {
  test(`preview walk covers overflow, contact, Back, and overlay at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.goto(SITE, { waitUntil: "domcontentloaded" });
    const card = page.locator("aside.site-record");
    await expect(card.getByTestId("decision-summary")).toBeVisible({ timeout: 30_000 });
    await expect(card.getByRole("link", { name: "Directions" })).toBeVisible();
    const contact = card.locator(".contact-actions");
    await expect(contact).toBeVisible();
    if (await contact.getByRole("link", { name: "Call" }).count()) {
      await expect(contact.getByRole("link", { name: "Call" })).toHaveAttribute("href", /^tel:/);
    }
    if (await contact.getByRole("link", { name: "Email" }).count()) {
      await expect(contact.getByRole("link", { name: "Email" })).toHaveAttribute("href", /^mailto:/);
    }

    await card.getByRole("tab", { name: "Layout", exact: true }).click();
    await expect(card.getByRole("tab", { name: "Layout", exact: true })).toHaveAttribute("aria-selected", "true");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
    const panelOverflow = await card.evaluate((node) => node.scrollWidth - node.clientWidth);
    expect(panelOverflow).toBeLessThanOrEqual(2);

    const annotated = card.getByRole("button", { name: "Full annotated view" });
    if (await annotated.count()) {
      await annotated.click();
      const dialog = page.getByRole("dialog", { name: "Annotated site study" });
      await expect(dialog).toBeVisible();
      await page.goBack();
      await expect(dialog).toBeHidden();
      await expect(card.getByRole("tab", { name: "Layout", exact: true })).toHaveAttribute("aria-selected", "true");
      await expect(page.locator(".layout-viewer[open]")).toHaveCount(0);
      if (width === 390) {
        await page.getByRole("button", { name: "Map", exact: true }).click();
        await expect(card.getByRole("button", { name: "Map", exact: true })).toBeVisible();
        await page.getByRole("navigation", { name: "Acquisition workspace" }).getByRole("button", { name: "Pipeline", exact: true }).click();
        await expect(page).toHaveURL(/funnel=pipeline/);
      }
    }

    if (width === 390) {
      const more = page.getByRole("navigation", { name: "Acquisition workspace" }).getByRole("button", { name: "More", exact: true });
      await more.click();
      await expect(page.getByRole("menuitem", { name: "Compare" })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("menuitem", { name: "Compare" })).toHaveCount(0);
    }
  });
}
