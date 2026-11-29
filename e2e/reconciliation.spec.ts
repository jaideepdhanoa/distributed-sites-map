import { expect, test } from "@playwright/test";

const activeId = "PIPE-PHX-9011";
const filedId = "PIPE-PHX-9012";

test("Compare opens the filtered list and a filed link resolves outside that list", async ({page}, info) => {
  const fc = (features: unknown[] = []) => ({type:"FeatureCollection", features});
  const rows = [activeId, filedId].map((id,index) => ({
    type:"Feature", geometry:{type:"Point",coordinates:[-112 + index/100,33.5]},
    properties:{deal_id:id, name:index ? "Sample service parcel" : "Sample acquisition parcel", kind:"pipeline",
      business_type:"Car wash", address:"Example parcel", broker:"", firm:"", listing_url:"", city:"PHX",
      stage:index ? "Dropped" : "1 Desk screen", stage_group:index ? "dropped" : "desk", pipelineTrack:index ? "filed" : "charging",
      service_area_class:"inside", description:"", universe_id:"", listed:false}
  }));
  const detailRequests: string[]=[];
  await page.route("**/api/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.startsWith("/api/data/sites/")) detailRequests.push(path);
    const json = path === "/api/data/deals" ? fc(rows) : path === "/api/data/funnel" ? {funnel:{stages:[], workbook_as_of:"2026-11-29",workbook_modified_at:"2026-11-29T01:30:00Z"}} :
      path === "/api/me" ? {u:"reviewer",actionRole:"reviewer",actionsEnabled:true} :
      path === "/api/queue" ? {items:[{siteId:activeId,city:"PHX",snapshot:{name:"Sample acquisition parcel",city:"PHX"}}]} :
      path === "/api/data/nda" ? {records:[]} : path === "/api/data/timeline/summary" ? {records:{}} :
      path === "/api/data/spaces" ? {sites:[]} : path.startsWith("/api/data/") ? fc() : {};
    await route.fulfill({json});
  });
  await page.route("https://tiles.openfreemap.org/**", route => route.abort());
  await page.goto("/?funnel=pipeline&city=all&view=list");
  const compare = page.getByRole("button",{name:"Compare sites",exact:true});
  await expect(compare).toBeVisible();
  await compare.click();
  await expect(page.getByText(/Select two to four sites in the list/)).toBeVisible();
  await expect(page.getByTestId("scope-count").filter({visible:true}).first()).toContainText("1 site");
  await expect(page.getByTestId("queue-count")).toHaveText("1");
  await expect(page.getByText("Sample acquisition parcel", {exact:true}).first()).toBeVisible();
  if (process.env.UI_RECONCILIATION_SHOTS) await page.screenshot({path:process.env.UI_RECONCILIATION_SHOTS+"/"+info.project.name+".png"});
  await page.goto("/?funnel=pipeline&city=all&site="+filedId+"&view=list");
  await expect(page.getByRole("heading",{name:"Sample service parcel"}).first()).toBeVisible();
  await expect(page.getByTestId("site-missing")).toHaveCount(0);
  expect(detailRequests).toEqual([]);
  await page.goto("/?funnel=pipeline&city=all&view=list&site=PIPE-PHX-9999");
  await expect(page.getByTestId("site-missing")).toBeVisible();
});
