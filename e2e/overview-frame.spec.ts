import { expect, test, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { sampleStatement } from "../lib/pnl/fixture";

const photoId = "EXAMPLE-OV-0106";
const bareId = "EXAMPLE-OV-0107";
const blankId = "EXAMPLE-OV-0108";
const building = "/api/data/photos/" + "b".repeat(20) + ".jpg";
const overhead = "/api/data/photos/" + "a".repeat(20) + ".jpg";
const listing = "/api/data/photos/" + "c".repeat(20) + ".jpg";
const pano = "https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=33.45,-112.07";

const primary = {
  route: "Operating acquisition", disposition: "Shortlist", rank: 1, rationale: "Check the operating yard.",
  next: "Measure the service aisle.", reviewedOn: "2026-01-01", owner: "Reviewer (proposed)", revisitOn: "2026-01-12",
  evidence: "https://example.org/review", offering: null,
};
const visitPlan = {
  decision: "Confirm access", reason: "Outdoor stalls do not fit.", beforeVisit: "Confirm access during peak hours.",
  commercial: "Confirm current earnings.", power: "Ask for a service reading.", fieldwork: "Measure the aisle.",
  scenario: "Compare the layouts.", basis: "Illustrative inputs.", beforeLoi: "Confirm the property rights.",
};
const review = { name: "Example photo wash", primary, alternatives: [], visitPlan, coverage: null };

function deal(id: string, name: string, photos: object[], point: [number, number] | null) {
  return {
    type: "Feature",
    geometry: point ? { type: "Point", coordinates: point } : null,
    properties: {
      deal_id: id, kind: "pipeline", city: "PHX", name, address: "1 Example Way", business_type: "Car Wash",
      stage: "Financial screen", stage_group: "financial", service_area_class: "Inside", opportunityReview: { ...review, name },
      photos,
      chargingSpace: { value: "4–6 spaces", basis: "Parking outline estimate", count: 4 },
      charging: { merit: { action: "Evidence needed", next: "Confirm the layout." }, energyScope: "excluded", result: { siteCost: 7.25, missing: [] }, screen: [], selected: null, stale: false },
      ...(id === photoId ? { street_view_url: pano } : {}),
    },
  };
}

async function install(page: Page) {
  await page.route("https://tiles.openfreemap.org/styles/positron", route => route.fulfill({ json: {
    version: 8, glyphs: "https://demotiles.maplibre.org/font/{fontstack}/{range}.pbf", sources: {}, layers: [{ id: "background", type: "background", paint: { "background-color": "#eceee6" } }],
  } }));
  await page.route("https://demotiles.maplibre.org/**", route => route.fulfill({ contentType: "application/x-protobuf", body: "" }));
  await page.route("**/api/data/financials/**", route => route.fulfill({ json: { pnl: sampleStatement(), pnlDemo: true } }));
  await page.route("**/api/data/space-options**", route => route.fulfill({ json: { assessment: null, reviewsAvailable: false, sites: [] } }));
  await page.route("**/api/data/sites**", route => route.fulfill({ json: { type: "FeatureCollection", features: [] } }));
  const photos = [
    { role: "spare_land_annotated", visibility: "map", view_url: overhead, caption: "Example overhead" },
    { role: "building", visibility: "map", view_url: building, caption: "Example building" },
    { role: "listing", visibility: "map", view_url: listing, caption: "Example listing" },
    { role: "street_frontage", visibility: "map", view_url: pano },
  ];
  const features = [
    deal(photoId, "Example photo wash", photos, [-112.07, 33.45]),
    deal(bareId, "Example bare shop", [], [-112.1, 33.5]),
    deal(blankId, "Example unlocated lot", [], null),
  ];
  await page.route("**/api/data/deals", route => route.fulfill({ json: { type: "FeatureCollection", features } }));
  const svg = (color: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="${color}"/></svg>`;
  await page.route("**" + building, route => route.fulfill({ contentType: "image/svg+xml", body: svg("#245c3a") }));
  await page.route("**" + overhead, route => route.fulfill({ contentType: "image/svg+xml", body: svg("#c6a15b") }));
  await page.route("**" + listing, route => route.fulfill({ contentType: "image/svg+xml", body: svg("#1c1914") }));
}

test("overview leads with a photo or street view and leaves the site-fit grids in place", async ({ page }, info) => {
  const phone = info.project.name === "mobile";
  await install(page);
  await mkdir("/opt/cursor/artifacts", { recursive: true });
  await page.goto(`/?city=PHX&funnel=pipeline&sheet=full&site=${photoId}`, { waitUntil: "domcontentloaded" });
  const card = page.locator("aside.site-record");
  const overview = card.getByRole("tabpanel", { name: "Overview" });
  const picture = overview.getByRole("region", { name: "Site picture" });
  await expect(picture).toBeVisible();
  await expect(picture.getByRole("tab", { name: /^Photos/ })).toHaveAttribute("aria-selected", "true");
  await expect(picture.getByRole("tab", { name: "Street View" })).toBeVisible();
  await expect(picture.getByRole("tab", { name: "Aerial" })).toHaveCount(0);
  await expect(picture.locator(".hero-still img")).toHaveAttribute("src", building);
  await expect(picture.getByText("No site photos yet")).toHaveCount(0);
  await expect(picture.locator("a[href*='drive.google.com']")).toHaveCount(0);
  const brief = overview.getByRole("region", { name: "Opportunity register recommendation" });
  await expect(brief).toContainText("Acquisition priority #1");
  await expect(brief).toContainText("Confirm access");
  await expect(overview.getByRole("region", { name: "Charging feasibility" })).toContainText("4–6 spaces");
  const [pictureBox, briefBox] = await Promise.all([picture.boundingBox(), brief.boundingBox()]);
  expect(pictureBox && briefBox && briefBox.y < pictureBox.y).toBeTruthy();
  const opened = new URL(page.url());
  expect(opened.searchParams.get("site")).toBe(photoId);
  expect(opened.searchParams.has("panel")).toBe(false);
  expect([...opened.searchParams.keys()].sort()).toEqual(["city", "funnel", "sheet", "site"]);

  const frame = await picture.locator(".hero-frame").evaluate((node) => {
    const box = node.getBoundingClientRect();
    const tabs = node.parentElement?.querySelector(".hero-tabs")?.getBoundingClientRect();
    const bar = document.querySelector(".bar")?.getBoundingClientRect().bottom ?? 0;
    return {
      ratio: box.width / box.height,
      height: box.height,
      underBar: box.top < bar - 1,
      tabsInside: Boolean(tabs && tabs.top >= box.top - 1 && tabs.bottom <= box.bottom + 1 && tabs.left >= box.left - 1 && tabs.right <= box.right + 1),
    };
  });
  if (phone) {
    expect(frame.ratio).toBeGreaterThan(1.28);
    expect(frame.ratio).toBeLessThan(1.4);
    expect(frame.height).toBeGreaterThan(220);
    expect(frame.tabsInside).toBe(true);
    expect(frame.underBar).toBe(false);
  } else {
    expect(frame.height).toBeGreaterThan(160);
    expect(frame.height).toBeLessThan(210);
    expect(frame.underBar).toBe(false);
  }
  await card.screenshot({ path: `/opt/cursor/artifacts/overview-${phone ? "phone" : "desktop"}-photos.png`, animations: "disabled" });

  const heroOpacity = await picture.locator(".hero-still img").evaluate((node) => getComputedStyle(node).opacity);
  expect(heroOpacity).toBe("1");
  if (phone) {
    expect(page.viewportSize()?.width).toBe(390);
    const placed = await overview.evaluate((panel) => {
      const frame = panel.querySelector(".hero-frame")?.getBoundingClientRect();
      const sheet = panel.closest(".drawer")?.getBoundingClientRect();
      const brief = panel.querySelector("[aria-label='Opportunity register recommendation']")?.getBoundingClientRect();
      if (!frame || !sheet || !brief) return null;
      return {
        fits: frame.left >= sheet.left - 1 && frame.right <= sheet.right + 1,
        clear: frame.bottom <= brief.top + 1,
      };
    });
    expect(placed?.fits).toBe(true);
    expect(placed?.clear).toBe(true);
    await mkdir("review-shots", { recursive: true });
    await card.screenshot({ path: "review-shots/overview-phone-390-photos.png", animations: "disabled" });
  }
  await picture.locator(".hero-still").click();
  const photos = page.getByRole("dialog", { name: "Site photos" });
  await expect(photos).toBeVisible();
  await expect(photos.getByTestId("photo-caption")).toHaveText("Example building");
  await expect(photos.locator("img")).toHaveAttribute("src", building);
  const stageHeight = await photos.locator(".photo-frame").evaluate((node) => node.getBoundingClientRect().height);
  expect(stageHeight).toBeGreaterThan(160);
  const stageOpacity = await photos.locator("img").evaluate((node) => getComputedStyle(node).opacity);
  expect(stageOpacity).toBe("1");
  expect(new URL(page.url()).searchParams.has("photo")).toBe(false);
  await photos.getByRole("button", { name: "Close photos" }).click();
  await expect(photos).toBeHidden();

  await picture.getByRole("tab", { name: "Street View" }).click();
  const street = picture.getByTestId("overview-street-frame");
  await expect(street).toBeVisible();
  await expect(street).toHaveAttribute("src", /output=svembed/);
  await expect(street).toHaveAttribute("src", /layer=c/);
  await expect(street).toHaveAttribute("src", /cbll=33\.45,-112\.07/);
  await picture.getByTestId("overview-expand").click();
  const streetDialog = page.getByRole("dialog", { name: "Street View" });
  await expect(streetDialog).toBeVisible();
  await expect(streetDialog.locator("iframe")).toHaveAttribute("src", /output=svembed/);
  const stageTone = await streetDialog.locator(".street-stage").evaluate((node) => getComputedStyle(node).backgroundColor);
  expect(stageTone).toBe("rgb(239, 233, 220)");
  await streetDialog.getByRole("button", { name: "Close Street View" }).click();

  await card.getByRole("tab", { name: "Site fit", exact: true }).click();
  const imagery = card.locator("details.record-imagery");
  await expect(imagery).not.toHaveAttribute("open", "");
  await imagery.locator("summary").click();
  const grids = page.getByTestId("site-photos");
  await expect(grids.getByRole("heading", { name: "Site photos" })).toBeVisible();
  await expect(grids.getByRole("heading", { name: "Listing" })).toBeVisible();
  await expect(grids.getByTestId("photo-thumb").first()).toBeVisible();
  await expect(grids.getByRole("tab", { name: /^Photos/ })).toHaveAttribute("aria-selected", "true");
  await expect(grids.getByRole("tab", { name: "Aerial" })).toBeVisible();

  await page.goto(`/?city=PHX&funnel=pipeline&sheet=full&site=${bareId}`, { waitUntil: "domcontentloaded" });
  const bare = card.getByRole("tabpanel", { name: "Overview" }).getByRole("region", { name: "Site picture" });
  await expect(bare.getByRole("tab", { name: "Street View" })).toHaveAttribute("aria-selected", "true");
  await expect(bare.getByRole("tab", { name: "Aerial" })).toHaveCount(0);
  await expect(bare.getByRole("tab", { name: /^Photos/ })).toHaveCount(0);
  await expect(bare.getByText("No site photos yet")).toHaveCount(0);
  const bareStreet = bare.getByTestId("overview-street-frame");
  await expect(bareStreet).toBeVisible();
  await expect(bareStreet).toHaveAttribute("src", /output=svembed/);
  await expect(bareStreet).toHaveAttribute("src", /cbll=33\.5,-112\.1/);
  const streetFit = await bareStreet.evaluate((node) => {
    const hero = node.closest(".hero-frame");
    if (!hero) return null;
    const box = node.getBoundingClientRect();
    const frame = hero.getBoundingClientRect();
    return { covers: box.width >= frame.width - 1 && box.height >= frame.height - 1, height: box.height };
  });
  expect(streetFit?.covers).toBe(true);
  expect(streetFit?.height ?? 0).toBeGreaterThan(phone ? 220 : 160);
  await bareStreet.evaluate((node) => new Promise((resolve) => {
    node.addEventListener("load", () => resolve(true), { once: true });
    window.setTimeout(() => resolve(false), 1500);
  }));
  await expect(card.getByRole("region", { name: "Opportunity register recommendation" })).toContainText("Acquisition priority #1");
  if (phone) {
    const placed = await card.getByRole("tabpanel", { name: "Overview" }).evaluate((panel) => {
      const frame = panel.querySelector(".hero-frame")?.getBoundingClientRect();
      const sheet = panel.closest(".drawer")?.getBoundingClientRect();
      const brief = panel.querySelector("[aria-label='Opportunity register recommendation']")?.getBoundingClientRect();
      if (!frame || !sheet || !brief) return null;
      return {
        fits: frame.left >= sheet.left - 1 && frame.right <= sheet.right + 1,
        clear: frame.bottom <= brief.top + 1,
      };
    });
    expect(placed?.fits).toBe(true);
    expect(placed?.clear).toBe(true);
    await card.screenshot({ path: "review-shots/overview-phone-390-street.png", animations: "disabled" });
  }
  await card.screenshot({ path: `/opt/cursor/artifacts/overview-${phone ? "phone" : "desktop"}-street.png`, animations: "disabled" });
  await card.getByRole("tab", { name: "Site fit", exact: true }).click();
  await card.locator("details.record-imagery summary").click();
  await expect(page.getByTestId("site-photos").getByRole("tab", { name: "Aerial" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("street-view-frame")).toHaveCount(0);

  await page.goto(`/?city=PHX&funnel=pipeline&sheet=full&site=${blankId}`, { waitUntil: "domcontentloaded" });
  const blank = card.getByRole("tabpanel", { name: "Overview" }).getByRole("region", { name: "Site picture" });
  await expect(blank.getByText("No site photos yet")).toBeVisible();
  await expect(blank.locator("img")).toHaveCount(0);
  await expect(blank.getByTestId("overview-street-frame")).toHaveCount(0);
});

test("the overview frame skips a broken photo and uses the next one", async ({ page }) => {
  await install(page);
  await page.route("**" + building, route => route.fulfill({ status: 404, body: "missing" }));
  await page.goto(`/?city=PHX&funnel=pipeline&sheet=full&site=${photoId}`, { waitUntil: "domcontentloaded" });
  const picture = page.locator("aside.site-record").getByRole("region", { name: "Site picture" });
  await expect(picture.getByRole("tab", { name: /^Photos/ })).toHaveAttribute("aria-selected", "true");
  await expect(picture.getByRole("tab", { name: "Street View" })).toBeVisible();
  await expect(picture.locator(".hero-still img")).toHaveAttribute("src", listing);
  await expect(picture.getByRole("tab", { name: "Photos · 2" })).toBeVisible();
  await expect(picture.getByText("Photo did not load")).toHaveCount(0);
  await picture.locator(".hero-still").click();
  const dialog = page.getByRole("dialog", { name: "Site photos" });
  await expect(dialog.locator("img")).toHaveAttribute("src", listing);
  await expect(dialog.getByText("Photo did not load")).toHaveCount(0);
  await expect(picture.locator(".hero-still img")).toHaveAttribute("src", listing);
});

test("the overview frame uses Street View when every filed photo fails", async ({ page }) => {
  await install(page);
  const miss = (route: import("@playwright/test").Route) => route.fulfill({ status: 404, body: "missing" });
  await page.route("**" + building, miss);
  await page.route("**" + overhead, miss);
  await page.route("**" + listing, miss);
  await page.goto(`/?city=PHX&funnel=pipeline&sheet=full&site=${photoId}`, { waitUntil: "domcontentloaded" });
  const picture = page.locator("aside.site-record").getByRole("region", { name: "Site picture" });
  await expect(picture.getByRole("tab", { name: "Street View" })).toHaveAttribute("aria-selected", "true");
  await expect(picture.getByRole("tab", { name: /^Photos/ })).toHaveCount(0);
  await expect(picture.getByTestId("overview-street-frame")).toBeVisible();
  await expect(picture.getByText("Photo did not load")).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "Site photos" })).toHaveCount(0);
});
