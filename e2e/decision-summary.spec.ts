import { expect, test } from "@playwright/test";

test("the site summary leads with the decision facts on desktop and phone", async ({ page }, info) => {
  if (info.project.name !== "mobile") await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/?site=PIPE-MIA-0080&sheet=full", { waitUntil: "domcontentloaded" });
  const card = page.locator("aside.site-record");
  await expect(card.getByTestId("decision-summary")).toBeVisible({ timeout: 30_000 });
  await expect(card.getByRole("tab", { name: "Summary", exact: true })).toBeVisible();
  await expect(card.getByRole("tab", { name: "Layout", exact: true })).toBeVisible();
  await expect(card.getByTestId("decision-summary")).toContainText("Why this site");
  await expect(card.getByTestId("decision-summary")).toContainText("Next action");
  await expect(card.getByRole("link", { name: "Directions" })).toBeVisible();
  await card.getByRole("tab", { name: "Layout", exact: true }).click();
  await expect(card.getByTestId("decision-summary")).toBeHidden();
  if (info.project.name === "mobile") {
    const tabs = card.locator(".panel-tabs");
    const box = await tabs.evaluate((node) => ({ wrap: getComputedStyle(node).flexWrap, overflow: getComputedStyle(node).overflowX }));
    expect(box.wrap).toBe("nowrap");
    await expect(page.getByRole("navigation", { name: "Acquisition workspace" }).getByRole("button", { name: "More", exact: true })).toBeVisible();
  }
});
