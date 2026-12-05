import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { useLocalActionMap } from "./action-map";

async function signIn(request: APIRequestContext, username: string) {
  const login = await request.post("/api/login", {
    data: { username, password: process.env.E2E_PASSWORD || "e2e-pass-actions" },
  });
  expect(login.status()).toBe(200);
}

for (const width of [1360, 390]) {
  test("the property map preserves filters, pin provenance and access at " + width + "px", async ({ page }) => {
    const market = "Example map market " + randomUUID().slice(0, 8);
    const names = ["Example mapped property", "Example unlocated property"];
    const records = names.map((siteName, index) => {
      const sourceKey = String(Date.now()) + index;
      return {
        sourceSystem: "asana", sourceKey, revision: sourceKey,
        sourceUrl: "https://app.asana.com/1/10001/project/20002/task/" + sourceKey,
        observedAt: "2030-03-12T18:00:00Z", visibility: "workspace", recordKind: "lead",
        siteName, market, facts: index === 0 ? { Coordinates: "35.123456,-114.123456" } : {},
      };
    });
    const seeded = await page.request.post("/api/acquisition/import", {
      headers: { Authorization: "Bearer e2e-acquisition-import", "Idempotency-Key": randomUUID() },
      data: { records },
    });
    expect(seeded.status()).toBe(200);
    await page.setViewportSize({ width, height: 850 });
    if (width === 390) {
      // A basemap outage must preserve the filtered property list.
      await page.route("https://tiles.openfreemap.org/styles/positron", route => route.abort());
    } else {
      await useLocalActionMap(page);
    }
    await signIn(page.request, "projectreviewer");
    await page.goto("/acquisition");
    await page.getByLabel("Market", { exact: true }).selectOption(market);
    await page.waitForURL(url => url.searchParams.get("market") === market);
    await page.getByRole("link", { name: "Property map", exact: true }).click();
    const map = page.getByRole("region", { name: "Property map" });
    await expect(map).toContainText("1 mapped · 1 without a visible pin");
    if (width === 390) {
      await expect(map.getByRole("button", { name: "Retry map" })).toBeVisible();
    } else {
      const canvas = map.locator("canvas.maplibregl-canvas");
      const dossier = page.getByRole("heading", { name: names[0], exact: true });
      // Only one mapped property is in the filtered market, at the center of the map.
      await expect(async () => {
        if (await canvas.isVisible()) await canvas.click();
        await expect(dossier).toBeVisible({ timeout: 1000 });
      }).toPass({ timeout: 30_000 });
      await page.getByRole("link", { name: "← Property map" }).click();
    }
    await expect(map.getByText(/Source pin/)).toContainText("35.12346, -114.12346");
    await map.getByRole("button", { name: "Without a visible pin" }).click();
    await expect(map.getByRole("link", { name: names[0] })).toHaveCount(0);
    await map.getByRole("link", { name: names[1] }).click();
    await expect(page.getByRole("heading", { name: names[1], exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Property evidence", exact: true })).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("link", { name: "← Property map" }).click();
    await expect(map.getByLabel("Market", { exact: true })).toHaveValue(market);
    await expect(map.getByRole("link", { name: names[0] })).toBeVisible();

    await signIn(page.request, "acqreader");
    await page.reload();
    await expect(map).toContainText("0 mapped · 2 without a visible pin");
    await expect(map.getByRole("link", { name: names[0] })).toBeVisible();
    await expect(map.getByRole("link", { name: names[1] })).toBeVisible();
    await expect(map.getByText(/35\.12346|Source pin/)).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  });
}
