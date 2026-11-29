import { expect, test, type Page } from "@playwright/test";

const activeId = "PIPE-PHX-9011";
const filedId = "PIPE-PHX-9012";

async function mockWorkspace(page: Page) {
  const fc = (features: unknown[] = []) => ({type:"FeatureCollection", features});
  const rows = [activeId, filedId].map((id,index) => ({
    type:"Feature", geometry:{type:"Point",coordinates:[-112 + index/100,33.5]},
    properties:{deal_id:id, name:index ? "Sample service parcel" : "Sample acquisition parcel", kind:"pipeline",
      business_type:"Car wash", address:"Example parcel", broker:"", firm:"", listing_url:"", city:"PHX",
      stage:index ? "Dropped" : "1 Desk screen", stage_group:index ? "dropped" : "desk", pipelineTrack:index ? "filed" : "charging",
      service_area_class:"inside", description:"", universe_id:"", listed:false}
  }));
  const sites = [0,1].map(index => ({type:"Feature",geometry:{type:"Point",coordinates:[-112 + index/100,33.5]},
    properties:{site_id:"WB-PHX-90"+(30+index),city:"PHX",name:index ? "Sample east parcel" : "Sample west parcel",address:"Example road",apn:"",
      origin:"universe",counts_as_site:true,in_area:true,site_class:"Car wash",business_type:"Car wash",county:"",verification:"pending",
      network_status:"",verdict:"",land_tier:"L4",spare_ac_own:index ? 0.2 : 0,parcel_acres:index ? 1.403 : 0.509,linked_deal_id:""}}));
  const detailRequests: string[]=[];
  await page.route("**/api/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.startsWith("/api/data/sites/")) detailRequests.push(path);
    const json = path === "/api/data/deals" ? fc(rows) : path === "/api/data/funnel" ? {funnel:{stages:[], workbook_as_of:"2026-11-29",workbook_modified_at:"2026-11-29T01:30:00Z"}} :
      path === "/api/data/sites" ? fc(sites) : path === "/api/me" ? {u:"reviewer",actionRole:"reviewer",actionsEnabled:true} :
      path === "/api/queue" ? {items:[{siteId:activeId,city:"PHX",needsApproval:true,snapshot:{name:"Sample acquisition parcel",city:"PHX"}}]} :
      path === "/api/data/nda" ? {records:[]} : path === "/api/data/timeline/summary" ? {records:{}} :
      path === "/api/data/spaces" ? {sites:[]} : path.startsWith("/api/data/") ? fc() : {};
    await route.fulfill({json});
  });
  await page.route("https://tiles.openfreemap.org/**", route => route.abort());
  return detailRequests;
}

test("Compare opens the filtered list and a filed link resolves outside that list", async ({page}, info) => {
  const detailRequests = await mockWorkspace(page);
  await page.goto("/?funnel=pipeline&city=all&view=list",{waitUntil:"commit"});
  const compare = page.getByRole("button",{name:"Compare sites",exact:true});
  await expect(compare).toBeVisible();
  await compare.click();
  await expect(page.getByText(/Select two to four sites in the list/)).toBeVisible();
  await expect(page.getByTestId("scope-count").filter({visible:true}).first()).toContainText("1 site");
  await expect(page.getByTestId("queue-count")).toHaveText("1");
  await expect(page.getByText("Sample acquisition parcel", {exact:true}).first()).toBeVisible();
  if (process.env.UI_RECONCILIATION_SHOTS) await page.screenshot({style:"nextjs-portal { display: none; }",path:process.env.UI_RECONCILIATION_SHOTS+"/"+info.project.name+".png"});
  await page.goto("/?funnel=pipeline&city=all&site="+filedId+"&view=list");
  await expect(page.getByRole("heading",{name:"Sample service parcel"}).first()).toBeVisible();
  await expect(page.getByTestId("site-missing")).toHaveCount(0);
  expect(detailRequests).toEqual([]);
  await page.goto("/?funnel=pipeline&city=all&view=list&site=PIPE-PHX-9999");
  await expect(page.getByTestId("site-missing")).toBeVisible();
});

test("the Review button opens the queue counted in the badge, including approval filters", async ({page}) => {
  await mockWorkspace(page);
  await page.goto("/?funnel=pipeline&city=PHX&view=list&qapprove=1");
  await expect(page.getByTestId("queue-count")).toHaveText("1");
  await page.locator(".workspace-jobs .review-launch").click();
  await expect(page.getByTestId("review-position")).toContainText("1 of 1");
  await page.getByTestId("review-position").click();
  await expect(page.getByText("Sample acquisition parcel", {exact:true}).last()).toBeVisible();
});

test("an unavailable basemap on first load presents the site list and retry", async ({page},info) => {
  await mockWorkspace(page);
  await page.route("https://tiles.openfreemap.org/styles/positron",route => route.fulfill({json:{
    version:8, sources:{base:{type:"raster",tiles:["https://tiles.example.invalid/{z}/{x}/{y}.png"],tileSize:256}},
    layers:[{id:"base",type:"raster",source:"base"}]
  }}));
  let failedTiles = 0;
  await page.route("https://tiles.example.invalid/**",route => { failedTiles++; return route.abort(); });
  await page.goto("/?funnel=pipeline&city=all");
  await expect(page.getByText("Map unavailable. Showing your site list.")).toBeVisible({timeout:30000});
  await expect(page.getByText("Sample acquisition parcel",{exact:true}).first()).toBeVisible();
  await expect(page.getByRole("button",{name:"Retry map",exact:true})).toBeVisible();
  const canDraw = await page.evaluate(() => Boolean(document.createElement("canvas").getContext("webgl2")));
  if (canDraw) expect(failedTiles).toBeGreaterThan(0);
  if (process.env.UI_RECONCILIATION_SHOTS) await page.screenshot({style:"nextjs-portal { display: none; }",path:process.env.UI_RECONCILIATION_SHOTS+"/"+info.project.name+"-map.png"});
});

test("Universe and Compare distinguish total parcel area from spare land", async ({page},info) => {
  await mockWorkspace(page);
  const path = "/?city=PHX&stage=universe&funnel=universe&view=list";
  await page.goto(path);
  await expect(page.getByText("Sample west parcel",{exact:true}).first()).toBeVisible();
  if (info.project.name === "desktop") {
    const east = page.locator('[data-site-row="WB-PHX-9031"]');
    await expect(east.locator('[data-col="parcel"]')).toContainText("1.403 ac");
    await expect(east.locator('[data-col="spare"]')).toContainText("8,712 sq ft");
  } else {
    await expect(page.getByText(/Spare land 8,712 sq ft/)).toBeVisible();
  }
  await page.goto(path+"&compare=WB-PHX-9030|WB-PHX-9031");
  const row = page.locator("#comparison-facts tr").filter({has:page.getByRole("rowheader",{name:"Parcel area"})});
  await expect(row).toContainText("0.509 ac");
  await expect(row).toContainText("1.403 ac");
  const open = page.locator("#comparison-facts tr").filter({has:page.getByRole("rowheader",{name:"Open land"})});
  await expect(open).toContainText("8,712 sq ft");
});

test("a workspace retry recovers required data and allows an unavailable layer to be retried separately", async ({ page }) => {
  await mockWorkspace(page);
  let failDeals = true;
  let failListings = true;
  await page.route("**/api/data/deals", route =>
    failDeals ? route.fulfill({ status: 503 }) : route.fallback()
  );
  await page.route("**/api/data/unscreened", route =>
    failListings ? route.fulfill({ status: 503 }) : route.fallback()
  );

  await page.goto("/?funnel=pipeline&city=PHX&view=list");
  await expect(page.getByRole("main").getByRole("alert")).toHaveText("Your workspace could not be loaded.");
  failDeals = false;
  await page.getByRole("button", { name: "Retry workspace" }).click();
  const warning = page.getByRole("status").filter({ hasText: "Unavailable · unscreened listings" });
  await expect(warning).toBeVisible();
  await expect(page.getByTestId("scope-count").filter({ visible: true }).first()).toContainText("1 site");

  failListings = false;
  const recovered = page.waitForResponse(response =>
    new URL(response.url()).pathname === "/api/data/unscreened" && response.ok()
  );
  await warning.getByRole("button", { name: "Retry" }).click();
  await recovered;
  await expect(warning).toHaveCount(0);
  await expect(page.getByTestId("scope-count").filter({ visible: true }).first()).toContainText("1 site");
});
