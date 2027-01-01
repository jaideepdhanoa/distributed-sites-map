import { expect, test } from "@playwright/test";

const SITE = "/?funnel=pipeline&city=MIA&site=PIPE-MIA-0080&sheet=full";

for (const width of [1440, 390]) {
  test(`preview walk 3 keeps filed facts visible at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.goto(SITE, { waitUntil: "domcontentloaded" });
    const card = page.locator("aside.site-record");
    const summary = card.getByTestId("decision-summary");
    await expect(summary).toBeVisible({ timeout: 30_000 });
    await expect(summary.getByText("Confirm the remaining site checks.")).toHaveCount(0);
    await expect(summary.getByText("cost notes $0")).toHaveCount(0);
    await expect(summary.getByText("Both stay on file")).toHaveCount(0);
    const contact = summary.locator(".contact-actions");
    await expect(contact.getByText("Checking contact…")).toHaveCount(0);
    const missingContact = await contact.getByText("No phone or email on file").count();
    const call = await contact.getByRole("link", { name: "Call" }).count();
    const email = await contact.getByRole("link", { name: "Email" }).count();
    expect(missingContact === 0 || call + email === 0).toBe(true);

    await card.getByRole("tab", { name: "Financials", exact: true }).click();
    await expect(card.getByRole("tab", { name: "Financials", exact: true })).toHaveAttribute("aria-selected", "true");
    await card.getByRole("tab", { name: "Summary", exact: true }).click();

    if (width === 1440) {
      await page.setViewportSize({ width: 1440, height: 900 });
      const activity = card.getByRole("tab", { name: "Activity", exact: true });
      await expect(activity).toBeVisible();
      const clipped = await activity.evaluate((node) => {
        const rail = node.parentElement;
        if (!rail) return true;
        const tab = node.getBoundingClientRect();
        const box = rail.getBoundingClientRect();
        return tab.right > box.right + 1 || tab.bottom > box.bottom + 1 || tab.left < box.left - 1;
      });
      expect(clipped).toBe(false);
      await page.screenshot({ path: "test-results/activity-tab-" + width + ".png", clip: await card.locator(".panel-tabs").evaluate((node) => {
        const box = node.getBoundingClientRect();
        return { x: box.x, y: box.y, width: box.width, height: box.height };
      }) });
    }

    await card.getByRole("tab", { name: "Layout", exact: true }).click();
    const table = card.getByTestId("layout-compare-table");
    if (await table.count()) {
      const overflow = await table.locator("td").evaluateAll((cells) => cells.some((cell) => cell.scrollWidth > cell.clientWidth + 2));
      expect(overflow).toBe(false);
    }

    if (width === 390) {
      await card.getByRole("button", { name: "Close", exact: true }).click();
      await expect(card).toBeHidden();
      const overlap = await page.evaluate(() => {
        const peek = document.querySelector(".phone-peek")?.getBoundingClientRect();
        const summaryCard = document.querySelector(".map-corner")?.getBoundingClientRect();
        if (!peek || !summaryCard) return false;
        const wide = Math.min(peek.right, summaryCard.right) - Math.max(peek.left, summaryCard.left);
        const tall = Math.min(peek.bottom, summaryCard.bottom) - Math.max(peek.top, summaryCard.top);
        return wide > 1 && tall > 1;
      });
      expect(overlap).toBe(false);
      await page.getByRole("button", { name: "More", exact: true }).click();
      await expect(page.locator(".workspace-more-menu")).toBeVisible();
      await page.getByRole("button", { name: "Explore", exact: true }).click();
      await expect(page.locator(".workspace-more-menu")).toHaveCount(0);
    }
  });
}

test("pipeline fits a 1920px screen and the Miami map has no full-width rule", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/?view=list&funnel=pipeline&city=PHX&pstage=all", { waitUntil: "domcontentloaded" });
  const list = page.getByTestId("pipeline-list");
  await expect(list).toBeVisible({ timeout: 30_000 });
  const siteName = list.locator(".site-name-text").first();
  await expect(siteName).toBeVisible();
  const clipped = await siteName.evaluate((node) => node.scrollWidth - node.clientWidth);
  expect(clipped).toBeLessThanOrEqual(1);
  await expect(list.getByRole("columnheader", { name: /Top risk/ })).toBeVisible();

  await page.goto("/?funnel=pipeline&city=MIA", { waitUntil: "domcontentloaded" });
  const map = page.locator(".stage-map").first();
  await expect(map).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".maplibregl-canvas").first()).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1500);
  const chrome = await page.evaluate(() => {
    const stage = document.querySelector(".stage-map");
    if (!stage) return { hr: 1, border: "missing", before: "missing", after: "missing" };
    const style = getComputedStyle(stage);
    return {
      hr: stage.querySelectorAll("hr").length,
      border: style.borderTopWidth + "/" + style.borderBottomWidth,
      before: getComputedStyle(stage, "::before").content,
      after: getComputedStyle(stage, "::after").content,
    };
  });
  expect(chrome.hr).toBe(0);
  expect(chrome.border).toBe("0px/0px");
  expect(["none", "normal", ""]).toContain(chrome.before);
  expect(["none", "normal", ""]).toContain(chrome.after);
  const shot = await map.screenshot({ path: "test-results/miami-map.png" });
  const line = await page.evaluate(async (bytes) => {
    const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: "image/png" }));
    const copy = document.createElement("canvas");
    copy.width = bitmap.width;
    copy.height = bitmap.height;
    const context = copy.getContext("2d");
    if (!context) return false;
    context.drawImage(bitmap, 0, 0);
    const pixels = context.getImageData(0, 0, copy.width, copy.height).data;
    for (let y = 12; y < copy.height - 12; y += 1) {
      let dark = 0;
      let samples = 0;
      let left = 0;
      let right = 0;
      for (let x = 0; x < copy.width; x += 3) {
        const index = (y * copy.width + x) * 4;
        const lum = pixels[index] * 0.3 + pixels[index + 1] * 0.5 + pixels[index + 2] * 0.2;
        samples += 1;
        if (lum < 120) {
          dark += 1;
          if (x < copy.width * 0.15) left += 1;
          if (x > copy.width * 0.85) right += 1;
        }
      }
      if (dark > samples * 0.55 && left > 2 && right > 2) return true;
    }
    return false;
  }, [...shot]);
  expect(line).toBe(false);
});
