import { spaceMapColors } from "../lib/spaces/mapColors";
import { expect, test, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import type { Map as SiteMap } from "maplibre-gl";
import { sampleStatement } from "../lib/pnl/fixture";
import { acquisitionShortlist } from "../lib/reviewNavigation";
import { amounts } from "../lib/charging/model";
import type { DealFeature } from "../lib/types";

const first = "PIPE-PHX-9001";
const other = "PIPE-LAS-9002";
const primary = {route:"Operating acquisition",disposition:"Shortlist",rank:1,rationale:"Check the operating yard.",next:"Measure the service aisle.",
  reviewedOn:"2026-01-01",owner:"Reviewer (proposed)",revisitOn:"2026-01-12",evidence:"https://example.org/review",offering:null};
const visitPlan = {decision:"Confirm access",reason:"Outdoor stalls do not fit. Test whether a service bay can be converted.",
  beforeVisit:"Confirm access during peak hours.", commercial:"Confirm current earnings.", power:"Ask for a service reading.",
  fieldwork:"Measure the aisle.",scenario:"Compare the layouts.",basis:"Illustrative inputs.",beforeLoi:"Confirm the property rights."};
const coverage = {reviewedOn:"2026-01-01",countyStatus:"Address matched",county:"The example address matches the parcel.",
  countySource:"https://example.org/parcel",spaceStatus:"Needs measurement",space:"Measure the example aisle.",
  layoutSource:"/space-review",financeStatus:"Terms needed",finance:"Confirm the lease terms.",
  next:"Measure the aisle.",source:"https://example.org/evidence",cases:[]};
const review = {name:"Example service yard", primary, alternatives:[], visitPlan, coverage};
const sites = [{id:first,city:"PHX",name:review.name},{id:other,city:"LAS",name:"Example repair shop"}];

async function fixtures(page: Page) {
  await page.route("https://tiles.openfreemap.org/styles/positron", route=>route.fulfill({json:{
    version:8, glyphs:"https://demotiles.maplibre.org/font/{fontstack}/{range}.pbf",sources:{},layers:[{id:"background",type:"background",paint:{"background-color":"#eceee6"}}]}}));
  await page.route("https://demotiles.maplibre.org/**",route=>route.fulfill({contentType:"application/x-protobuf",body:""}));
  const frame = {id:"1234567890abcdef",source:"Illustrative plan",width:400,height:260,kind:"site-plan",date:"",bounds:[-112.01,33.41,-112.00,33.40]};
  const zones = [{kind:"parking",label:"Test row",points:[[12,20],[52,20],[52,40],[12,40]]}];
  await page.route("**/api/data/space-options?view=map",route=>route.fulfill({json:{reviewsAvailable:true,sites:sites.map(s=>({
    ...s,market:s.city,center:s.city==="PHX"?[-112.005,33.405]:[-115.16,36.15],cohort:"active",revision:"abcdef012345",frame,zones
  }))}}));
  await page.route("**/api/data/space-options?site=*",route=>route.fulfill({json:{assessment:{reviewedOn:"2026-01-01",row:{
    revision:"abcdef012345",baseline:"recorded",recorded:4,image:{...frame,src:"/example-layout.svg"},zones
  }}}}));
  await page.route("**/example-layout.svg",route=>route.fulfill({contentType:"image/svg+xml",body:'<svg xmlns="http://www.w3.org/2000/svg" width="400" height="260"><rect width="400" height="260" fill="#a3afa2"/></svg>'}));
  await page.route("**/api/data/financials/"+first,route=>route.fulfill({json:{pnl:sampleStatement(),pnlDemo:true}}));
  await page.route("**/api/data/deals",route=>route.fulfill({json:{type:"FeatureCollection",features:sites.map(s=>({
    type:"Feature", geometry:{type:"Point",coordinates:s.city==="PHX"?[-112.005,33.405]:[-115.16,36.15]},
    properties:{deal_id:s.id,kind:"pipeline",city:s.city,name:s.name,address:"Example parcel",business_type:"Car Wash",
      stage:"Financial screen",stage_group:"financial",service_area_class:"Inside",opportunityReview:review,
      ...(s.id===first ? {asking_price_display:"$950,000",trade_aadt:28500,trade_washes_1mi:2,
        chargingSpace:{value:"4–6 spaces",basis:"Parking outline estimate",count:4},
        charging:{merit:{action:"Evidence needed",next:"Confirm the layout."},energyScope:"excluded",
          result:{siteCost:7.25,missing:[]},screen:[],selected:null,stale:false}} : {})}
  }))}}));
  await page.route("**/api/data/selection-review",route=>route.fulfill({json:{hasInputs:true,mismatches:0,rows:sites.map((s,i)=>({
    ...s,stage:"Financial screen",priority:"Check space",section:"Operating",review:{...review,primary:{...primary,rank:i+1}}
  }))}}));
}

test("reach the all-market shortlist from home and keyboard search", async ({page})=>{
  await fixtures(page);
  await page.goto("/?city=PHX&funnel=pipeline&view=list");
  const nav=page.getByRole("navigation",{name:"Acquisition workspace"});
  await expect(page.getByRole("heading",{name:"Phoenix pipeline"})).toBeVisible();
  await nav.getByRole("link",{name:"Acquisition shortlist"}).click();
  await expect(page).toHaveURL(url => url.pathname === "/selection-review" && url.searchParams.get("disposition") === "Shortlist" && url.searchParams.get("market") === "PHX");
  await expect(page.getByRole("heading", {name:"Example service yard"})).toBeVisible();
  await expect(page.getByRole("heading", {name:"Example repair shop"})).toHaveCount(0);
  await page.getByRole("button", {name:"Show all markets"}).click();
  await expect(page.getByRole("heading", {name:"Example repair shop"})).toBeVisible();
  await page.goto(acquisitionShortlist+"&scope="+first);
  await expect(page.getByText("Limited to the sites from your pipeline list.",{exact:false})).toBeVisible();
  await expect(page.getByRole("heading",{name:"Example repair shop"})).toHaveCount(0);
  await page.getByRole("button",{name:"Show all active sites"}).click();
  await expect(page.getByRole("heading",{name:"Example repair shop"})).toBeVisible();
  await page.goto("/?city=PHX&funnel=pipeline&view=list");
  await page.getByTestId("scope-search").filter({visible:true}).click();
  const query=page.getByRole("textbox",{name:"Search everything"});
  await query.fill("shortlist"); await query.press("Enter");
  await expect(page).toHaveURL(url=>url.pathname+url.search===acquisitionShortlist);
});

test("open a scoped Spaces catalog and restore the original map camera",async({page})=>{
  await fixtures(page);
  await page.goto("/?funnel=pipeline&city=PHX");
  const mapReady=()=>page.waitForFunction(()=>Boolean((window as Window & {__sitesMap?:SiteMap}).__sitesMap?.getLayer("sites")));
  await mapReady();
  await page.getByRole("button",{name:"Zoom in",exact:true}).click();
  const camera=()=>page.evaluate(()=>{
    const m=(window as unknown as Window & {__sitesMap:SiteMap}).__sitesMap;
    return m ? [...m.getCenter().toArray(),m.getZoom()].map(x=>Number(x.toFixed(3))) : null;
  });
  await page.waitForFunction(()=>!(window as unknown as Window & {__sitesMap:SiteMap}).__sitesMap.isMoving());
  const before=await camera();
  const nearby=page.getByRole("button",{name:/^Nearby sites/});
  await expect(nearby).toBeVisible();
  const spaces=page.getByRole("group",{name:"Map tools"}).getByRole("button",{name:"Spaces"});
  const [nearRect,spaceRect]=await Promise.all([nearby.boundingBox(),spaces.boundingBox()]);
  expect(nearRect && spaceRect && (
    nearRect.x + nearRect.width <= spaceRect.x || spaceRect.x + spaceRect.width <= nearRect.x ||
    nearRect.y + nearRect.height <= spaceRect.y || spaceRect.y + spaceRect.height <= nearRect.y
  )).toBe(true);
  await expect(nearby).toHaveAttribute("aria-expanded",String((page.viewportSize()?.width ?? 0) >= 768));
  await spaces.click();
  await expect(page.getByText("1 space across 1 site")).toBeVisible();
  await page.getByRole("button",{name:"Browse all analyzed sites"}).click();
  await expect(page.getByText("2 spaces across 2 sites")).toBeVisible();
  await page.getByRole("button",{name:/^Example repair shop/}).click();
  await page.getByRole("button",{name:"Browse spaces"}).click();
  await expect(page.getByText("2 spaces across 2 sites")).toBeVisible();
  await page.getByRole("button",{name:"Main map"}).click();
  await mapReady();
  await expect.poll(camera).toEqual(before);
  await expect(page).toHaveURL(url=>url.searchParams.get("city")==="PHX" && !url.searchParams.has("spaces"));
});

test("read the action and open the bounded site-fit thumbnail",async({page},info)=>{
  await fixtures(page);
  await page.goto("/?city=PHX&funnel=pipeline&sheet=full&site="+first);
  const drawer=page.locator("aside.drawer");
  await expect(drawer.getByRole("tab",{name:"Site fit"})).toBeInViewport();
  const brief=drawer.locator(".acquisition-brief");
  await expect(brief).toContainText("Acquisition priority #1");
  await expect(brief).toContainText(visitPlan.decision);
  await drawer.getByText("Review notes and sources",{exact:true}).click();
  await expect(drawer.locator("details[open]").getByText("Before booking "+visitPlan.beforeVisit,{exact:true})).toBeVisible();
  await drawer.getByText("Review notes and sources",{exact:true}).click();
  await expect(drawer.getByText("Cost per charge", {exact:true}).first()).toBeVisible();
  await expect(drawer.getByText("Charging spaces", {exact:true}).first()).toBeVisible();
  await mkdir("review-shots",{recursive:true});
  await brief.screenshot({path:"review-shots/"+info.project.name+"-acquisition-brief.png"});
  await drawer.getByText("Parcel, space and charging evidence",{exact:true}).click();
  await expect(drawer.getByText(coverage.county,{exact:true})).toBeVisible();
  await drawer.getByRole("tab",{name:"Site fit"}).click();
  const thumb=drawer.locator(".space-thumb");
  await expect(thumb).toBeVisible();
  const size=await thumb.evaluate(el=>[el.getBoundingClientRect().height,el.querySelector("svg")!.getBoundingClientRect().height]);
  expect(size[1]).toBeLessThanOrEqual(size[0]+1);
  await drawer.getByRole("button",{name:"Open annotated layout"}).click();
  await expect(drawer.getByRole("button",{name:"Convert outdoor space",exact:true})).toBeVisible();
});

test("open the scoped inventory if a map style is unavailable",async({page})=>{
  await fixtures(page);
  await page.route("https://tiles.openfreemap.org/styles/positron",route=>route.abort());
  await page.goto("/?city=PHX&funnel=pipeline");
  const fallback=page.getByRole("status").filter({hasText:"Map unavailable"});
  await fallback.getByRole("button",{name:"Spaces"}).click();
  await expect(page.getByText("1 space across 1 site")).toBeVisible();
  await page.getByRole("button",{name:"Main map"}).click();
  await expect(fallback.getByRole("button",{name:"Retry map"})).toBeVisible();
});

test("the record keeps its identity while each section shows its own evidence", async ({page}, info) => {
  await fixtures(page);
  await page.goto("/?city=PHX&funnel=pipeline&sheet=full&site="+first);
  const card = page.locator("aside.site-record");
  const overview = card.getByRole("tabpanel", {name:"Overview"});
  await expect(overview.getByRole("heading", {name:"Acquisition priority #1"})).toBeVisible();
  await expect(overview.getByRole("region", {name:"Charging feasibility"})).toContainText("4–6 spaces");
  await expect(overview.getByRole("link", {name:"$7.25"})).toBeVisible();
  await expect(overview.getByTestId("overview-cash")).toContainText("2 of 12 months");
  await expect(overview.locator(".stage-actions, .market-evidence, .fin-entry, .space-options")).toHaveCount(0);
  await expect(card.getByRole("tab", {name:"Overview"})).toHaveAttribute("aria-selected","true");
  await mkdir("review-shots", {recursive:true});
  await page.addStyleTag({content:"nextjs-portal { display:none !important; }"});
  await card.screenshot({path:`review-shots/${info.project.name}-site-record.png`, animations:"disabled"});
  const heading = card.getByRole("heading", {name:review.name,exact:true});
  for (const tab of ["Site fit","Market","Financials","Diligence","Activity"]) {
    await card.getByRole("tab", {name:tab,exact:true}).click();
    const section = card.getByRole("tabpanel", {name:tab,exact:true});
    await expect(section).toBeVisible();
    await expect(card.getByRole("region",{name:"Opportunity register recommendation"})).toHaveCount(0);
    await expect(card.getByRole("tabpanel")).toHaveCount(1);
    await expect(heading).toBeInViewport();
    expect(await section.evaluate(el=>el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  }
  await card.getByRole("tab", {name:"Activity"}).press("Home");
  await expect(overview).toBeVisible();
  await expect(card.getByRole("tab", {name:"Overview"})).toBeFocused();
  await page.reload();
  await expect(heading).toBeVisible();
  await expect(overview).toBeVisible();
  await page.goto("/?city=LAS&funnel=pipeline&sheet=full&site="+other);
  await expect(card.getByRole("heading",{name:"Example repair shop"})).toBeVisible();
  await expect(overview.getByText("No layout estimate")).toBeVisible();
  await expect(overview.getByText("No charging case")).toBeVisible();
});

test("open the released map record and switch evidence sections", async ({page}) => {
  test.skip(process.env.MAP_PRODUCTION_CHECK !== "1", "Runs on the signed-in release.");
  const deals = page.waitForResponse(response => new URL(response.url()).pathname === "/api/data/deals");
  await page.goto("/?city=MIA&funnel=pipeline&site=PIPE-MIA-0080&sheet=full");
  const card = page.locator("aside.site-record");
  const response = await deals;
  expect(response.ok()).toBe(true);
  const data = await response.json() as {features:DealFeature[]};
  const id = new URL(page.url()).searchParams.get("site");
  const record = data.features.find(feature => feature.properties.deal_id === id);
  expect(Boolean(record)).toBe(true);
  const working = record?.properties.charging?.workingLayout;
  await expect(card.getByRole("heading", {level:2}).first()).toBeInViewport();
  const overview = card.getByRole("tabpanel", {name:"Overview"});
  const economics = overview.getByRole("region", {name:working ? "Shared acquisition layout" : "Charging feasibility", exact:true});
  await expect(economics).toBeVisible();
  if (working) {
    if (working.drawingAvailable) {
      const drawing = economics.locator('[aria-label="' + working.stalls + '-stall parcel drawing"] svg');
      await expect(drawing).toBeVisible();
      await expect(drawing.locator(`polygon[fill="${spaceMapColors.stalls}"]`)).toHaveCount(working.stalls);
      const link = economics.getByRole("link", {name:"Open the " + working.stalls + "-stall drawing"});
      const target = new URL((await link.getAttribute("href"))!, page.url());
      expect(target.searchParams.get("spaceSite")).toBe(id);
      expect(target.searchParams.get("mix")).toBe(working.mixId);
    }
    if (working.status === "priced") {
      await expect(economics.locator(".short-case-costs dd")).toHaveText([
        amounts(working.baseCost, 2) + " / charge",
        working.higherCost == null ? "Unpriced" : amounts(working.higherCost, 2) + " / charge",
      ]);
      // The record's cost per charge opens the detailed case at its headline in one click.
      const cost = new URL((await economics.locator(".short-case-costs dd a").first().getAttribute("href"))!, page.url());
      expect(cost.pathname).toBe("/charging");
      expect(cost.searchParams.get("site")).toBe(id);
      expect(cost.searchParams.get("basis")).toBeNull();
      expect(cost.hash).toBe("#cost");
    } else {
      await expect(economics.getByRole("status").filter({hasText:working.reason})).toBeVisible();
    }
  }
  for (const name of ["Site fit","Market","Financials","Diligence","Activity","Overview"]) {
    await card.getByRole("tab", {name,exact:true}).click();
    await expect(card.getByRole("tabpanel", {name,exact:true})).toBeVisible();
    expect(await card.getByRole("tabpanel").count()).toBe(1);
  }
});

test("service diligence stays outside the default pipeline count and remains selectable", async ({page},info)=>{
  await fixtures(page);
  await page.route("**/api/data/deals",route=>route.fulfill({json:{type:"FeatureCollection",
    features:sites.map((s,i)=>({type:"Feature",geometry:{type:"Point",coordinates:[-112,33.4]},properties:{
      deal_id:s.id,kind:"pipeline",city:"PHX",name:s.name,stage:"Financial screen",stage_group:"financial",
      business_type:i?"Car Wash":"Convenience store",is_c_store:!i,service_area_class:"Inside",pipelineTrack:i?"service":"charging"}}))}}));
  await page.goto("/?city=PHX&funnel=pipeline&view=list&pstage=all");
  await expect(page.locator(".shell")).toHaveAttribute("data-list-count","1");
  const scope=page.locator(".workspace-scope:visible").first();
  await scope.click();
  const category=page.getByRole("group",{name:"Pipeline category"});
  await expect(category.getByRole("button",{name:"Live pipeline"})).toHaveAttribute("aria-pressed","true");
  await expect(category.getByRole("button",{name:"Service diligence"})).toHaveAttribute("aria-pressed","false");
  await mkdir("review-shots",{recursive:true});
  await page.screenshot({path:"review-shots/pipeline-category-"+info.project.name+".png"});
  await category.getByRole("button",{name:"Service diligence"}).click();
  await expect(page).toHaveURL(/track=service/);
  await expect(page.locator(".shell")).toHaveAttribute("data-list-count","1");
  await page.reload();
  await expect(page.locator(".shell")).toHaveAttribute("data-list-count","1");
  await expect(page.locator(".workspace-scope:visible").first()).toContainText("Service diligence");
  await page.goto("/?city=PHX&funnel=pipeline&view=list&pstage=all");
  await expect(page.locator(".shell")).toHaveAttribute("data-list-count","1");
  await expect(page.locator(".workspace-scope:visible").first()).not.toContainText("Service diligence");
});
