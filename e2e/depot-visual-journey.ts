import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import type { Map as SiteMap } from "maplibre-gl";

const folder = "review-shots/depot-candidates";
const widths = [{ name: "desktop", width: 1360, height: 900 }, { name: "phone", width: 390, height: 844 }] as const;
const captions = [
  ["home", "Distributed Sites home"],
  ["map", "Depot candidate map"],
  ["map-record", "Review a candidate on the map"],
  ["list", "Candidate comparison"],
  ["review", "First review and screening evidence"],
  ["location", "Location and property research"],
] as const;
const selected = "Example North Logistics Yard";
const examples = [
  { siteName: selected, market: "Phoenix", use: "Pit stop", point: "33.4062,-112.1028" },
  { siteName: "Example Mesa Service Center", market: "Phoenix", use: "Service center", point: "33.4550,-111.8435" },
  { siteName: "Example West Transit Depot", market: "Las Vegas", use: "Pit stop", point: "36.1862,-115.1333" },
  { siteName: "Example Channel Fleet Yard", market: "London", use: "Pit stop", point: "" },
  { siteName: "Example Lakeside Depot", market: "Chicago", use: "Service center", point: "" },
];

test.describe("synthetic depot visual journey", () => {
  test.skip(process.env.DEPOT_VISUAL_CAPTURE !== "1", "Runs against the isolated loopback database.");
  test.beforeAll(async ({ request, baseURL }) => {
    expect(new URL(baseURL!).origin).toBe("http://127.0.0.1:3456");
    await mkdir(folder, { recursive: true });
    const response = await request.post("/api/acquisition/import", {
      headers: { Authorization: "Bearer e2e-acquisition-import", "Idempotency-Key": "53893327-71cb-4f14-b8bf-84906edc8e63" },
      data: { records: examples.map((row, i) => {
        const sourceKey = String(92001000 + i);
        return {
          sourceSystem: "asana", sourceKey, revision: "synthetic-tour-v1", recordKind: "lead",
          sourceUrl: "https://app.asana.com/1/10001/project/20002/task/" + sourceKey,
          observedAt: "2030-03-12T18:00:00Z", visibility: "workspace",
          siteName: row.siteName, market: row.market, uses: [row.use],
          facts: { Status: "Pursuing", "Charging stalls": "18 proposed", "Parking spaces": "24",
            ...(row.point ? { Coordinates: row.point } : {}) },
        };
      }) },
    });
    expect(response.ok()).toBeTruthy();
  });
  for (const view of widths) {
    test(view.name + " walks from home through map, list and evidence", async ({ page }) => {
      await page.setViewportSize({ width: view.width, height: view.height });
      const login = await page.request.post("/api/login", { data: { username: "acqreviewer", password: process.env.E2E_PASSWORD || "e2e-pass-actions" } });
      expect(login.ok()).toBeTruthy();
      const capture = async (name: string) => {
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
        await page.screenshot({ path: join(folder, view.name + "-" + name + ".png"), animations: "disabled" });
      };
      await page.goto("/");
      if (view.width < 768) await page.getByRole("navigation", { name: "Acquisition workspace" }).getByRole("button", { name: "More", exact: true }).click();
      const entry = page.getByRole("navigation", { name: "Acquisition workspace" }).getByRole("link", { name: "Depot candidates", exact: true }).or(page.getByRole("menuitem", { name: "Depot candidates", exact: true }));
      await expect(entry).toBeVisible();
      await page.waitForFunction(() => {
        const siteMap = (window as Window & { __sitesMap?: SiteMap }).__sitesMap;
        const retry = document.querySelector(".map-retry");
        const shell = document.querySelector<HTMLElement>(".shell");
        if (retry?.getClientRects().length && shell?.classList.contains("list-open")) {
          return Number(shell.dataset.listCount) > 0 && !!shell.querySelector('tbody tr, [data-testid="phone-cards"] button');
        }
        if (!siteMap || !siteMap.isStyleLoaded() || siteMap.isMoving() || !siteMap.areTilesLoaded()) return false;
        const sources = siteMap.getStyle().sources;
        const features = siteMap.queryRenderedFeatures();
        const streets = features.some(feature => sources[feature.source]?.type === "vector");
        const market = Array.from(document.querySelectorAll<HTMLElement>(".market-marker[data-market]"))
          .some(marker => !marker.hidden && marker.getClientRects().length > 0);
        const sites = features.some(feature => ["sites", "pin-singles", "clusters", "depots"].includes(feature.layer.id));
        return streets && (market || sites);
      }, undefined, { timeout: 45_000 });
      await capture("home");
      await entry.click();
      const views = page.getByRole("group", { name: "Map or list" });
      await expect(views.getByRole("button", { name: "Map", exact: true })).toHaveAttribute("aria-pressed", "true");
      const siteLink = page.getByRole("link", { name: selected, exact: true });
      await expect(siteLink).toBeVisible();
      const geography = page.getByRole("region", { name: "Candidate locations" });
      await expect(geography).toContainText("3 mapped", { timeout: 30_000 });
      await expect(geography.locator(".acq-market-bubble:visible, .candidate-cartographic-fallback").first()).toBeVisible();
      await capture("map");
      await siteLink.click();
      const mapRecord = page.getByRole("complementary", { name: "Candidate record" });
      await expect(mapRecord.getByRole("heading", { name: selected, exact: true })).toBeVisible();
      await expect(mapRecord.getByRole("heading", { name: "Screening evidence" })).toBeVisible();
      await expect(geography).toBeVisible();
      await capture("map-record");
      await mapRecord.getByRole("button", { name: "Close candidate record" }).click();
      await views.getByRole("button", { name: "List", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Candidate list" })).toBeVisible();
      const row = view.width === 390 ? page.getByTestId("phone-cards").getByRole("button", { name: new RegExp(selected) }) : siteLink;
      await expect(row).toBeVisible();
      await capture("list");
      await row.click();
      const drawer = page.getByRole("complementary", { name: "Candidate record" });
      await expect(drawer.getByRole("heading", { name: selected, exact: true })).toBeVisible();
      await expect(drawer.getByRole("heading", { name: "Screening evidence" })).toBeVisible();
      await capture("review");
      await drawer.getByRole("button", { name: "Property evidence", exact: true }).click();
      await expect(drawer.getByRole("heading", { name: "Location and imagery" })).toBeVisible();
      await expect(drawer.getByRole("link", { name: /Open map/ })).toBeVisible();
      await capture("location");
      await drawer.getByRole("button", { name: "Close candidate record" }).click();
      await expect(page.getByRole("heading", { name: "Candidate list" })).toBeVisible();
    });
  }

  test.afterAll(async ({ browser }, testInfo) => {
    if (testInfo.status !== "passed") return;
    const sheet: Page = await browser.newPage();
    try {
      const sections: string[] = [];
      for (const [name, caption] of captions) {
        const figures: string[] = [];
        for (const view of widths) {
          const bytes = await readFile(join(folder, view.name + "-" + name + ".png"));
          figures.push('<img alt="' + view.name + '" src="data:image/png;base64,' + bytes.toString("base64") + '">');
        }
        sections.push("<section><h1>" + caption + "</h1><p>Isolated example portfolio · desktop and phone</p><div>" + figures.join("") + "</div></section>");
      }
      await sheet.setContent('<style>@page{size:1280px 860px;margin:26px}body{margin:0;color:#193d31;font:16px Arial,sans-serif}h1{font-size:26px;margin:0 0 4px}p{margin:0 0 16px}section{break-after:page}section:last-child{break-after:auto}div{display:flex;gap:12px;align-items:flex-start}img{max-height:715px;object-fit:contain;min-width:0}img:first-child{width:75%}img:last-child{width:24%}</style>' + sections.join(""));
      await sheet.locator("img").evaluateAll(nodes => Promise.all(nodes.map(n => (n as HTMLImageElement).decode())));
      await sheet.pdf({ path: join(folder, "depot-candidate-walkthrough.pdf"), printBackground: true, preferCSSPageSize: true });
      const preview = await browser.newPage({ viewport: { width: 1060, height: 1200 } });
      try {
        await preview.setContent(await sheet.content());
        await preview.addStyleTag({ content: "body{margin:12px}section{display:inline-block;width:50%;box-sizing:border-box;vertical-align:top;padding:8px}h1{font-size:15px}p{font-size:10px}div{gap:3px}img{max-height:250px}img:first-child{width:75%}img:last-child{width:24%}" });
        await preview.locator("img").evaluateAll(nodes => Promise.all(nodes.map(n => (n as HTMLImageElement).decode())));
        const jpeg = await preview.locator("body").screenshot({ type: "jpeg", quality: 75, path: join(folder, "depot-preview.jpg") });
        if (process.env.GITHUB_ACTIONS === "true") {
          const payload = jpeg.toString("base64");
          for (let i = 0; i < payload.length; i += 7000) {
            console.log("DEPOT_SYNTHETIC_PREVIEW_" + String(i / 7000).padStart(3, "0") + "=" + payload.slice(i, i + 7000));
          }
        }
      } finally { await preview.close(); }
      await writeFile(join(folder, "README.txt"), "Open depot-candidate-walkthrough.pdf for the complete sequence. All properties shown are synthetic. The PNG files give the original desktop and phone resolutions.\n");
    } finally {
      await sheet.close();
    }
  });
});
