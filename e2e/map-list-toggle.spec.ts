import { expect, test } from "@playwright/test";

for (const width of [1440, 390]) {
  test(`Map and List switch both ways at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.goto("/?funnel=pipeline&city=MIA", { waitUntil: "domcontentloaded" });
    const toggle = page.getByRole("group", { name: "Map or list" }).filter({ visible: true });
    await expect(toggle.getByRole("button", { name: "Map", exact: true })).toBeVisible({ timeout: 30_000 });
    await toggle.getByRole("button", { name: "List", exact: true }).click();
    await expect(page).toHaveURL(/view=list/);
    await expect(page.getByTestId("pipeline-list")).toBeVisible();
    await toggle.getByRole("button", { name: "Map", exact: true }).click();
    await expect(page).not.toHaveURL(/view=list/);
    await expect(page.locator(".maplibregl-canvas")).toBeVisible();
  });
}
