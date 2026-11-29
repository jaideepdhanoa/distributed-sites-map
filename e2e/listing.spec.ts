import { expect, test } from "@playwright/test";

const fixtureFolder = "https://drive.google.com/drive/folders/exampleListingFixture";
const fixturePhoto = "/api/data/photos/" + "a".repeat(20) + ".jpg";
const photo = { role: "building", visibility: "map", view_url: fixturePhoto };
const site = {
  site_id: "MIA-U9401", city: "MIA", name: "Example listing fixture", address: "4 Example Way",
  origin: "universe", in_area: true, linked_deal_id: "PIPE-MIA-9404", folder_url: fixtureFolder, photos: [photo],
};
const sourceExamples = [
  { deal_id: "PIPE-PHX-9401", listing_url: "https://example.test/listing/1" },
  { deal_id: "PIPE-PHX-9402", listing_url: "" },
  { deal_id: "PIPE-PHX-9403", listing_url: "https://example.test/listing/3", listing_removed: true },
  { deal_id: site.linked_deal_id, city: "MIA", listing_url: "https://example.test/listing/4",
    universe_id: site.site_id, folder_url: fixtureFolder, photos: [photo], trade_aadt: 14567,
    street_view_url: "https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=25.8,-80.2" },
];
const feature = (properties: object) => ({ type: "Feature", properties,
  geometry: { type: "Point", coordinates: [-80.2, 25.8] } });
const deals = sourceExamples.map(row => feature({ kind: "pipeline", city: "PHX", stage: "1 Desk screen",
  stage_group: "desk", listed: true, photos: [], broker: "", firm: "", name: "Example workshop", ...row }));

test.beforeEach(async ({page}) => {
  await page.route("**/api/data/deals", route => route.fulfill({ json: { type: "FeatureCollection", features: deals } }));
  await page.route("**/api/data/sites", route => route.fulfill({ json: { type: "FeatureCollection", features: [feature(site)] } }));
  await page.route("**/api/data/sites/" + site.site_id, route => route.fulfill({ json: feature(site) }));
  await page.route("**/api/data/financials/" + site.linked_deal_id, route => route.fulfill({ json: {
    workbookStep: { text: "Review the sample invoice count.", owner: "Example Agent", due: "2026-01-15" },
  } }));
  await page.route("**" + fixturePhoto, route => route.fulfill({ contentType: "image/svg+xml",
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"><rect width="2" height="2" fill="red"/></svg>' }));
});

test("original listing is readable in the property sources, including when none is on file", async ({ page }) => {
  await page.goto("/?funnel=pipeline&view=list&site=PIPE-PHX-9401");
  await page.locator("aside.drawer").getByText("Property, contacts and sources",{exact:true}).click();
  const link = page.getByTestId("listing-link");
  await expect(link).toBeVisible();
  await expect(link).toHaveAccessibleName("Listing ↗");
  await expect(link).toHaveAttribute("target", "_blank");

  await page.goto("/?funnel=pipeline&view=list&site=PIPE-PHX-9402");
  await page.locator("aside.drawer").getByText("Property, contacts and sources",{exact:true}).click();
  await expect(page.getByTestId("listing-link")).toHaveText("No listing on file");
  await expect(page.getByTestId("listing-link")).not.toHaveAttribute("href", /.+/);

  await page.goto("/?funnel=pipeline&view=list&site=PIPE-PHX-9403");
  await page.locator("aside.drawer").getByText("Property, contacts and sources",{exact:true}).click();
  await expect(page.getByTestId("listing-link")).toHaveAccessibleName("Listing ↗");
  await expect(page.getByTestId("listing-link")).toHaveAttribute("title", "May be removed");
});

test("a deal with a site folder shows it next to the map and listing links", async ({ page }) => {
  await page.goto("/?funnel=pipeline&view=list&site=PIPE-MIA-9404");
  await page.locator("aside.drawer").getByText("Property, contacts and sources",{exact:true}).click();
  const folder = page.getByTestId("site-folder-link");
  await expect(folder).toBeVisible();
  await expect(folder).toHaveAccessibleName("Site folder ↗");
  await expect(folder).toHaveAttribute("href", fixtureFolder);
  await expect(folder).toHaveAttribute("target", "_blank");
  await expect(page.getByTestId("map-link")).toHaveText("Map ↗");
  await expect(page.getByTestId("street-view-link")).toHaveText("Street View ↗");
  await expect(page.getByTestId("listing-link")).toHaveAccessibleName("Listing ↗");
  await expect(page.getByTestId("overview-cash")).toBeVisible();
  await expect(page.getByTestId("card-numbers")).toContainText("vehicles/day");
  await page.getByRole("tab", {name:"Diligence",exact:true}).click();
  const step = page.getByTestId("workbook-step");
  await expect(step).toBeVisible();
  await expect(step).not.toContainText(/\b[RT]-\d{2,4}\b/);
  const more = step.getByRole("button", { name: "Show full note" });
  if (await more.count()) await more.click();
  await expect(step).toContainText("sample invoice count");
  await expect(page.locator("aside.drawer")).not.toContainText("Broker contacted");
  await expect(page.locator("aside.drawer")).not.toContainText("Not a fit");
  await expect(page.locator("aside.drawer")).not.toContainText("Not required");
  if ((page.viewportSize()?.width ?? 1440) < 768 && !page.url().includes("sheet=")) {
    const opened = new URL(page.url());
    opened.searchParams.set("sheet", "full");
    await page.goto(opened.toString());
  }
  await page.getByTestId("panel-tab-numbers").click();
  const figures = page.getByTestId("key-strip");
  await expect(figures).toBeVisible();
  await expect(figures).toContainText("Open land");
  await expect(figures).toContainText("Earlier stall estimate");
  await expect(figures).toContainText("Space");
  await expect(figures).toContainText("Power");
  await expect(figures).toContainText("Supporting market and financial figures");
  if ((page.viewportSize()?.width ?? 1440) < 768) {
    const next = new URL(page.url());
    next.searchParams.set("sheet", "half");
    await page.goto(next.toString());
  }
  const imagery = page.locator("details.record-imagery");
  await expect(imagery).not.toHaveAttribute("open", "");
  await imagery.locator("summary").click();
  const photos = page.getByTestId("site-photos");
  await expect(photos).toBeVisible();
  const thumb = page.getByTestId("photo-thumb").first();
  await expect(thumb).toBeVisible();
  await expect(thumb.locator("img")).toHaveAttribute("src", /^\/api\/data\/photos\/[a-f0-9]{20}\.jpg$/);


  const narrow = (page.viewportSize()?.width ?? 1440) < 768;
  await page.goto(`/?view=list&site=MIA-U9401${narrow ? "&sheet=half" : ""}`);
  await page.locator("aside.drawer").getByText("Property, contacts and sources",{exact:true}).click();
  const siteFolder = page.getByTestId("site-folder-link");
  await expect(siteFolder).toBeVisible();
  await expect(siteFolder).toHaveAttribute("href", fixtureFolder);
  await page.getByRole("tab", {name:"Site fit",exact:true}).click();
  await expect(imagery).not.toHaveAttribute("open", "");
  await imagery.locator("summary").click();
  await expect(page.getByTestId("site-photos")).toBeVisible();
});
