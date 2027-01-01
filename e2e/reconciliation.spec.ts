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
  if (info.project.name === "mobile") await page.getByRole("navigation",{name:"Acquisition workspace"}).getByRole("button",{name:"More",exact:true}).click();
  const compare = page.getByRole("button",{name:"Compare sites",exact:true}).or(page.getByRole("menuitem",{name:"Compare",exact:true}));
  await expect(compare).toBeVisible();
  await compare.click();
  await expect(page.getByText(/Select 2 to 4 sites/)).toBeVisible();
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
  await expect(page.getByRole("main").getByRole("alert")).toHaveText("Your workspace could not be loaded.", { timeout: 30_000 });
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

test("site visit broker follow-up reopens native work before proposing a separate request", async ({page}) => {
  await mockWorkspace(page);
  const route = "/?site=" + activeId + "&panel=visit&sheet=full";
  const status = {enabled:true, actionRole:"reviewer", username:"reviewer"};
  await page.route("**/api/actions/status", item => item.fulfill({json:status}));
  await page.route("**/api/actions/accounts", item => item.fulfill({json:{accounts:[{id:"reviewer", name:"Example reviewer"}]}}));
  const recommendation = {siteId:activeId,city:"PHX",rank:1,status:"recommended",reasons:["Review the side aisle"],nextCheck:"Confirm access",alternatives:[]};
  await page.route("**/api/data/selection-review*", item => item.fulfill({json:{rows:[{id:activeId,city:"PHX",name:"Sample acquisition parcel",mapped:true}],visitRecommendations:[recommendation]}}));

  const row = {id:activeId,city:"PHX",name:"Sample acquisition parcel",mapped:true};
  await page.route("**/api/actions/field-visits*", item => item.fulfill({json:{visits:{},canChoose:true,canCoordinate:true,row,recommendation}}));
  const base = {targetKind:"deal",targetId:activeId,field:"proposed_next_step",detail:"work_item",title:"Review existing access request",
    proposedValue:"Review existing access request",reason:"",createdAt:"2026-10-01T12:00:00Z",authorId:"reviewer",
    ownerId:"reviewer",ownerName:"Example reviewer",doneAt:null,targetOn:"2026-10-22",blockers:[]};
  const items = [
    {...base,id:"open-example",status:"agreed_waiting",title:"Confirm access drawings",blockers:[
      {id:"blocker-example",kind:"hold",label:"Entrance drawing",party:"Listing office",askedOn:"2026-10-06",followUpOn:"2026-10-14",closed:false}]},
    {...base,id:"approved-example",status:"accepted",decidedAt:"2026-10-02T12:00:00Z",decidedBy:"reviewer"},
  ];
  let writes = 0;
  await page.route("**/api/actions/suggestions*", async item => {
    const request = item.request();
    if (request.method() === "POST") {
      const command = request.postDataJSON();
      expect(command).toMatchObject({targetKind:"deal",targetId:activeId,field:"proposed_next_step",detail:"work_item"});
      expect(request.headers()["idempotency-key"]).toBeTruthy();
      writes++;
      const saved = {...base,...command,id:"new-example",status:"open"};
      items.unshift(saved);
      return item.fulfill({status:201,json:{suggestion:saved}});
    }
    return item.fulfill({json:{suggestions:items,needs:[{kind:"document_request",refId:"document-example",label:"Entrance plan",party:"reviewer",askedOn:"2026-10-10",followUpOn:null}]}});
  });

  await page.goto(route);
  const work = page.getByRole("region",{name:"Broker follow-up work"});
  await work.getByRole("button",{name:"Review broker follow-up work"}).click();
  await expect(work.getByText(/Entrance plan.*Filed 2026-10-10/)).toBeVisible();
  await expect(work.getByText(/Entrance drawing.*Asked 2026-10-06.*Follow up 2026-10-14/)).toBeVisible();
  await work.getByRole("link",{name:"Review existing access request"}).click();
  await expect(page.getByTestId("next-step").getByText("Approved",{exact:true})).toBeVisible();
  await expect(page.getByTestId("next-step").getByText("Next: Review existing access request")).toBeVisible();
  expect(writes).toBe(0);

  await page.goto(route);
  await work.getByRole("button",{name:"Review broker follow-up work"}).click();
  await work.getByRole("button",{name:"Plan broker follow-up"}).click();
  const form = page.getByTestId("next-step-form");
  await expect(form.getByLabel("Title",{exact:true})).toHaveValue("Check broker permission for a site visit");
  expect(writes).toBe(0);
  await form.getByLabel("Title",{exact:true}).fill("Check visit access for a different parcel area");
  await form.getByRole("button",{name:"Submit for approval"}).click();
  await expect.poll(() => writes).toBe(1);
  await page.goto(route);
  await work.getByRole("button",{name:"Review broker follow-up work"}).click();
  await expect(work.getByRole("link",{name:"Check visit access for a different parcel area"})).toBeVisible();
});
