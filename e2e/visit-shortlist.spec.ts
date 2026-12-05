import { expect, test } from "@playwright/test";
import { mkdir, readFile } from "node:fs/promises";
import type { NativeVisit, NativeVisitCommand } from "../lib/selection/nativeVisit";
import type { SelectionRow } from "../lib/selection/screen";
import type { VisitAlternative, VisitRecommendation } from "../lib/selection/visitRecommendations";

const option:VisitAlternative={key:"yard@case",footprintId:"yard",stalls:6,supportedStalls:4,conditionalStalls:2,condition:"Keep the drive aisle open",
  support:"conditional",checks:["Check exit clearance"],areas:["Rear yard"],baseCost:17,highCost:19,benchmark:20.03,price:750000,baseUtility:100000,
  highUtility:200000,utilityBasis:"Modeled allowance",priceBasis:"Whole-property offer",cashBasis:"Operating records",
  validation:"Confirm operator access",retainedCash:50000,netCashCredit:-2500,conversionCost:null,displacedIncome:null,priceDate:null,sourceUrl:null,terms:"purchase"};
const row:SelectionRow={id:"PIPE-TST-9931",city:"PHX",name:"Example wash",mapped:true,stage:"Review",mirrorStage:"Review",geometry:"Rear yard",
  section:"Diligence",amount:null,financeVisible:true,priority:"Test conversion",instruction:"Inspect ingress",readiness:"Review",option:"Conversion",assessed:true,
  visitFacts:{serviceArea:"near_0_5",serviceAreaMethod:"reviewed-frame",serviceAreaDistanceRangeMi:[1.011,1.029],serviceAreaPolygon:"Example polygon",serviceAreaFrame:{frameId:"example-frame",layoutRevision:"example-revision",reviewedOn:"2026-12-01",countyCheckedOn:"2026-11-28",countySource:"https://example.test/county-proof",layoutSource:"https://example.test/layout",bounds:[0,0,1,1]}},
  evidenceDate:"",quickLube:false,asking:"$800,000",visitContact:"Example broker"};
const rec:VisitRecommendation={siteId:row.id,city:"PHX",rank:1,status:"recommended",reasons:["Operating wash inside the service area"],nextCheck:"Measure rear aisle",
  alternatives:[option],sourceRevision:"current-cost",layoutRevision:"current-layout"};
const other={...row,id:"PIPE-TST-9932",name:"Example service yard"};
const held:VisitRecommendation={...rec,rank:null,status:"hold",siteId:other.id,reasons:["Withdrawn offering"],nextCheck:"Check availability",alternatives:[]};
const data={rows:[row,other],visitRecommendations:[rec,held],hasInputs:true,mismatches:0};
const attribution={actor:"Example coordinator",updatedAt:"2026-12-06T08:00:00Z"};

test("native visit recommendations and coordination survive filtering and reload",async({page},info)=>{
  const visits:Record<string,NativeVisit>={};
  await page.route("**/api/data/selection-review",r=>r.fulfill({json:data}));
  await page.route("**/api/actions/field-visits",async route=>{
    if(route.request().method()==="GET")return route.fulfill({json:{visits,canChoose:true,canCoordinate:true}});
    const command=route.request().postDataJSON() as NativeVisitCommand;
    const visit=visits[command.siteId] ?? {siteId:command.siteId,version:0,choice:null,booking:null};
    expect(command.expectedVersion).toBe(visit.version);
    expect(route.request().headers()["idempotency-key"]).toBeTruthy();
    visits[command.siteId]={...visit,version:visit.version+1,...("choice" in command ? {choice:{...command.choice,...attribution}} : {booking:{...command.booking,...attribution}})};
    await route.fulfill({json:{visit:visits[command.siteId]}});
  });
  await page.goto("/selection-review?disposition=Shortlist");
  await page.getByRole("link",{name:"Visit shortlist",exact:true}).click();
  const card=page.getByRole("article",{name:"Example wash"});
  await expect(page.getByRole("article")).toHaveCount(1);
  await expect(card.getByText("Operating wash inside the service area")).toBeVisible();
  await expect(card.getByText("Reviewed frame · 1.01–1.03 mi across the frame · Example polygon")).toBeVisible();
  await expect(card.getByRole("link",{name:"County evidence"})).toHaveAttribute("href","https://example.test/county-proof");
  await expect(card.getByText(/6 stalls.*Conditional.*Base \$17.00/)).toBeVisible();
  await expect(card.locator("p").filter({hasText:/Net annual operating cash credited.*-\$2,500/})).toBeVisible();
  await card.getByText("Layouts and cost assumptions (1)").click();
  await expect(card.getByText("Check exit clearance",{exact:false})).toBeVisible();
  await expect(card.getByRole("link",{name:"Open site cost model"})).toHaveAttribute("href",/site=PIPE-TST-9931/);
  await expect(card.getByRole("link",{name:"Review site contacts and correspondence"})).toHaveAttribute("href",/site=PIPE-TST-9931/);
  expect(await page.locator("main").evaluate(el=>el.scrollWidth<=el.clientWidth)).toBeTruthy();
  await card.getByText("Layouts and cost assumptions (1)").click();
  await page.getByRole("heading",{name:"Visit shortlist",exact:true}).scrollIntoViewIfNeeded();
  await mkdir("review-shots",{recursive:true});
  await page.screenshot({path:"review-shots/"+info.project.name+"-visit-shortlist.png",animations:"disabled"});
  await card.getByRole("button",{name:"Edit visit choice"}).click();
  await card.getByLabel("Visit decision").selectOption("Visit");
  await card.getByLabel("Preferred visit date").fill("2026-12-15");
  await card.getByRole("button",{name:"Save choice"}).click();
  await expect(card.getByText("Visit choice saved.")).toBeVisible();
  await expect(card.getByText("Unconfirmed",{exact:true})).toBeVisible();
  await expect(card.getByText(/Booking readiness.*Evidence needed first/)).toBeVisible();
  await card.getByRole("button",{name:"Update booking"}).click();
  await card.getByLabel("Booking status").selectOption("Ready to arrange");
  await card.getByLabel("Evidence or booking condition").fill("Broker confirmed access");
  await card.getByLabel("Evidence URL or internal reference").fill("Run Log 42");
  await card.getByLabel("Evidence date").fill("2026-12-05");
  await card.getByLabel("Broker-confirmed visit date").fill("2026-12-16");
  await card.getByRole("button",{name:"Save booking"}).click();
  await expect(card.getByText("Booking update saved.")).toBeVisible();
  await page.reload();
  await expect(card.getByText("2026-12-15",{exact:true})).toBeVisible();
  await expect(card.getByText("2026-12-16",{exact:true})).toBeVisible();
  await expect(card.getByText(/Booking evidence.*Run Log 42/)).toBeVisible();
  const pending=page.waitForEvent("download");
  await page.getByRole("button",{name:"Export these sites (CSV)"}).click();
  const csv=await readFile((await (await pending).path())!,"utf8");
  expect(csv).toContain('"Visit","2026-12-15","Ready to arrange","2026-12-16"');
  expect(csv).not.toContain(other.id);
  expect(csv).toContain('"-2500","50000","Operating records","Unmodeled","Unmodeled"');
  await page.getByLabel("Visit list").selectOption("all");
  await expect(page.getByRole("article")).toHaveCount(2);
  await page.getByLabel("Booking readiness").selectOption("On hold");
  await expect(page.getByRole("article")).toHaveCount(1);
  await expect(page.getByRole("article").getByText("Withdrawn offering")).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Booking readiness")).toHaveValue("On hold");
  await page.getByRole("link",{name:"Acquisition shortlist",exact:true}).click();
  await expect(page.getByRole("heading",{name:"Acquisition shortlist"})).toBeVisible();
});

test("view-only and unavailable visit records preserve read access to recommendations",async({page})=>{
  await page.route("**/api/data/selection-review",r=>r.fulfill({json:data}));
  await page.route("**/api/actions/field-visits",r=>r.fulfill({json:{visits:{},canChoose:false,canCoordinate:false}}));
  await page.goto("/selection-review?view=visits");
  await expect(page.getByRole("article").getByText("To decide",{exact:true})).toBeVisible();
  await expect(page.getByRole("button",{name:"Edit visit choice"})).toHaveCount(0);
  await expect(page.getByRole("button",{name:"Update booking"})).toHaveCount(0);
  await page.route("**/api/actions/field-visits",r=>r.fulfill({status:503,body:"Unavailable"}));
  await page.reload();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Visit choices and booking records are unavailable");
  await expect(page.getByRole("article")).toHaveCount(1);
  await expect(page.getByRole("button",{name:"Save choice"})).toHaveCount(0);
});

test("released visit shortlist matches native ranked recommendations and authenticated visit records",async({page})=>{
  test.skip(process.env.MAP_PRODUCTION_CHECK!=="1","Requires the released application.");
  const result=await page.request.get("/api/data/selection-review");
  expect(result.ok()).toBe(true);
  const {rows,visitRecommendations:recs}=await result.json() as {rows:SelectionRow[];visitRecommendations:VisitRecommendation[]};
  expect(recs.length).toBeGreaterThan(0);
  expect(new Set(recs.map(r=>r.siteId))).toEqual(new Set(rows.filter(r=>r.financeVisible).map(r=>r.id)));
  const live=await page.request.get("/api/actions/field-visits");
  expect(live.ok()).toBe(true);
  const {canChoose,canCoordinate,visits}=await live.json() as {canChoose:boolean;canCoordinate:boolean;visits:Record<string,NativeVisit>};
  await page.goto("/selection-review?view=visits");
  const cards=page.getByRole("article");
  await expect(cards).toHaveCount(recs.filter(r=>r.status==="recommended").length);
  await page.getByLabel("Visit list").selectOption("all");
  await expect(cards).toHaveCount(recs.length);
  await expect(page.getByLabel("Visitor choice")).toBeEnabled();
  const sample=recs.find(r=>r.alternatives.length) || recs[0];
  const card=page.locator("li[id="+sample.siteId+"]").getByRole("article");
  await expect(card.getByText(sample.nextCheck,{exact:false}).first()).toBeVisible();
  await expect(card.getByRole("button",{name:"Edit visit choice"})).toHaveCount(canChoose?1:0);
  await expect(card.getByRole("button",{name:"Update booking"})).toHaveCount(canCoordinate?1:0);
  await expect(card.getByText(visits[sample.siteId]?.choice?.decision || "To decide",{exact:true}).first()).toBeVisible();
  if(sample.alternatives.length) {
    await card.getByText("Layouts and cost assumptions ("+sample.alternatives.length+")").click();
    await expect(card.getByRole("link",{name:"Open site cost model"})).toHaveAttribute("href",new RegExp("site="+sample.siteId));
  }
});
