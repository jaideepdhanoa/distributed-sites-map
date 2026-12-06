import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { useLocalActionMap } from "./action-map";

// Locate the rendered symbol on the synthetic offline map in viewport coordinates.
async function sourcePinPosition(png: Buffer) {
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const hasPinFill = (x: number, y: number) => {
    const offset = (y * info.width + x) * info.channels;
    return Math.abs(data[offset] - 30) < 7 && Math.abs(data[offset + 1] - 70) < 7 && Math.abs(data[offset + 2] - 54) < 7;
  };
  let closest: { x: number; y: number } | undefined;
  let shortest = Infinity;
  for (let y = 10; y < info.height - 10; y += 2) {
    for (let x = 10; x < info.width - 10; x += 2) {
      if (!hasPinFill(x, y) || !hasPinFill(x - 4, y) || !hasPinFill(x + 4, y) || !hasPinFill(x, y - 4) || !hasPinFill(x, y + 4)) continue;
      const distance = (x - info.width / 2) ** 2 + (y - info.height / 2) ** 2;
      if (distance < shortest) { closest = { x, y }; shortest = distance; }
    }
  }
  return closest;
}

async function signIn(request: APIRequestContext, username: string) {
  const login = await request.post("/api/login", {
    data: { username, password: process.env.E2E_PASSWORD || "e2e-pass-actions" },
  });
  expect(login.status()).toBe(200);
}

for (const width of [1360, 390]) {
  test("the property map preserves filters, pin provenance and access at " + width + "px", async ({ page }) => {
    page.setDefaultTimeout(15_000);
    page.setDefaultNavigationTimeout(20_000);
    const market = "Example map market " + randomUUID().slice(0, 8);
    const names = ["Example mapped property", "Example unlocated property"];
    const records = names.map((siteName, index) => {
      const sourceKey = String(Date.now()) + index;
      return {
        sourceSystem: "asana", sourceKey, revision: sourceKey,
        sourceUrl: "https://app.asana.com/1/10001/project/20002/task/" + sourceKey,
        observedAt: "2030-03-12T18:00:00Z", visibility: "workspace", recordKind: "lead",
        siteName, market, facts: index === 0 ? { Status: "Pursuing", Coordinates: "35.123456,-114.123456" } : { Status: "Dropped" },
      };
    });
    const seeded = await page.request.post("/api/acquisition/import", {
      headers: { Authorization: "Bearer e2e-acquisition-import", "Idempotency-Key": randomUUID() },
      data: { records },
    });
    expect(seeded.status()).toBe(200);
    await page.setViewportSize({ width, height: 850 });
    // A simulated basemap outage leaves all app requests and the browser cache intact.
    await useLocalActionMap(page, width === 390 ? "offline" : "available");
    await signIn(page.request, "projectreviewer");
    await page.goto("/acquisition");
    await page.getByLabel("Market", { exact: true }).selectOption(market);
    await page.waitForURL(url => url.searchParams.get("market") === market);
    const views = page.getByRole("group", { name: "Map or list" });
    await expect(views.getByRole("button", { name: "Map", exact: true })).toHaveAttribute("aria-pressed", "true");
    await views.getByRole("button", { name: "List", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Candidate list" })).toBeVisible();
    await expect(page.getByLabel("Market", { exact: true })).toHaveValue(market);
    const listRow = width === 390
      ? page.getByTestId("phone-cards").getByRole("button", { name: new RegExp(names[0]) })
      : page.getByRole("link", { name: names[0], exact: true });
    await listRow.click();
    await expect(page.getByRole("heading", { name: names[0], exact: true })).toBeVisible();
    const chosenId = new URL(page.url()).searchParams.get("site");
    await page.getByRole("button", { name: "Close candidate record" }).click();
    await views.getByRole("button", { name: "Map", exact: true }).click();
    // A fast Map tap must not restore the record just dismissed from the list.
    await expect(page).toHaveURL(url => url.searchParams.get("view") === "map" && !url.searchParams.has("site"));
    await expect(page.getByRole("complementary", { name: "Candidate record" })).toHaveCount(0);
    const map = page.getByRole("region", { name: "Property map" });
    await expect(map).toContainText("1 mapped · 1 without a visible pin");
    const mappedRecord = map.getByRole("link", { name: names[0], exact: true });
    expect(new URL((await mappedRecord.getAttribute("href"))!, page.url()).searchParams.get("site")).toBe(chosenId);
    if (width === 390) {
      await expect(map.getByRole("button", { name: "Retry map" })).toBeVisible();
    } else {
      const canvas = map.locator("canvas.maplibregl-canvas");
      const dossier = page.getByRole("heading", { name: names[0], exact: true });
      let point: { x: number; y: number } | undefined;
      await expect.poll(async () => {
        if (!await canvas.isVisible()) return false;
        point = await sourcePinPosition(await canvas.screenshot({ scale: "css", timeout: 5000 }));
        return Boolean(point);
      }, { timeout: 30_000 }).toBe(true);
      await canvas.click({ position: point! });
      await expect(dossier).toBeVisible();
      await page.getByRole("link", { name: "← Property map" }).click();
    }
    await expect(map.getByText(/Source pin/)).toContainText("35.12346, -114.12346");
    const locationFilter = map.getByRole("combobox", { name: "Filter by map location" });
    await locationFilter.selectOption("unmapped");
    await expect(map.getByRole("link", { name: names[0], exact: true })).toHaveCount(0);
    await map.getByRole("link", { name: names[1], exact: true }).click();
    await expect(page.getByRole("heading", { name: names[1], exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Property evidence", exact: true })).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("link", { name: "← Property map" }).click();
    await expect(map.getByLabel("Market", { exact: true })).toHaveValue(market);
    await expect(locationFilter).toHaveValue("unmapped");
    await expect(map.getByRole("link", { name: names[0], exact: true })).toHaveCount(0);
    await locationFilter.selectOption("all");
    await expect(map.getByRole("link", { name: names[0], exact: true })).toBeVisible();

    await signIn(page.request, "acqreader");
    await page.reload({ waitUntil: "domcontentloaded" });
    const status = map.getByRole("combobox", { name: "Status", exact: true });
    await expect(status).toHaveValue("source-open");
    await expect(map).toContainText("0 mapped · 1 without a visible pin");
    await expect(map.getByRole("link", { name: names[1], exact: true })).toHaveCount(0);
    await status.selectOption("leads");
    await expect(map).toContainText("0 mapped · 2 without a visible pin");
    await expect(map.getByRole("link", { name: names[0], exact: true })).toBeVisible();
    await expect(map.getByRole("link", { name: names[1], exact: true })).toBeVisible();
    await expect(map.getByText(/35\.12346|Source pin/)).toHaveCount(0);
    await status.selectOption("source-active");
    await expect(map.getByRole("link", { name: names[0], exact: true })).toBeVisible();
    await expect(map.getByRole("link", { name: names[1], exact: true })).toHaveCount(0);
    await expect(map.getByText(/35\.12346|Source pin/)).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  });
}

test("a summary reviewer can use a market area without receiving a property pin", async ({ page }) => {
  const token = randomUUID();
  const name = "Example municipal annex " + token.slice(0, 8);
  const sourceKey = String(Date.now());
  const result = await page.request.post("/api/acquisition/import", {
    headers: { Authorization: "Bearer e2e-acquisition-import", "Idempotency-Key": token },
    data: { records: [{
      sourceSystem: "asana", sourceKey, revision: sourceKey,
      sourceUrl: "https://app.asana.com/1/10001/project/20002/task/" + sourceKey,
      observedAt: "2030-03-12T18:00:00Z", visibility: "workspace", recordKind: "lead",
      siteName: name, market: "Tokyo", uses: ["Service center"], facts: { Status: "Pursuing", Coordinates: "35.123456,139.123456" },
    }] },
  });
  expect(result.ok()).toBeTruthy();
  await useLocalActionMap(page);
  await signIn(page.request, "acqreader");
  const [locations] = await Promise.all([
    page.waitForResponse(resp => new URL(resp.url()).pathname === "/api/acquisition/map"),
    page.goto("/acquisition?" + new URLSearchParams({ view: "map", q: name })),
  ]);
  expect(locations.ok()).toBeTruthy();
  const { locations: visible } = await locations.json();
  expect(visible).toEqual([expect.objectContaining({ basis: "Summary only", point: null })]);
  const map = page.getByRole("region", { name: "Property map", exact: true });
  await expect(map).toContainText("0 mapped · 1 without a visible pin");
  await expect(map).toContainText("1 shown by market area");
  await map.getByRole("button", {name: /^Tokyo, 1 candidate/}).click();
  await expect(map.getByRole("combobox", {name: "Market", exact: true})).toHaveValue("Tokyo");
  await expect(map.getByRole("link", {name, exact: true})).toBeVisible();
  await expect(map.getByText(/35\.12346|139\.12346/)).toHaveCount(0);
});
