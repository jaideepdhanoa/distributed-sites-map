import { spaceMapColors } from "../lib/spaces/mapColors";
import {mapChargingRangeMatches} from "../scripts/map-charging-range.cjs";
import {headlineFootprint} from "../lib/charging/calibration";
import {listScreen} from "../lib/charging/listScreen";
import {preliminaryCost} from "../lib/charging/preliminary";
import type {DealProps} from "../lib/types";
import type {PurchaseAssumptions} from "../lib/purchaseReview";
import {amounts,annualRecovery} from "../lib/charging/model";
import {screenLedger,type LedgerBasis} from "../lib/charging/screenLedger";
import {test,expect,type Page} from "@playwright/test";
import {mkdir} from "node:fs/promises";
import {calculate,initialCase,modelVersion,type SavedCase} from "../lib/charging/model";
import type {SelectionRow} from "../lib/selection/screen";

test("try an unpriced upgrade directly in the detailed ledger",async({page})=>{
  const site={deal_id:"PIPE-PHX-9998",name:"Example shop with open power terms",asking_price:500000};
  await page.route("**/api/actions/charging?site=*",route=>route.fulfill({json:{site,source:"example-revision",history:[],canWrite:true}}));
  await page.goto("/charging?site="+site.deal_id+"&view=explain&basis=detail");
  const detail=page.getByRole("region",{name:"Cost per charge explanation"});
  const slider=detail.getByRole("slider",{name:"Utility upgrade cost ($) · trial",exact:true});
  await expect(slider).toHaveAttribute("aria-valuetext","Unset. Choose a trial value.");
  await slider.focus();
  await expect(detail.getByRole("button",{name:/^Type exact Utility upgrade cost/})).toContainText("Set value");
  await slider.press("ArrowRight");
  await expect(slider).not.toHaveAttribute("aria-valuetext","Unset. Choose a trial value.");
  await detail.getByRole("button",{name:"Discard trial"}).click();
  await expect(slider).toHaveAttribute("aria-valuetext","Unset. Choose a trial value.");
});

test("edit, save, reopen and compare a charging case",async({page},info)=>{
  const site={deal_id:"PIPE-PHX-9998",name:"Example wash and service",asking_price:500000,bays_that_fit:6};
  const source="aaaaaaaaaaaaaaaaaaaaaaaa", inputs=initialCase(site);
  Object.assign(inputs.values,{stalls:6,supply:500,load:100,charger:75,dwell:35,energy:42,efficiency:90,uptime:95,
    demand:5,peak:6,peakCover:6,shortfall:55,posts:1,wage:24,build:600000,upgrade:80000,cash:50000,fixed:25000,
    tax:1,rate:10,closing:2,years:10,depot:12});
  inputs.values.conversion=18000;
  inputs.evidence.stalls={status:"verified",source:"Measured example plan and aisle",date:"2026-11-01"};
  inputs.openEarly="2027-03-01";inputs.openLate="2027-04-01";inputs.depotDate="2027-08-01";
  inputs.comparator="local";inputs.rights="controlled";inputs.rightsSource="Illustrative site plan";inputs.rightsDate="2026-11-01";
  const original:SavedCase={id:"00000000-0000-4000-8000-000000000099",revision:1,author:"Example reviewer",
    name:"Paid coverage",at:"2026-11-01T18:00:00Z",sourceRevision:source,model:modelVersion,inputs,result:calculate(inputs),selected:true};
  let history=[original],latest=source;
  await page.route("**/api/actions/charging?site=*",async route=>{
    if(route.request().method()==="POST"){
      const d=route.request().postDataJSON();
      history=[{...original,id:d.id,revision:d.base+1,name:d.name,sourceRevision:latest,inputs:d.inputs,result:calculate(d.inputs),selected:d.select},
        ...history.map(r=>({...r,selected:d.select?false:r.selected}))];
      await route.fulfill({json:{history}});return;
    }
    await route.fulfill({json:{site,source:latest,history,canWrite:true}});
  });
  const url="/charging?site="+site.deal_id;
  inputs.evidence.conversion={status:"quoted",source:"Synthetic contractor quote",date:"2026-11-01",url:"https://example.org/contractor-estimate"};
  await page.goto(url+"&view=explain&case="+original.id+"%3A1");
  const explanation=page.getByRole("region",{name:"Cost per charge explanation"});
  await expect(explanation).toBeVisible();
  await expect(explanation.getByText("Annual costs and retained cash",{exact:true})).toBeVisible();
  // The input appears in the sensitivities and in its evidence group; open the evidence row.
  await explanation.getByRole("button",{name:"Additional conversion works ($ once)",exact:true}).last().click();
  await expect(explanation).toContainText("Synthetic contractor quote");
  await expect(explanation.getByRole("link",{name:"Open source document"})).toHaveAttribute("href","https://example.org/contractor-estimate");
  await explanation.getByLabel("Trial value").fill("72000");
  await explanation.getByRole("button",{name:"Apply trial"}).click();
  await expect(explanation).toContainText("Scenario override");
  await expect(explanation).toContainText("Before trial");
  await mkdir("review-shots",{recursive:true});
  const capturePrefix="review-shots/"+info.project.name+"-"+(process.env.MAP_DEPLOYED_PREVIEW?"deployed-":"");
  await explanation.getByRole("region",{name:"Try a change"}).screenshot({path:capturePrefix+"charging-source.png",animations:"disabled"});
  await page.getByLabel("Scenario name",{exact:true}).fill("Trial conversion");
  await page.getByRole("button",{name:"Save named scenario"}).click();
  await expect(page.getByRole("status")).toContainText("Saved Trial conversion");
  expect(history.find(r=>r.selected)?.name).toBe("Paid coverage");
  await page.reload();
  await expect(page.getByLabel("Scenario name",{exact:true})).toHaveValue("Trial conversion");
  await explanation.getByLabel("Inspect an input or try a change").selectOption("conversion");
  await expect(explanation).toContainText("Synthetic contractor quote");
  await explanation.getByRole("button",{name:"Review source and date"}).click();
  await expect(page.getByLabel("Recorded source value")).toHaveValue("18000");
  await page.getByRole("button",{name:"Explanation",exact:true}).click();
  await expect(explanation.getByText("What limits completed charges?",{exact:true})).toBeVisible();
  const overflowing=await explanation.evaluate(el=>{
    const right=el.getBoundingClientRect().right+1;
    return Array.from(el.querySelectorAll("*")).filter(node=>node.getBoundingClientRect().right>right).map(node=>node.tagName+"."+node.className).slice(0,8);
  });
  expect(overflowing).toEqual([]);
  await mkdir("review-shots",{recursive:true});
  await page.getByRole("heading",{name:site.name}).scrollIntoViewIfNeeded();
  const screenshotName=info.project.name+"-"+(process.env.MAP_DEPLOYED_PREVIEW?"deployed-":"")+"charging-explanation.png";
  await page.screenshot({path:"review-shots/"+screenshotName,animations:"disabled"});
  await page.goto(url+"&view=edit");
  const editor=page.getByRole("region",{name:"Charging economics editor"});
  const metric=editor.locator(".charging-metrics");
  await expect(metric).toContainText("Local depot per charge");
  await expect(page.getByLabel("Host coverage hours per weekday",{exact:true})).toHaveValue("0");
  await mkdir("review-shots",{recursive:true});
  const name="review-shots/"+info.project.name+"-"+(process.env.MAP_DEPLOYED_PREVIEW?"deployed-":"")+"charging-parity.png";
  await page.screenshot({path:name,animations:"disabled"});
  await page.getByRole("button",{name:"Start a conversion downside case"}).click();
  await page.getByLabel("Additional conversion works ($ once)",{exact:true}).fill("50000");
  await page.getByLabel("Host coverage hours per weekday",{exact:true}).fill("5");
  await expect(page.getByLabel("Moove coverage hours per weekday",{exact:true})).toHaveValue("19");
  await page.getByLabel("Case name",{exact:true}).fill("Weekday host");
  await page.getByText("Site decision and joint downside",{exact:true}).click();
  await page.getByLabel("Dispatch pool identifier").fill("Example south peak");
  await page.getByLabel("Residual charges per peak shift",{exact:true}).fill("0");
  await page.getByLabel("Downside · Annual charging upkeep, insurance and supervision ($)",{exact:true}).fill("30000");
  await page.getByLabel("Market valuation date").fill("2027-01-01");
  await page.getByText("Additional network cash flows",{exact:true}).click();
  await page.getByRole("button",{name:"Add cash schedule"}).click();
  await page.getByLabel("Shared obligation ID").fill("Example lease");
  await page.getByLabel("Cash-flow evidence").fill("Example cancellation exhibit");
  await page.getByLabel("Payment date").fill("2027-05-01");
  await page.getByLabel("Without site ($)",{exact:true}).fill("500");
  await page.getByLabel("With site ($)",{exact:true}).fill("0");
  await page.getByRole("button",{name:"Save case",exact:true}).click();
  await expect(editor).toContainText("Saved Weekday host");
  await page.reload();
  await expect(page.getByLabel("Case name",{exact:true})).toHaveValue("Paid coverage");
  await page.getByLabel("Work on a case").selectOption({label:"Weekday host · v1"});
  await page.getByText("Site decision and joint downside",{exact:true}).click();
  await expect(page.getByLabel("Dispatch pool identifier")).toHaveValue("Example south peak");
  await expect(page.getByLabel("Residual charges per peak shift",{exact:true})).toHaveValue("0");
  await page.getByText("Additional network cash flows",{exact:true}).click();
  await expect(page.getByLabel("With site ($)",{exact:true})).toHaveValue("0");
  await expect(page.getByLabel("Without site ($)",{exact:true})).toHaveValue("500");
  await page.getByLabel("Compare with").selectOption({label:"Paid coverage · v1"});
  await expect(metric).toContainText("Compared");
  await expect(page.getByLabel("Host coverage hours per weekday",{exact:true})).toHaveValue("5");
  latest="bbbbbbbbbbbbbbbbbbbbbbbb";await page.reload();
  await expect(editor).toContainText("Site evidence or model changed");
  await expect(page.getByRole("button",{name:"Save case",exact:true})).toBeDisabled();
  expect(await editor.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
});

test("open released charging assumptions from the portfolio",async({page})=>{
  test.skip(process.env.MAP_PRODUCTION_CHECK!=="1","Read-only release check.");
  const response=await page.request.get("/api/data/selection-review");
  expect(response.ok()).toBeTruthy();
  const {rows}=await response.json() as {rows:SelectionRow[]};
  const record=rows.find(r=>r.charging?.selected && r.financeVisible)??rows.find(r=>r.charging && r.financeVisible);
  expect(Boolean(record)).toBeTruthy();
  const res=await page.request.get("/api/actions/charging?site="+encodeURIComponent(record!.id));
  expect(res.ok()).toBeTruthy();
  const data=await res.json();
  expect(data.site.deal_id===record!.id).toBe(true);
  const params=new URLSearchParams({view:"explain",site:record!.id});
  if(record!.charging?.selected)params.set("case",record!.charging.selected);
  await page.goto("/charging?"+params);
  const selected=record!.charging?.selected;
  if(selected)expect(data.history.some((row:SavedCase)=>row.id+":"+row.revision===selected)).toBe(true);
  // The same revision opens in the saved-scenario ledger on a priced footprint and the case editor otherwise.
  if(headlineFootprint(data.site.charging)){
    await expect(page.getByRole("region",{name:"Calculation and sensitivity",exact:true})).toBeVisible();
    if(selected)await expect(page.getByLabel("Saved scenarios")).toHaveValue("case:"+selected);
  }else{
    await expect(page.getByRole("region",{name:/^(Cost per charge explanation|Preliminary site cost|Charging layout comparison)$/}).first()).toBeVisible();
    if(selected)await expect(page.getByLabel("Work on a case")).toHaveValue(selected);
  }
});

test("explain a preliminary range with a conditional aisle on desktop and phone", async ({page}, info) => {
  const a={horizon:10,demand:10,hub:1000000,capital:0,closing:.1,charging:{charges:100000,perPost:3,ports:2,
    unitBuild:10000,upgrade:20000,attendant:12000,fixed:2000,insurance:1000,perCharger:500,tax:.01}} as PurchaseAssumptions;
  const site={deal_id:"PIPE-PHX-9997",name:"Example car wash",business_type:"Car wash",kind:"pipeline",asking_price:100000,
    purchase:{inputs:{cash:5000,ownership:"Yes"},assumptions:a},chargingSpace:{count:0,value:"0 spaces",layouts:[{stalls:4,condition:"Parking with shared aisle access",conversionCost:0,lostAnnualCash:0,parts:[{area:"Rear parking",stalls:3},{area:"Side parking",stalls:1}]},{stalls:6,condition:"Convert two wash bays",operatingConversion:true,conversionCost:25000,lostAnnualCash:2000,parts:[{area:"Existing parking",stalls:4},{area:"Wash bays",stalls:2}]},{stalls:7,condition:"Unpriced wash conversion",operatingConversion:true},{stalls:4,condition:"Alternate parking entrance"}]}} as DealProps;
  site.charging={preliminary:preliminaryCost(site,a),result:{siteCost:null},stale:false} as NonNullable<DealProps["charging"]>;
  let saved:unknown;
  await page.route("**/api/actions/charging?site=*",route=>{
    if(route.request().method()==="POST"){
      const d=route.request().postDataJSON();saved={...d,inputs:{basis:d.basis,changes:d.changes,scenario:d.scenario,omitted:d.omitted},author:"Reviewer",at:"2026-11-01"};
      return route.fulfill({json:{saved}});
    }
    return route.fulfill({json:{site,history:[],screens:saved?[saved]:[],source:"aaaaaaaaaaaaaaaaaaaaaaaa",canWrite:true}});
  });
  await page.goto("/charging?site="+site.deal_id+"&view=explain&basis=screen");
  const panel=page.getByRole("region",{name:"Preliminary site cost"});
  const layout=panel.getByRole("region",{name:"Stall configuration"});
  const choices=layout.locator(".layout-choices").getByRole("button");
  await expect(choices).toHaveCount(4);
  const shared = layout.getByRole("button",{name:/Parking with shared aisle/});
  await expect(choices.first()).toHaveAttribute("aria-pressed","true");
  // Identical size and terms. Only the shared aisle has a recorded zero for site work.
  await expect(shared).toContainText("$10.15 → $10.43");
  await expect(layout.getByRole("button",{name:/Alternate parking entrance/})).toContainText("$17.03 → $17.30");
  await expect(layout).toContainText("Base utility upgrade $20,000 · Higher utility $30,000 (+50%)");
  const rows=await choices.evaluateAll(nodes=>new Set(nodes.map(el=>el.getBoundingClientRect().top)).size);
  expect(rows).toBe(info.project.name==="mobile"?2:1);
  await choices.last().click();
  await expect(choices.last()).toHaveAttribute("aria-pressed","true");
  await shared.click();
  await expect(shared).toHaveAttribute("aria-pressed","true");
  const worksRow=panel.getByRole("region",{name:"Additional conversion works",exact:true});
  await expect(worksRow).toContainText("Filed layout assumption");
  await expect(page.getByText("Parity comparison pending")).toHaveCount(0);
  await expect(panel).toContainText("4,000 annual charges");
  const utility=panel.getByRole("group",{name:"Utility upgrade ($) scenarios"});
  await utility.getByRole("button",{name:/^\+50%/}).click();
  await expect(panel.locator(".screen-result")).toContainText("$10.43");
  await expect(layout).toContainText("Base utility upgrade $30,000 · Higher utility $45,000 (+50%)");
  await expect(panel.locator(".screen-result")).toContainText("4,000 annual charges");
  await panel.getByRole("button",{name:/^Type exact Utility upgrade/}).click();
  const exactUpgrade=panel.getByRole("spinbutton",{name:/^Exact Utility upgrade/});
  await exactUpgrade.fill("0");await exactUpgrade.press("Enter");
  await expect(layout.locator(".layout-legend")).toHaveText("Base utility upgrade $0");
  await expect(choices.first()).not.toContainText("→");
  await utility.getByRole("button",{name:/^Base/}).click();
  await layout.getByRole("button",{name:/Unpriced wash conversion/}).click();
  await expect(worksRow).toContainText("Illustrative site work");
  await expect(worksRow).not.toContainText("Filed layout assumption");
  await expect(layout).toContainText("Illustrative site work · $250k");
  const lostCash=panel.getByRole("region",{name:"Car wash cash lost to conversion"});
  await expect(lostCash).toContainText("Credit 75% of source cash after conversion");
  await expect(lostCash).toContainText("The starting estimate credits $0 of the $5,000");
  await lostCash.getByRole("button",{name:/^Lose 25%/}).click();
  await expect(lostCash).toContainText("$3,750 net annual business cash");
  await layout.getByRole("button",{name:/Convert two wash bays/}).click();
  await expect(panel.getByLabel("Additional works ($)",{exact:true})).toHaveValue("25000");
  await expect(panel.getByLabel("Displaced cash ($/year)",{exact:true})).toHaveValue("2000");
  const price=panel.getByRole("slider",{name:"Purchase price ($)",exact:true});
  await expect(panel.getByRole("spinbutton")).toHaveCount(0);
  const oldResult = await panel.locator(".screen-result strong").innerText();
  if (info.project.name === "mobile") await price.tap({position:{x:12,y:18}});
  else await price.click({position:{x:12,y:14}});
  await expect(panel.locator(".screen-result strong")).not.toHaveText(oldResult);
  await price.focus();await price.press("ArrowRight");
  await expect(price).not.toHaveValue("100000");
  const exact=panel.getByRole("spinbutton",{name:"Exact Purchase price ($)",exact:true});
  await panel.getByRole("button",{name:/^Type exact Purchase price/}).click();
  await exact.fill("212345.67");await exact.press("Enter");
  await expect(panel.getByRole("button",{name:/^Type exact Purchase price/})).toContainText("$212,345.67");
  await panel.getByRole("button",{name:/^Type exact Purchase price/}).click();
  await exact.fill("3");await exact.press("Escape");
  await expect(panel.getByRole("button",{name:/^Type exact Purchase price/})).toContainText("$212,345.67");
  await panel.getByRole("button",{name:/^Type exact Purchase price/}).click();
  await exact.fill("90000");await exact.press("Enter");
  const cashAmount = panel.getByRole("button",{name:/^Type exact Business cash before displacement/});
  await cashAmount.click();
  const exactCash = panel.getByRole("spinbutton",{name:/^Exact Business cash before displacement/});
  await exactCash.fill("-1250.25");await exactCash.press("Tab");
  await expect(cashAmount).toContainText("-$1,250.25");
  await layout.getByRole("button",{name:/Parking with shared aisle/}).click();
  await expect(panel.getByLabel("Purchase price ($)",{exact:true})).toHaveValue("90000");
  await expect(panel.getByLabel("Additional works ($)",{exact:true})).toHaveValue("0");
  await panel.getByRole("button",{name:"Reset to starting estimate"}).click();
  await shared.click();
  await layout.getByLabel("Side parking · 1").uncheck();
  await expect(panel.locator(".screen-result")).toContainText("$9.17");
  await panel.getByLabel("Alternative name").fill("Three-stall trial");
  await panel.getByRole("button",{name:"Save screening alternative"}).click();
  await panel.getByRole("link",{name:"Reopen saved ledger"}).click();
  await expect(panel.locator(".screen-result")).toContainText("$9.17");
  await expect(layout.locator(".layout-only")).toContainText("3 stalls");
  await expect(layout).toContainText("Rear parking (3)");
  await expect(layout.locator(".layout-legend")).not.toContainText("+50%");
  await page.goto("/charging?site="+site.deal_id+"&view=explain&basis=screen");
  await expect(choices.first()).toHaveAttribute("aria-pressed","true");
  await shared.click();
  await expect(panel.locator(".screen-result")).toContainText("$10.15");
  expect(await panel.evaluate(el=>el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await mkdir("review-shots",{recursive:true});
  await expect(panel.getByRole("heading",{name:"Largest changes in the tested assumptions"})).toBeVisible();
  await panel.getByRole("heading",{name:"Stall configuration"}).evaluate(el=>el.scrollIntoView({block:"start"}));
  await page.screenshot({path:"review-shots/"+info.project.name+"-preliminary-charging.png",animations:"disabled"});
  await panel.getByRole("heading",{name:"Annual cost ledger"}).evaluate(el=>el.scrollIntoView({block:"start"}));
  const purchase=panel.getByRole("region",{name:"Purchase and closing"});
  const rowHeights = await Promise.all([purchase, panel.getByRole("region",{name:"Utility upgrade",exact:true})].map(async row => Math.round((await row.boundingBox())!.height)));
  await test.info().attach("Ledger row heights",{body:JSON.stringify({purchase:rowHeights[0],utility:rowHeights[1]}),contentType:"application/json"});
  expect(rowHeights[0]).toBeLessThan(info.project.name==="mobile"?300:210);
  await page.screenshot({path:"review-shots/"+info.project.name+"-charging-ledger-rows.png",animations:"disabled"});
  if (info.project.name === "mobile") {
    await page.setViewportSize({width:320,height:730});
    expect((await purchase.boundingBox())!.height).toBeLessThan(300);
    expect(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
  }

  const layouts=site.chargingSpace!.layouts!;
  for (let i=0;i<5;i++) layouts.push({stalls:i+2,condition:"Secondary parking arrangement "+(i+1)});
  site.charging!.preliminary=preliminaryCost(site,a);
  await page.reload();
  await expect(choices).toHaveCount(9);
  const wrappedRows=await choices.evaluateAll(nodes=>new Set(nodes.map(el=>el.getBoundingClientRect().top)).size);
  expect(wrappedRows).toBe(info.project.name==="mobile"?5:3);
  await layout.getByRole("button",{name:/Secondary parking arrangement 5/}).click();
  await expect(panel.locator(".screen-result")).toContainText("6 drawn stalls");
  expect(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
});

test("open released charging ranges from the Phoenix list",async({page},info)=>{
  test.skip(process.env.MAP_PRODUCTION_CHECK!=="1" && process.env.MAP_DEPLOYED_PREVIEW!=="1","Requires a deployed build.");
  const response=await page.request.get("/api/data/deals");
  expect(response.ok()).toBe(true);
  const {features}=await response.json() as {features:{properties:import("../lib/types").DealProps}[]};
  const byId=new Map(features.map(f=>[f.properties.deal_id,f.properties]));
  await page.goto("/?funnel=pipeline&view=list&city=PHX&pstage=all");
  const list=page.getByTestId("pipeline-list");
  const rows=list.locator(info.project.name==="mobile" ? "li[data-site-row]" : "tbody tr[data-site-row]");
  await expect(rows.first()).toBeVisible();
  const ids=await rows.evaluateAll(elements=>elements.map(row=>row.getAttribute("data-site-row")!));
  const deals=ids.map(id=>byId.get(id));
  expect(deals.every(Boolean)).toBe(true);
  const counts={priced:0,needsLayout:0,needsTerms:0,inactiveOrOutsideScope:0,other:0};
  for (const d of deals) {
    const c=d!.charging, p=c?.preliminary;
    if (!c) counts.inactiveOrOutsideScope++;
    else if (c.stale && !(p && "layouts" in p)) counts.other++;
    else if (c.result.siteCost!=null || (p && "layouts" in p)) counts.priced++;
    else if (p && "reason" in p && /footprint|layout|spaces fit|measure|image|aisle|parcel|outline|bay/i.test(p.reason)) counts.needsLayout++;
    else if (p && "reason" in p && /terms|rent|available|price|rights|lease|availability/i.test(p.reason)) counts.needsTerms++;
    else counts.other++;
  }
  console.info("Phoenix charging coverage", JSON.stringify({visible:ids.length,...counts}));
  const sampled=deals.find(d=>d?.charging?.preliminary && "layouts" in d.charging.preliminary && !d.charging.stale && d.charging.result.siteCost==null);
  if (process.env.MAP_PRODUCTION_CHECK==="1") expect(Boolean(sampled)).toBe(true);
  if (!sampled) return;
  const estimate=sampled.charging!.preliminary!;
  if (!("layouts" in estimate)) throw Error("Expected a priced layout");
  const index=ids.indexOf(sampled.deal_id);
  const screen=listScreen(sampled);
  const listed=screen.preferred?.base ?? screen.workingLayout?.baseCost ?? screen.cost.amount;
  // The Phoenix list leads with the preferred or saved layout cost.
  expect(listed).not.toBeNull();
  expect((await rows.nth(index).innerText()).includes("$" + listed!.toFixed(2))).toBe(true);
  const utility=sampled.charging?.utility;
  if (utility) {
    const layout=estimate.layouts[Number(utility.key)];
    expect(Boolean(layout)).toBe(true);
    const higher=amounts(utility.highPrice,2);
    await page.goto("/charging?site="+encodeURIComponent(sampled.deal_id)+"&view=explain&basis=utility");
    const panel=page.getByRole("region",{name:"Charging layout comparison"});
    await expect(panel).toBeVisible();
    expect((await panel.innerText()).includes(higher)).toBe(true);
    await panel.getByText("Power evidence and financial inputs",{exact:true}).click();
    const label=layout.ledger.terms==="lease" ? "Monthly rent" : "Purchase price";
    expect((await panel.innerText()).includes(label+" · "+amounts(layout.ledger.inputs.price)+" · "+layout.ledger.priceBasis)).toBe(true);
    return;
  }
  const layout=estimate.layouts[0];
  const base=amounts(layout.base.perCharge,2), higher=amounts(layout.downside.perCharge,2);
  await page.goto("/charging?site="+encodeURIComponent(sampled.deal_id)+"&view=explain&basis=screen");
  const panel=page.getByRole("region",{name:"Preliminary site cost"});
  await expect(panel.locator(".screen-result")).toContainText(base);
  await expect(panel.locator(".layout-choices")).toContainText(higher);
});

async function checkSmallLayoutCost(page:Page, siteId:string, charging:NonNullable<SelectionRow["charging"]>) {
  const utility=charging.utility!;
  const {annual,charges}=await test.step("Reconcile small-layout source cost", async ()=>{
    const estimate=charging.preliminary;
    if (!estimate || !("layouts" in estimate)) throw Error("Missing priced layout");
    const layout=estimate.layouts[Number(utility.key)];
    expect(layout.stalls).toBe(utility.stalls);
    expect(layout.base.sessions).toBeGreaterThan(0);
    const {rate,years,tax}=layout.ledger.inputs;
    const factor=annualRecovery(rate/100,years)+tax/100;
    const annual=layout.base.annualCost+(utility.central-layout.base.upgrade)*factor;
    expect(amounts(annual/layout.base.sessions,2)).toBe(amounts(utility.price,2));
    return {annual,charges:layout.base.sessions};
  });
  await page.goto("/charging?site="+encodeURIComponent(siteId)+"&view=explain&basis=utility");
  const panel=page.getByRole("region",{name:"Charging layout comparison"});
  await test.step("Reconcile small-layout annual ledger", async ()=>{
    const ledger=panel.locator(".utility-ledger > div").filter({hasText:"Annual net cost / completed charges"});
    await expect(ledger.locator("b")).toHaveText(amounts(annual)+" / "+charges.toLocaleString("en-US",{maximumFractionDigits:0}));
  });
  await test.step("Reconcile small-layout headline", async ()=>{
    const qualifier=utility.groundBasis==="conditional" ? " if confirmed" : "";
    await expect(panel.locator(".utility-result h3")).toHaveText(utility.stalls+" stalls"+qualifier+" · "+amounts(utility.price,2)+"/charge");
  });
}

test("supported and conditional two-stall layouts display their own reconciled cost",async({page})=>{
  const assumptions={horizon:10,demand:10,hub:100000,capital:0,closing:0,charging:{charges:100000,perPost:3,ports:2,
    unitBuild:10000,upgrade:20000,attendant:12000,fixed:2000,insurance:1000,perCharger:500,tax:.01}} as PurchaseAssumptions;
  const {utilityEvidence,utilityHeadline}=await import("../lib/charging/utility");
  for (const basis of ["supported","conditional"] as const) {
    const supported=basis==="supported";
    const groundFit:NonNullable<DealProps["chargingSpace"]>["groundFit"]={
      status:supported?"verified":"conditional",low:supported?2:0,high:2,checks:[],
    };
    const chargingSpace:DealProps["chargingSpace"]={count:groundFit.low,value:"Parking row",basis:"Example ground review",groundFit,layouts:[{
      mixId:"parking",stalls:2,condition:"Parking row",system:true,groundFit,
    }]};
    // A fictional workbook property with intentionally above-target economics for either ground classification.
    const site={deal_id:"EXAMPLE-TWO-STALL",name:"Example parking row",kind:"pipeline",asking_price:null,
      city:"PHX",stage:"1 Desk screen",stage_group:"desk",business_type:"Auto repair",
      purchase:{inputs:{ownership:"Yes",ask:500_000},assumptions},chargingSpace} as DealProps;
    const preliminary=preliminaryCost(site,assumptions),grid=utilityEvidence(site);
    const utility=utilityHeadline(preliminary,grid);
    expect(utility?.groundBasis).toBe(basis);
    expect(utility!.price).toBeGreaterThan(utility!.target!);
    site.charging={preliminary,grid,utility} as NonNullable<DealProps["charging"]>;
    await page.route("**/api/actions/charging?site=*",route=>route.fulfill({json:{site,source:"example",history:[],canWrite:false}}),{times:1});
    await checkSmallLayoutCost(page,site.deal_id,site.charging);
  }
});

test("released small-layout outliers reconcile to their annual costs and completed charges", async ({page})=>{
  test.skip(process.env.MAP_PRODUCTION_CHECK!=="1","Requires the signed-in release.");
  test.setTimeout(6*60_000);
  const result=await page.request.get("/api/data/selection-review");
  expect(result.ok()).toBe(true);
  const {rows}=await result.json() as {rows:SelectionRow[]};
  const candidates=rows.filter(row=>{
    const u=row.charging?.utility;
    return row.financeVisible && u && u.stalls>0 && u.stalls<4 && u.target!=null && u.price>u.target;
  });
  for (const candidate of candidates) await checkSmallLayoutCost(page,candidate.id,candidate.charging!);
  console.info("Small-layout cost reconciliation",JSON.stringify({checked:candidates.length}));
});

test("open released charging combinations at equal utilization",async({page})=>{
  test.skip(process.env.MAP_PRODUCTION_CHECK!=="1","Reads the released private assessment catalog.");
  const [mapReply,dealsReply,portfolioReply]=await Promise.all([
    page.request.get("/api/data/space-options?view=map"),page.request.get("/api/data/deals"),
    page.request.get("/api/data/space-options?view=portfolio"),
  ]);
  expect(mapReply.ok() && dealsReply.ok() && portfolioReply.ok()).toBe(true);
  const portfolio=await portfolioReply.json() as {rows:{id:string;groundFit?:import("../lib/spaces/groundEvidence").GroundFit}[]};
  const portfolioById=new Map(portfolio.rows.map(row=>[row.id,row]));
  const catalog=await mapReply.json() as import("../lib/spaces/mapCatalog").SpaceCatalog;
  const {features}=await dealsReply.json() as {features:{properties:import("../lib/types").DealProps}[]};
  const deals=new Map(features.map(f=>[f.properties.deal_id,f.properties]));
  let count=0,priced=0;
  for (const site of catalog.sites) {
    const deal=deals.get(site.id);
    if (!site.assessed || deal?.kind!=="pipeline") continue;
    const mixes=deal.chargingSpace?.layouts?.filter(l=>l.system)??[];
    expect(mapChargingRangeMatches(site.assessed,deal.chargingSpace,portfolioById.get(site.id))).toBe(true);
    count+=mixes.length;
    const estimate=deal.charging?.preliminary;
    if (estimate && "layouts" in estimate) {
      // A blocked approach stays on the map for review but cannot carry a price.
      const blocked=new Set((deal.chargingSpace?.layouts ?? []).filter(l=>l.accessConflict).map(l=>l.mixId));
      expect(estimate.layouts.every(l=>!l.accessConflict && !blocked.has(l.mixId))).toBe(true);
      const eligible=mixes.filter(m=>!m.accessConflict);
      const prices=estimate.layouts.filter(l=>l.system);
      const rate=prices[0]?.base.sessions/prices[0]?.stalls;
      expect(eligible.every(m=>prices.some(l=>l.mixId===m.mixId)) && prices.every(l=>
        eligible.some(m=>l.mixId===m.mixId && l.stalls===m.stalls && l.condition===m.condition) &&
        Math.abs(l.base.sessions/l.stalls-rate)<1e-6)).toBe(true);
      priced+=prices.length;
    }
  }
  expect(catalog.reviewsAvailable && count>0 && priced>0).toBe(true);
  console.log("Reconciled",count,"system combinations on linked pipeline records, including",priced,"priced combinations.");
});


test("show the evidence request when purchase prices exist without a footprint",async({page},info)=>{
  const assumptions={horizon:10,demand:10,hub:1000000,capital:0,closing:.1,charging:{charges:100000,perPost:3,ports:2,
    unitBuild:10000,upgrade:20000,attendant:12000,fixed:2000,insurance:1000,perCharger:500,tax:.01}} as PurchaseAssumptions;
  const site={deal_id:"PIPE-PHX-9997",name:"Example repair premises",kind:"pipeline",asking_price:160000,
    selectionResearch:{quote:140000,basis:"Public whole-property ask",scope:"Property",check:"Measure the bay openings."},
    chargingSpace:{count:null,value:"Needs measurement",basis:"Verify vehicle access"},
    opportunityReview:{primary:{route:"Property only",disposition:"Investigate"},coverage:{countyStatus:"Address matched",cases:[]}}} as unknown as DealProps;
  const {summarize} = await import("../lib/charging/summary");
  site.charging=summarize(site,"a".repeat(24),undefined,assumptions);
  await page.route("**/api/actions/charging?site=*",route=>route.fulfill({json:{site,history:[],screens:[],source:"a".repeat(24),canWrite:false}}));
  await page.goto("/charging?site="+site.deal_id+"&view=explain");
  const panel=page.locator(".utility-inspect");
  await expect(panel.getByRole("heading",{name:"Layout estimate pending"})).toBeVisible();
  await expect(panel).toContainText("Verify vehicle access");
  await expect(panel).not.toContainText("$");
  await mkdir("review-shots",{recursive:true});
  await panel.screenshot({path:"review-shots/"+info.project.name+"-space-evidence-request.png",animations:"disabled"});
});

test("inspect utility pricing, change the profile and trace a scoped quote",async({page},info)=>{
  const a={horizon:10,demand:10,hub:4000000,capital:0,closing:0,charging:{charges:100000,perPost:20,ports:2,
    unitBuild:10000,upgrade:320000,attendant:5000,fixed:2000,insurance:1000,perCharger:500,tax:.01}} as PurchaseAssumptions;
  const site={deal_id:"PIPE-PHX-9997",name:"Example service yard",kind:"pipeline",asking_price:500000,
    city:"PHX",stage:"1 Desk screen",stage_group:"desk",business_type:"Auto repair",
    purchase:{inputs:{ownership:"Yes"},assumptions:a},chargingSpace:{count:10,value:"10 stalls",layouts:[
      {mixId:"parking",stalls:10,condition:"Parking row",system:true},{mixId:"bays",stalls:14,condition:"Parking and spare bays",system:true}]}} as DealProps;
  const {utilityEvidence,utilityHeadline}=await import("../lib/charging/utility");
  const estimate=preliminaryCost(site,a),grid=utilityEvidence(site);
  const historical=initialCase(site);
  historical.values.stalls=6;
  const saved:SavedCase={id:"00000000-0000-4000-8000-000000000170",revision:1,name:"Prior six-stall case",author:"Example reviewer",
    at:"2026-11-01T18:00:00-08:00",selected:true,inputs:historical,result:calculate(historical),model:modelVersion,sourceRevision:"prior"};
  const {summarize}=await import("../lib/charging/summary");
  site.charging={...summarize(site,"example",saved,a),preliminary:estimate,grid,utility:utilityHeadline(estimate,grid)};
  await page.route("**/api/actions/charging?site=*",route=>route.fulfill({json:{site,source:"example",utilitySource:"a".repeat(24),history:[saved],canWrite:true}}));
  const zone={kind:"parking",label:"Sample yard",points:[[8,10],[72,10],[72,35],[8,35]],edited:false};
  const frame={id:"abcdeffedcba1234",source:"Sample plan",kind:"site-plan",date:"",width:100,height:100};
  await page.route("**/api/data/deals",r=>r.fulfill({json:{type:"FeatureCollection",features:[{
    type:"Feature",geometry:{type:"Point",coordinates:[-112,33.45]},properties:site}]}}));
  await page.route("**/api/data/space-options?view=map",r=>r.fulfill({json:{reviewsAvailable:true,sites:[{
    id:site.deal_id,name:site.name,market:"PHX",cohort:"active",revision:"example",center:null,frame,zones:[zone]}]}}));
  await page.route("**/api/data/space-options?site=*",r=>r.fulfill({json:{assessment:null}}));
  const utility=site.charging.utility!;
  expect("layouts" in estimate && estimate.layouts.every(layout=>layout.base.perCharge!==utility.price)).toBe(true);
  await page.goto("/?city=PHX&spaces=1&spaceSite="+site.deal_id);
  const workspace=page.getByTestId("map-spaces-workspace");
  const compare=workspace.getByRole("link",{name:"Compare assumptions"});
  await expect(compare).toBeVisible();
  await expect(compare.locator("..")).toContainText(amounts(utility.price,2)+"/charge");
  await expect(compare.locator("..")).toContainText(amounts(utility.central)+" central utility budget");
  await compare.click();
  await expect(page).toHaveURL(/basis=utility/);
  const panel=page.getByRole("region",{name:"Charging layout comparison"});
  await expect(panel).toContainText("Unsourced planning assumption");
  await expect(panel).toContainText("Annual net cost before utility");
  await expect(panel.getByRole("heading",{name:"Compare layouts"})).toBeVisible();
  await panel.getByLabel("Site charging profile").selectOption("Unmanaged");
  await expect(panel.getByText("2.8 MW",{exact:true})).toBeVisible();
  await panel.getByRole("button",{name:"14 stalls · Parking and spare bays"}).click();
  await panel.getByText("Edit this layout",{exact:true}).click();
  await panel.getByLabel("Connection cost evidence").selectOption("quote");
  await panel.getByLabel("Valid from charging kW").fill("2200");
  await panel.getByLabel("Valid through charging kW").fill("2500");
  await panel.getByLabel("Source or document").fill("Illustrative utility response");
  await panel.getByLabel("Date issued").fill("2026-10-01");
  await panel.getByLabel("Connection point and work covered").fill("Service entrance and equipment");
  await panel.getByLabel("Net quote, lower ($)").fill("250000");
  await panel.getByLabel("Net quote, higher ($)").fill("350000");
  await expect(panel.getByRole("status")).toContainText("Using larger-service estimate");
  await panel.getByLabel("Site charging profile").selectOption("Managed 15%");
  await expect(panel.getByText("Written net quote · lower to higher")).toBeVisible();
  await expect(panel.getByText("$300,000",{exact:true})).toBeVisible();
  await panel.getByText("Edit this layout",{exact:true}).click();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
  expect(await panel.locator("td").evaluateAll(cells=>cells.every(c=>c.getBoundingClientRect().right<=innerWidth+1))).toBe(true);
  await page.getByRole("heading",{name:"Example service yard"}).scrollIntoViewIfNeeded();
  await mkdir("review-shots",{recursive:true});
  await page.screenshot({path:"review-shots/"+info.project.name+"-utility-comparison.png"});
  await panel.getByRole("link",{name:/Open saved operating case.*Prior six-stall case/}).click();
  // A saved case reopens on the one cost page, as a scenario.
  await expect(page.getByLabel("Saved scenarios")).toHaveValue("case:"+saved.id+":1");
  await expect(page.getByText("Opened saved scenario Prior six-stall case")).toBeVisible();
  await expect(page.locator("#cost details")).toHaveJSProperty("open",true);
  await expect(page.locator("#cost .screen-result")).toBeVisible();

});

test("released market cost buckets partition the visible operating sites", async ({page}, info) => {
  test.skip(process.env.MAP_PRODUCTION_CHECK !== "1", "Read-only release reconciliation.");
  test.setTimeout(6 * 60_000);
  const response = await page.request.get("/api/data/deals");
  expect(response.ok()).toBe(true);
  const {features} = await response.json() as {features: {properties: DealProps}[]};
  const operating = new Set(features.filter(f => f.properties.kind === "pipeline").map(f => f.properties.deal_id));
  const list = page.getByTestId("pipeline-list");
  const rows = list.locator(info.project.name === "mobile" ? "li[data-site-row]" : "tbody tr[data-site-row]");
  const buckets = list.locator('[data-coverage="priced"], [data-coverage="conditional"], [data-coverage="pending"]');
  async function reconcile() {
    await expect(rows.first()).toBeVisible();
    const ids = await rows.evaluateAll(items => items.map(item => item.getAttribute("data-site-row") || ""));
    const values = await buckets.allTextContents();
    const sum = values.reduce((n, label) => n + Number.parseInt(label, 10), 0);
    expect(sum).toEqual(ids.filter(id => operating.has(id)).length);
    expect(Number(await list.getAttribute("data-list-count"))).toEqual(ids.length);
  }
  for (const city of ["PHX", "LAS", "MIA"]) {
    const route = "/?funnel=pipeline&view=list&pstage=all&city=" + city;
    await page.goto(route);
    await reconcile();
    const group = await buckets.first().getAttribute("data-coverage");
    await page.goto(route + "&chargeCoverage=" + group);
    await reconcile();
  }
});

test("shared acquisition economics open one cost ledger with operating assumptions, the higher estimate and a saved scenario", async ({page}, info) => {
  const id = "PIPE-PHX-9998", mix = "example-court";
  // Synthetic ledger: every amount is an example, not a site value.
  const ledger:LedgerBasis = {mixId:mix, terms:"purchase", condition:"Confirm the common aisle.", space:"3 drawn stalls",
    source:"https://example.org/terms",date:"2026-11-01",conversionRecorded:true,displacedRecorded:true,
    priceBasis:"Example terms", cashBasis:"No operating cash", proxy:15,
    inputs:{stalls:3, volume:100, benchmark:2_000_000, referenceYears:10, referenceStalls:40, price:600000, years:20, rate:8, closing:2,
      unitBuild:40000, upgrade:90000, tax:1, postCost:30000, perPost:12, fixed:5000, insurance:2000, ports:2, perCharger:500,
      cash:0, conversion:0, displaced:0}};
  const baseCost = screenLedger(ledger).perCharge!, higherCost = screenLedger(ledger,{upgrade:135000}).perCharge!;
  const working = {
    mixId:mix, stalls:3, price:600000, baseUtility:90000, higherUtility:null,
    retainedCash:0, conversionCost:0, annualDisplaced:0, condition:"Confirm the common aisle.",
    source:"https://example.org/terms", asOf:"2026-11-01", status:"priced", drawingAvailable:true,
    support:"conditional", supportedStalls:0, baseCost, higherCost, higherEstimated:true, benchmark:15, ledger,
    reason:"Confirm the common aisle.", parts:[{area:"Example court",stalls:3}], layoutRevision:"example-revision",
  };
  const trialLedger:LedgerBasis = {...ledger, mixId:"study:provisional", space:"6 trial stalls", hypothetical:true,
    inputs:{...ledger.inputs,stalls:6}};
  const preferred = {role:"preferred", id:trialLedger.mixId, title:"Six stall test", stalls:6,
    base:screenLedger(trialLedger).perCharge!, high:screenLedger(trialLedger,{upgrade:135000}).perCharge!,
    higherEstimated:true, higherUtility:null, condition:"Verify the turning area.", ledger:trialLedger};
  let showPreferred = false;
  const source = "a".repeat(24);
  let screens:unknown[] = [];
  let posted:Record<string, any> | null = null;
  await page.route("**/api/actions/charging?site=*", route => {
    if (route.request().method() === "POST") {
      posted = route.request().postDataJSON();
      const saved = {id:posted!.id, name:posted!.name, author:"Example reviewer", at:"2026-12-01T18:00:00Z", sourceRevision:source,
        inputs:{basis:posted!.basis, changes:posted!.changes, scenario:0}};
      screens = [saved];
      return route.fulfill({json:{saved}});
    }
    return route.fulfill({json:{site:{deal_id:id, name:"Example site", chargingSpace:{revision:working.layoutRevision,basis:"Example drawing",count:working.stalls},
      charging:{workingLayout:working, decisionLayouts:showPreferred ? {preferred} : undefined}}, source, history:[], screens, canWrite:true}});
  });
  const imagePath = "/fixtures/shared-acquisition-parcel.svg";
  let imageAvailable = false;
  await page.route("**" + imagePath, route => imageAvailable ? route.fulfill({
    contentType:"image/svg+xml",
    body:'<svg xmlns="http://www.w3.org/2000/svg" width="200" height="180"><rect width="200" height="180" fill="#b6c4ad"/><rect x="20" y="20" width="160" height="140" fill="#d2d4cd" stroke="#697368"/><path d="M0 110H180" fill="none" stroke="#929993" stroke-width="22"/></svg>',
  }) : route.fulfill({status:503, headers:{"Cache-Control":"no-store"}, body:"Image unavailable"}));
  const polygon = [[19,28],[26,28],[26,50],[19,50]];
  const aisle = [[10,52],[85,52],[85,68],[10,68]];
  await page.route("**/api/data/space-options?*", route => {
    const params = new URL(route.request().url()).searchParams;
    return route.fulfill({json:{drawing:params.get("mix") === mix ? {
      mixId:mix, image:{id:"example", src:imagePath, kind:"site-plan", source:"Example plan", date:"2026-11-01", width:200,height:180},
      zones:[{kind:"parking",label:"Example court",points:[[10,15],[85,15],[85,68],[10,68]]}],
      sketch:{stalls:[polygon,polygon.map(([x,y])=>[x+9,y]),polygon.map(([x,y])=>[x+18,y])],aisles:[aisle],approach:[[12,60],[70,60]]},
    }:null}});
  });
  await page.goto("/charging?site="+id);
  const shared = page.getByRole("region", {name:"Shared acquisition layout"});
  await expect(shared).toContainText(amounts(baseCost,2) + " / charge");
  await expect(shared).toContainText(amounts(higherCost,2) + " / charge");
  await expect(shared).toContainText("+50% estimate");
  await expect(shared).toContainText("Conditional fit");
  const drawing = shared.getByRole("link", {name:"Open the 3-stall drawing"});
  await expect(drawing).toHaveAttribute("href", /spaces=1&spaceSite=PIPE-PHX-9998&mix=example-court/);
  await expect(shared.getByRole("status")).toContainText("Source image unavailable");
  const fallback = shared.getByRole("img", {name:"Layout drawing without source image"});
  await expect(fallback).toBeVisible();
  await expect(fallback.locator(`polygon[fill="${spaceMapColors.stalls}"]`)).toHaveCount(3);
  await expect(fallback.locator(`polygon[fill="${spaceMapColors.aisles}"]`)).toHaveCount(1);
  await expect(fallback.locator(`polygon[fill="${spaceMapColors.outdoor}"]`)).toHaveCount(1);
  await expect(fallback.locator("polyline")).toHaveCount(1);
  await expect(fallback.locator("image")).toHaveCount(0);
  // One cost page: the ledger is open at the top, and there is no separate detailed case.
  const ledgerSection = page.locator("#cost");
  await expect(ledgerSection.locator("details")).toHaveJSProperty("open", true);
  await expect(ledgerSection).toContainText("Annual cost ledger");
  await expect(ledgerSection).toContainText("Largest changes in the tested assumptions");
  await expect(ledgerSection.locator(".screen-result strong")).toContainText(amounts(baseCost,2));
  await expect(ledgerSection).toContainText("Higher utility " + amounts(135000) + " (+50% estimate) → " + amounts(higherCost,2) + " / charge");
  await expect(page.getByRole("link", {name:"Open detailed operating case"})).toHaveCount(0);
  const operating = ledgerSection.getByRole("region", {name:"Operating assumptions"});
  await expect(operating).toContainText("Assumed (workbook calibration)");
  await expect(operating).toContainText("Completed charges per stall per year");
  await expect(operating).toContainText("5,000");
  imageAvailable = true;
  const planLoaded = page.waitForResponse(response => new URL(response.url()).pathname === imagePath && response.ok());
  await shared.getByRole("button", {name:"Retry image"}).click();
  await planLoaded;
  const preview = shared.getByRole("img", {name:"Site plan showing Example court"});
  await expect(preview).toBeVisible();
  await expect(preview.locator("image")).toHaveAttribute("href", imagePath);
  await expect(preview.locator(`polygon[fill="${spaceMapColors.stalls}"]`)).toHaveCount(3);
  await expect(shared.getByText("Source image unavailable", {exact:false})).toHaveCount(0);
  await mkdir("review-shots", {recursive:true});
  await shared.screenshot({path:"review-shots/" + info.project.name + "-shared-drawing.png", animations:"disabled"});
  // A slower operating volume drives the same ledger rows, and a named scenario saves and reopens.
  await operating.getByRole("group", {name:"Completed charges per stall per year scenarios"}).getByRole("button", {name:/^−25%/}).click();
  const slowerCost = screenLedger(ledger, {volume:75}).perCharge!;
  await expect(ledgerSection.locator(".screen-result strong")).toContainText(amounts(slowerCost,2));
  await expect(operating).toContainText("Trial value");
  await ledgerSection.getByLabel("Scenario name", {exact:true}).fill("Slower turnover");
  await ledgerSection.getByRole("button", {name:"Save named scenario"}).click();
  await expect(ledgerSection.getByRole("status")).toContainText("Saved Slower turnover");
  expect(posted).toMatchObject({kind:"screen", name:"Slower turnover", changes:{volume:75}, sourceRevision:source});
  const reopen = await ledgerSection.getByRole("link", {name:"Reopen saved scenario"}).getAttribute("href");
  const scenarioUrl = new URL(reopen!,page.url());
  expect(scenarioUrl.searchParams.get("basis")).toBe("working");
  expect(scenarioUrl.searchParams.get("layout")).toBe(mix);
  expect(scenarioUrl.searchParams.get("layoutRevision")).toBe(working.layoutRevision);
  await page.reload();
  await expect(page.getByLabel("Saved scenarios")).toHaveValue("");
  await page.getByLabel("Saved scenarios").selectOption("screen:" + (posted as any).id);
  await expect(page.locator("#cost .screen-result strong")).toContainText(amounts(slowerCost,2));
  await expect(page.getByText("Opened saved scenario Slower turnover")).toBeVisible();
  await page.goto("/charging?site="+id+"&basis=detail&screen="+(posted as any).id);
  await expect(page.getByLabel("Saved scenarios")).toHaveValue("screen:" + (posted as any).id);
  await expect(page.locator("#cost .screen-result strong")).toContainText(amounts(slowerCost,2));
  // A newly preferred field test must never replace the saved drawing's prices or scenarios.
  showPreferred = true;
  await page.goto("/charging?site="+id+"#cost");
  const basis = page.getByTestId("ledger-basis");
  await expect(basis).toContainText("provisional field test");
  await expect(basis).toHaveAttribute("data-mix",preferred.id!);
  await expect(ledgerSection.locator(".screen-result strong")).toContainText(amounts(preferred.base,2));
  await page.screenshot({path:"review-shots/"+info.project.name+"-provisional-cost.png", animations:"disabled"});
  await basis.getByRole("link",{name:"Open saved layout (3 stalls)"}).click();
  await expect(basis).toContainText("Saved working layout");
  await expect(basis).toHaveAttribute("data-mix",mix);
  await expect(ledgerSection.locator(".screen-result strong")).toContainText(amounts(baseCost,2));
  await expect(ledgerSection).toContainText(amounts(higherCost,2)+" / charge");
  await page.screenshot({path:"review-shots/"+info.project.name+"-saved-cost.png", animations:"disabled"});
  await page.getByLabel("Saved scenarios").selectOption("screen:" + (posted as any).id);
  await expect(page).toHaveURL(/basis=working&layout=example-court&layoutRevision=example-revision/);
  await page.reload();
  await expect(ledgerSection.locator(".screen-result strong")).toContainText(amounts(slowerCost,2));
  await page.goto(scenarioUrl.href);
  await expect(basis).toHaveAttribute("data-mix",mix);
  await expect(ledgerSection.locator(".screen-result strong")).toContainText(amounts(slowerCost,2));
  await page.goto("/charging?site="+id+"&basis=working&layout="+mix+"&layoutRevision=previous");
  await expect(page.getByRole("status")).toContainText("shared layout has changed");
  await expect(ledgerSection).toHaveCount(0);
  await page.goto("/charging?site="+id+"&basis=working&layout=old-mix");
  await expect(page.getByRole("status")).toContainText("shared layout has changed");
  working.higherCost += 1;
  await page.goto("/charging?site="+id+"&basis=working&layout="+mix);
  await expect(page.getByRole("status")).toContainText("shared layout has changed");
  await expect(ledgerSection).toHaveCount(0);
});

test("an unpriced filed layout stays unpriced on its working-layout link", async ({page}) => {
  const id = "PIPE-PHX-9997", mix = "example-filed", preferredMix = "example-preferred";
  // Synthetic ledger: every amount is an example, not a site value.
  const ledger:LedgerBasis = {mixId:preferredMix, terms:"purchase", condition:"Confirm the aisle.", space:"6 drawn stalls",
    priceBasis:"Example terms", cashBasis:"No operating cash", proxy:15,
    inputs:{stalls:6, volume:100, benchmark:2_000_000, referenceYears:10, referenceStalls:40, price:600000, years:20, rate:8, closing:2,
      unitBuild:40000, upgrade:90000, tax:1, postCost:30000, perPost:12, fixed:5000, insurance:2000, ports:2, perCharger:500,
      cash:0, conversion:0, displaced:0}};
  const preferredBase = screenLedger(ledger).perCharge!, preferredHigh = screenLedger(ledger,{upgrade:135000}).perCharge!;
  const working = {
    mixId:mix, stalls:4, price:600000, baseUtility:90000, higherUtility:null,
    retainedCash:0, conversionCost:0, annualDisplaced:0, condition:"Confirm the access conflict.",
    source:"https://example.org/terms", asOf:"2026-11-01", status:"needs-review", drawingAvailable:true,
    support:null, supportedStalls:null, baseCost:null, higherCost:null, higherEstimated:true, benchmark:null,
    reason:"Confirm the access conflict.", parts:[{area:"Example court",stalls:4}], layoutRevision:"example-revision",
  };
  const preferred = {role:"preferred", id:preferredMix, title:"Six stall test", stalls:6, base:preferredBase, high:preferredHigh,
    higherEstimated:true, higherUtility:null, condition:"Confirm the aisle.", ledger};
  await page.route("**/api/actions/charging?site=*", route => route.fulfill({json:{
    site:{deal_id:id, name:"Example site", charging:{workingLayout:working, decisionLayouts:{preferred}}},
    source:"a".repeat(24), history:[], screens:[], canWrite:true}}));
  const polygon = [[19,28],[26,28],[26,50],[19,50]];
  await page.route("**/api/data/space-options?*", route => {
    const params = new URL(route.request().url()).searchParams;
    return route.fulfill({json:{drawing:params.get("mix") === mix ? {
      mixId:mix, image:{id:"example", src:"/fixtures/shared-acquisition-parcel.svg", kind:"site-plan", source:"Example plan", date:"2026-11-01", width:200,height:180},
      zones:[{kind:"parking",label:"Example court",points:[[10,15],[85,15],[85,68],[10,68]]}],
      sketch:{stalls:[polygon,polygon.map(([x,y])=>[x+9,y]),polygon.map(([x,y])=>[x+18,y]),polygon.map(([x,y])=>[x+27,y])],aisles:[],approach:[]},
    }:null}});
  });
  await page.goto("/charging?site="+id+"&view=explain&basis=working&layout="+mix+"#cost");
  const shared = page.getByRole("region", {name:"Shared acquisition layout"});
  await expect(shared.getByRole("link", {name:"Open the 4-stall drawing"})).toBeVisible();
  await expect(shared).toContainText("Needs review");
  await expect(shared).toContainText("Confirm the access conflict.");
  await expect(page.getByText("Base / charge")).toBeVisible();
  await expect(page.locator(".short-case-costs")).toContainText("Unknown");
  await expect(page.getByRole("status").filter({hasText:"Needs review"})).toContainText("Confirm the access conflict.");
  await expect(page.getByText("This filed layout is not yet priced.")).toBeVisible();
  await expect(page.getByRole("link", {name:"Open the preferred layout cost"})).toBeVisible();
  await expect(page.getByText("different layout")).toBeVisible();
  await expect(page.locator("body")).not.toContainText(amounts(preferredBase,2));
  await expect(page.locator("body")).not.toContainText(amounts(preferredHigh,2));
  await expect(page.locator("#cost")).toHaveCount(1);
});
