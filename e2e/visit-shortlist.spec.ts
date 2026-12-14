import { expect, test, type Page } from "@playwright/test";
import { mkdir, readFile } from "node:fs/promises";
import { nativeVisitCommand, type NativeVisit } from "../lib/selection/nativeVisit";
import type { SelectionRow } from "../lib/selection/screen";
import type { VisitAlternative, VisitRecommendation } from "../lib/selection/visitRecommendations";
import type { VisitScreen } from "../lib/selection/visitScreen";

const option:VisitAlternative={key:"yard@case",footprintId:"yard",screenIndex:0,stalls:6,supportedStalls:4,conditionalStalls:2,condition:"Keep the drive aisle open",
  support:"conditional",checks:["Check exit clearance"],areas:["Rear yard"],baseCost:17,highCost:19,benchmark:20.03,price:750000,baseUtility:100000,
  highUtility:200000,utilityBasis:"Modeled allowance",priceBasis:"Whole-property offer",cashBasis:"Operating records",
  validation:"Confirm operator access",retainedCash:50000,netCashCredit:-2500,conversionCost:null,displacedIncome:null,priceDate:null,sourceUrl:null,terms:"purchase"};
const row:SelectionRow={id:"PIPE-PHX-9931",city:"PHX",name:"Example wash",mapped:false,hasRecord:true,pipelineTrack:"charging",stage:"Review",mirrorStage:"Review",geometry:"Rear yard",
  section:"Diligence",amount:null,financeVisible:true,priority:"Test conversion",instruction:"Inspect ingress",readiness:"Review",option:"Conversion",assessed:true,
  visitFacts:{serviceArea:"near_0_5",serviceAreaMethod:"reviewed-frame",serviceAreaDistanceRangeMi:[1.011,1.029],serviceAreaPolygon:"Example polygon",serviceAreaFrame:{frameId:"example-frame",layoutRevision:"example-revision",reviewedOn:"2026-12-01",countyCheckedOn:"2026-11-28",countySource:"https://example.test/county-proof",layoutSource:"https://example.test/layout",bounds:[0,0,1,1]}},
  evidenceDate:"",quickLube:false,asking:"$800,000",visitContact:"Example broker"};
const rec:VisitRecommendation={siteId:row.id,city:"PHX",rank:1,status:"recommended",reasons:["Operating wash inside the service area"],nextCheck:"Measure rear aisle",
  alternatives:[option],sourceRevision:"current-cost",layoutRevision:"current-layout"};
const other={...row,id:"PIPE-PHX-9932",pipelineTrack:"service" as const,hasRecord:false,name:"Example service yard"};
const held:VisitRecommendation={...rec,rank:null,status:"hold",siteId:other.id,reasons:["Withdrawn offering"],nextCheck:"Check availability",alternatives:[{...option,key:"small",footprintId:"small",stalls:2,baseCost:32},option]};
const additional=Array.from({length:5},(_,i)=>({...row,id:"PIPE-PHX-"+(9940+i),name:"Example premises "+(i+1),mapped:true}));
const data={rows:[row,...additional,other],visitRecommendations:[rec,
  ...additional.map((site,i)=>({...rec,siteId:site.id,rank:i+2})),held],hasInputs:true,mismatches:0};
const attribution={actor:"Example coordinator",updatedAt:"2026-12-06T08:00:00Z"};
const verified={
  scopeKey:"rear-yard-v1",access:"verified",staffing:"verified",power:"verified",rights:"verified",condition:"verified",
  availableKw:1150,availableOn:"2027-02-01",neededOn:"2027-04-01",utilityQuote:150000,posts:1,conversion:32000,displaced:0,
  asOf:"2025-10-30",source:"Synthetic site survey",note:"Gate open overnight and tenant release confirmed."
} as const;

// The site and portfolio read the same revision, including after an evidence save.
function assessed(scopeKey:string,visit?:NativeVisit):VisitRecommendation {
  const reviewed=visit?.evidence?.scopeKey===scopeKey;
  const state=reviewed ? "clear" : "open";
  const screen:VisitScreen={scopeKey,reviewed,state,stale:!!visit?.evidence && !reviewed,stressAssumed:!reviewed,stalls:6,
    checks:([["access","Access and hours"],["staffing","Staffing"],["power","Power and timing"],
      ["rights","Control and cost"],["condition","Property constraints"]] as const).map(([id,label])=>({
        id,label,state,detail:reviewed ? "Confirmed by the reviewer." : "Check against the proposed footprint.",
      })),
    trials:[
      {stalls:6,posts:1,loadKw:1020,baseUtility:100000,highUtility:200000,base:17,high:19,stress:reviewed ? 19.1 : 20.5,extraPost:24,annualRoom:reviewed ? 5000 : -2000},
      {stalls:5,posts:1,loadKw:850,baseUtility:100000,highUtility:200000,base:18,high:20,stress:21.37,extraPost:27,annualRoom:-10000},
    ]};
  return {...rec,screen,alternatives:[{...option,screen}]};
}

async function visitFixtures(page:Page,editable:boolean,revision:{key:string;seed?:boolean}={key:verified.scopeKey,seed:true}) {
  const visits:Record<string,NativeVisit>={};
  if(revision.seed)visits[row.id]={siteId:row.id,version:1,booking:null,choice:null,evidence:{...verified,...attribution,version:1}};
  const reviewedRow=()=>({...row,visitEvidence:visits[row.id]?.evidence});
  const assessment=()=>assessed(revision.key,visits[row.id]);
  await page.route("**/api/data/selection-review",r=>r.fulfill({json:{...data,
    rows:data.rows.map(site=>site.id===row.id ? reviewedRow() : site),
    visitRecommendations:data.visitRecommendations.map(item=>item.siteId===row.id ? assessment() : item),
  }}));
  await page.route("**/api/data/deals",r=>r.fulfill({json:{type:"FeatureCollection",features:
    data.rows.filter(site=>site.hasRecord).map(site=>({type:"Feature",geometry:site.mapped ? {type:"Point",coordinates:[-112.1,33.5]} : null,
      properties:{deal_id:site.id,city:site.city,name:site.name,kind:"pipeline",stage:"1 Desk screen",stage_group:"desk",
        business_type:"Car wash",address:"Example parcel",pipelineTrack:"charging",broker:site.visitContact}}))}}));
  await page.route("**/api/actions/status",r=>r.fulfill({json:{enabled:true,actionRole:editable?"reviewer":"viewer",username:"fixture-reviewer"}}));
  await page.route("**/api/actions/field-visits*",async route=>{
    const rid=new URL(route.request().url()).searchParams.get("site");
    if(route.request().method()==="GET"){
      const register={visits:rid ? (visits[rid] ? {[rid]:visits[rid]} : {}) : visits,canChoose:editable,canCoordinate:editable};
      return route.fulfill({json:rid ? {...register,row:rid===row.id ? reviewedRow() : data.rows.find(site=>site.id===rid) ?? null,
        recommendation:rid===row.id ? assessment() : data.visitRecommendations.find(item=>item.siteId===rid) ?? null} : register});
    }
    expect(editable).toBe(true);
    const command=nativeVisitCommand.parse(route.request().postDataJSON());
    const visit=visits[command.siteId] ?? {siteId:command.siteId,version:0,choice:null,booking:null};
    expect(command.expectedVersion).toBe(visit.version);
    expect(route.request().headers()["idempotency-key"]).toBeTruthy();
    const version=visit.version+1;
    visits[command.siteId]={...visit,version,...("choice" in command ? {choice:{...command.choice,...attribution}} :
      "evidence" in command ? {evidence:{...command.evidence,...attribution,version}} :
      {booking:{...command.booking,...attribution,evidenceVersion:visit.evidence?.version}})};
    await route.fulfill({json:{visit:visits[command.siteId]}});
  });
  return visits;
}

test("native visit recommendations and coordination survive filtering and reload",async({page},info)=>{
  await visitFixtures(page,true);
  await page.goto("/selection-review?disposition=Shortlist");
  await page.getByRole("link",{name:"Visit recommendations",exact:true}).click();
  const card=page.getByRole("article",{name:"Example wash"});
  await expect(page.getByRole("article")).toHaveCount(6);
  await expect(page.getByRole("article").last()).toContainText("#6");
  await expect(page.getByRole("button",{name:"Edit visit choice"})).toHaveCount(0);
  await expect(page.getByRole("button",{name:"Update booking"})).toHaveCount(0);
  await expect(card.getByText("Operating wash inside the service area")).toBeVisible();
  await expect(card.getByText("Reviewed frame · 1.01–1.03 mi across the frame · Example polygon")).toBeVisible();
  await expect(card.getByRole("link",{name:"County evidence"})).toHaveAttribute("href","https://example.test/county-proof");
  await expect(card.getByText(/6 stalls.*Conditional.*Base \$17.00/)).toBeVisible();
  await expect(card.locator("p").filter({hasText:/Net annual operating cash credited.*-\$2,500/})).toBeVisible();
  await card.getByText("Layouts and cost assumptions (1)").click();
  await expect(card.locator("details.visit-cases").getByText("Check exit clearance",{exact:false})).toBeVisible();
  await expect(card.getByRole("link",{name:"Open site cost model"})).toHaveAttribute("href",/site=PIPE-PHX-9931/);
  const model=new URL((await card.getByRole("link",{name:"Inspect this layout in the cost model"}).getAttribute("href"))!,page.url());
  expect(Object.fromEntries(model.searchParams)).toMatchObject({site:row.id,basis:"screen",layout:option.footprintId,visitRow:"0",visitSource:rec.sourceRevision});
  expect(await page.locator("main").evaluate(el=>el.scrollWidth<=el.clientWidth)).toBeTruthy();
  await card.getByText("Layouts and cost assumptions (1)").click();
  await page.getByRole("heading",{name:"Visit recommendations",exact:true}).scrollIntoViewIfNeeded();
  await mkdir("review-shots",{recursive:true});
  await page.screenshot({path:"review-shots/"+info.project.name+"-visit-shortlist.png",animations:"disabled"});
  const open=card.getByRole("link",{name:"Open site visit",exact:true});
  const link=new URL((await open.getAttribute("href"))!,page.url());
  expect(link.searchParams.get("site")).toBe(row.id);
  expect(link.searchParams.get("panel")).toBe("visit");
  await open.click();
  const drawer=page.locator("aside.drawer[data-record="+row.id+"]");
  await expect(drawer.getByRole("tab",{name:"Visit",exact:true})).toHaveAttribute("aria-selected","true");
  const booking=drawer.getByRole("region",{name:"Visit coordination",exact:true});
  await booking.scrollIntoViewIfNeeded();
  await page.screenshot({path:"review-shots/"+info.project.name+"-site-visit.png",animations:"disabled"});
  await booking.getByRole("button",{name:"Edit visit choice"}).click();
  await booking.getByLabel("Visit decision").selectOption("Visit");
  await booking.getByLabel("Preferred visit date").fill("2026-12-15");
  await booking.getByRole("button",{name:"Save choice"}).click();
  await expect(booking.getByText("Visit choice saved.")).toBeVisible();
  await expect(booking.getByText("Unconfirmed",{exact:true})).toBeVisible();
  await booking.getByRole("button",{name:"Update booking"}).click();
  await booking.getByLabel("Booking status").selectOption("Ready to arrange");
  await booking.getByLabel("Evidence or booking condition").fill("Broker confirmed access");
  await booking.getByLabel("Evidence URL or internal reference").fill("Run Log 42");
  await booking.getByLabel("Evidence date").fill("2026-12-05");
  await booking.getByLabel("Broker-confirmed visit date").fill("2026-12-16");
  await booking.getByRole("button",{name:"Save booking"}).click();
  await expect(booking.getByText("Booking update saved.")).toBeVisible();
  await page.reload();
  await expect(booking.getByText("2026-12-15",{exact:true})).toBeVisible();
  await expect(booking.getByText("2026-12-16",{exact:true})).toBeVisible();
  await expect(booking.getByText(/Booking evidence.*Run Log 42/)).toBeVisible();
  await drawer.getByRole("link",{name:"Review site contacts and correspondence"}).click();
  await expect(drawer.getByRole("tab",{name:"Activity",exact:true})).toHaveAttribute("aria-selected","true");
  await page.goto(link.searchParams.get("returnTo")!);
  await expect(card.getByText("2026-12-16",{exact:false}).first()).toBeVisible();
  const pending=page.waitForEvent("download");
  await page.getByRole("button",{name:"Export these sites (CSV)"}).click();
  const csv=await readFile((await (await pending).path())!,"utf8");
  expect(csv).toContain('"Visit","2026-12-15","Ready to arrange","2026-12-16"');
  expect(csv).not.toContain(other.id);
  expect(csv).toContain('"-2500","50000","Operating records","Unmodeled","Unmodeled"');
  await page.getByLabel("Visit list").selectOption("charging");
  await expect(page.getByRole("article")).toHaveCount(6);
  await expect(page.getByText("6 sites shown · 6 screened")).toBeVisible();
  await page.getByLabel("Visit list").selectOption("all");
  await expect(page.getByRole("article")).toHaveCount(7);
  await page.getByLabel("Booking readiness").selectOption("On hold");
  await expect(page.getByRole("article")).toHaveCount(1);
  await expect(page.getByRole("article").getByText("Withdrawn offering")).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Booking readiness")).toHaveValue("On hold");
  await page.getByRole("link",{name:"Acquisition shortlist",exact:true}).click();
  await expect(page.getByRole("heading",{name:"Acquisition shortlist"})).toBeVisible();
});

test("native visit recommendations and coordination require evidence for the reviewed revision",async({page},info)=>{
  const revision={key:String(verified.scopeKey)};
  const visits=await visitFixtures(page,true,revision);
  await page.goto("/?funnel=pipeline&site="+row.id+"&city=PHX&sheet=full&panel=visit");
  const drawer=page.locator("aside.drawer[data-record="+row.id+"]");
  const checks=drawer.getByRole("region",{name:"Visit checks",exact:true});
  const booking=drawer.getByRole("region",{name:"Visit coordination",exact:true});
  const readiness=booking.getByLabel("Booking status").locator('option[value="Ready to arrange"]');
  const review=booking.getByRole("form",{name:"Visit evidence"});
  await expect(checks.getByText("0 of 5 verified")).toBeVisible();
  await checks.getByText("Compare stall counts").click();
  await expect(checks.getByText("$21.37",{exact:true})).toBeVisible();
  await mkdir("review-shots",{recursive:true});
  await checks.screenshot({path:"review-shots/"+info.project.name+"-visit-checks.png",animations:"disabled"});
  await booking.getByRole("button",{name:"Update booking"}).click();
  await expect(readiness).toHaveJSProperty("disabled",true);
  await booking.getByRole("button",{name:"Cancel"}).click();
  await booking.getByRole("button",{name:"Record visit evidence"}).click();
  await expect(review.locator('select[name="scopeKey"]')).toHaveValue(revision.key);
  for(const key of ["access","staffing","power","rights","condition"])
    await review.locator("select[name="+key+"]").selectOption("verified");
  for(const key of ["posts","availableKw","availableOn","neededOn","utilityQuote","conversion","displaced","source","asOf","note"] as const)
    await review.locator("[name="+key+"]").fill(String(verified[key]));
  await expect(review.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).resolves.toBeTruthy();
  await review.getByRole("button",{name:"Save evidence"}).click();
  await expect(booking.getByText("Visit evidence saved.")).toBeVisible();
  expect(visits[row.id]?.evidence).toMatchObject({...verified,version:1});
  await expect(checks.getByText("5 of 5 verified")).toBeVisible();
  await page.reload();
  await expect(checks.getByText("5 of 5 verified")).toBeVisible();
  await booking.getByRole("button",{name:"Update booking"}).click();
  await expect(readiness).toHaveJSProperty("disabled",false);
  await booking.getByLabel("Booking status").selectOption("Ready to arrange");
  await booking.getByLabel("Evidence or booking condition").fill("Operator confirmed entry.");
  await booking.getByLabel("Broker-confirmed visit date").fill("2027-01-14");
  await booking.getByRole("button",{name:"Save booking"}).click();
  await expect(booking.getByText("Booking update saved.")).toBeVisible();

  revision.key="rear-yard-v2";
  await page.reload();
  await expect(checks.getByText(/previous review covers a different layout/)).toBeVisible();
  await expect(checks.getByText("0 of 5 verified")).toBeVisible();
  await expect(booking.getByText("2027-01-14",{exact:true})).toBeVisible();
  await booking.getByRole("button",{name:"Update booking"}).click();
  await expect(readiness).toHaveJSProperty("disabled",true);
  await booking.getByRole("button",{name:"Cancel"}).click();
  await booking.getByRole("button",{name:"Update visit evidence"}).click();
  await expect(review.locator('select[name="scopeKey"]')).toHaveValue(revision.key);
  await expect(review.locator('select[name="power"]')).toHaveValue("open");
  await expect(review.locator('input[name="displaced"]')).toHaveValue("");
});

test("view-only and unavailable visit records preserve read access to recommendations",async({page})=>{
  await visitFixtures(page,false);
  await page.goto("/?funnel=pipeline&site="+row.id+"&city=PHX&sheet=full&panel=visit");
  await expect(page.getByRole("region",{name:"Visit checks"}).getByText("5 of 5 verified")).toBeVisible();
  await expect(page.getByRole("button",{name:/visit evidence/i})).toHaveCount(0);
  const path="/selection-review?view=visits&market=PHX&cohort=all&scope="+other.id;
  await page.goto(path);
  const card=page.getByRole("article",{name:other.name});
  await expect(page.getByRole("article")).toHaveCount(1);
  const open=card.getByRole("link",{name:"Open site visit",exact:true});
  const link=new URL((await open.getAttribute("href"))!,page.url());
  expect(link.pathname).toBe("/site-review/"+other.id);
  expect(new URL(link.searchParams.get("returnTo")!,page.url()).searchParams.get("scope")).toBe(other.id);
  await open.click();
  const booking=page.getByRole("region",{name:"Visit coordination",exact:true});
  await expect(booking.getByText("To decide",{exact:true})).toBeVisible();
  await expect(page.getByRole("button",{name:"Edit visit choice"})).toHaveCount(0);
  await expect(page.getByRole("button",{name:"Update booking"})).toHaveCount(0);
  await page.route("**/api/actions/field-visits*",r=>r.fulfill({status:503,body:"Unavailable"}));
  await page.goto(path);
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Visit choices and booking records are unavailable");
  await expect(card.getByText("Withdrawn offering")).toBeVisible();
  await expect(card.getByText("Recommended visit layout",{exact:true})).toHaveCount(0);
  await expect(card.locator("p").filter({hasText:/Largest measured layout.*6 stalls.*Base \$17.00/})).toBeVisible();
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
  await page.getByLabel("Visit list").selectOption("charging");
  const activeIds=rows.filter(row=>row.financeVisible && row.pipelineTrack==="charging" && ["PHX","LAS","MIA"].includes(row.city) && !row.visitFacts?.land).map(row=>row.id).sort();
  await expect(cards).toHaveCount(activeIds.length);
  expect((await page.locator(".shortlist-results > li").evaluateAll(items=>items.map(item=>item.id))).sort()).toEqual(activeIds);
  await page.getByLabel("Visit list").selectOption("all");
  await expect(cards).toHaveCount(recs.length);
  const targets=await page.locator(".shortlist-results > li").evaluateAll(items=>items.map(item=>{
    const link=[...item.querySelectorAll("a")].find(a=>a.textContent?.trim()==="Open site visit");
    return {id:item.id,href:link?.href};
  }));
  const byId=new Map(rows.map(row=>[row.id,row]));
  expect(targets.every(({id,href})=>{
    const row=byId.get(id);
    if (!row || !href) return false;
    const target=new URL(href);
    return row.hasRecord || row.mapped ? target.pathname==="/" && target.searchParams.get("site")===id
      && target.searchParams.get("city")===row.city && target.searchParams.get("panel")==="visit" && target.searchParams.get("sheet")==="full"
      : target.pathname==="/site-review/"+encodeURIComponent(id);
  })).toBe(true);
  await expect(page.getByLabel("Visitor choice")).toBeEnabled();
  await expect(page.getByRole("button",{name:"Edit visit choice"})).toHaveCount(0);
  await expect(page.getByRole("button",{name:"Update booking"})).toHaveCount(0);
  const sample=recs.find(r=>r.alternatives.length) || recs[0];
  const card=page.locator("li[id="+sample.siteId+"]").getByRole("article");
  await expect(card.getByText(sample.nextCheck,{exact:false}).first()).toBeVisible();
  if(sample.alternatives.length) {
    await card.getByText("Layouts and cost assumptions ("+sample.alternatives.length+")").click();
    await expect(card.getByRole("link",{name:"Open site cost model"})).toHaveAttribute("href",new RegExp("site="+sample.siteId));
  }
  const site=await page.request.get("/api/actions/field-visits?site="+encodeURIComponent(sample.siteId));
  expect(site.ok()).toBe(true);
  const scoped=await site.json();
  expect(scoped.recommendation).toEqual(sample);
  expect(scoped.row.id).toBe(sample.siteId);
  expect(scoped.visits).toEqual(visits[sample.siteId] ? {[sample.siteId]:visits[sample.siteId]} : {});
  await card.getByRole("link",{name:"Open site visit",exact:true}).click();
  const booking=page.getByRole("region",{name:"Visit coordination",exact:true});
  await expect(booking.getByText(visits[sample.siteId]?.choice?.decision || "To decide",{exact:true}).first()).toBeVisible();
  await expect(booking.getByRole("button",{name:"Edit visit choice"})).toHaveCount(canChoose?1:0);
  await expect(booking.getByRole("button",{name:"Update booking"})).toHaveCount(canCoordinate?1:0);
});

test("shared acquisition review links the exact drawing and cost assumptions",async({page},info)=>{
  const working={mixId:"front-court",stalls:6,price:750000,baseUtility:100000,higherUtility:null,
    baseCost:17.25,higherCost:null,reason:"Confirm shared access",condition:"Confirm shared access",status:"priced",
    support:"conditional",drawingAvailable:true,asOf:"2026-12-01",source:"https://example.test/source",order:1,
    retainedCash:0,conversionCost:0,annualDisplaced:0,parts:[{area:"Front court",stalls:6}]};
  await page.route("**/api/data/selection-review",r=>r.fulfill({json:{
    ...data,rows:[{...row,charging:{workingLayout:working}}]
  }}));
  await page.goto("/selection-review?view=shared");
  await expect(page.getByRole("heading",{name:"Shared acquisition review",exact:true})).toBeVisible();
  const card=page.getByRole("article").filter({hasText:row.name});
  await expect(card.getByText("$17.25",{exact:true})).toBeVisible();
  await expect(card.getByText(/\+50% estimate/)).toBeVisible();
  const cost=new URL((await card.getByRole("link",{name:"$17.25",exact:true}).getAttribute("href"))!,page.url());
  expect(cost.searchParams.get("site")).toBe(row.id);
  expect(cost.hash).toBe("#cost");
  await expect(card.getByText("conditional fit")).toBeVisible();
  await mkdir("review-shots",{recursive:true});
  await page.screenshot({path:"review-shots/"+info.project.name+"-shared-acquisition.png",animations:"disabled"});
  const sketch=new URL((await card.getByRole("link",{name:"Open parcel drawing"}).getAttribute("href"))!,page.url());
  expect(sketch.searchParams.get("spaceSite")).toBe(row.id);
  expect(sketch.searchParams.get("mix")).toBe(working.mixId);
  const ledger=new URL((await card.getByRole("link",{name:"View cost assumptions"}).getAttribute("href"))!,page.url());
  expect(ledger.searchParams.get("basis")).toBe("working");
  expect(ledger.searchParams.get("layout")).toBe(working.mixId);
  expect(ledger.searchParams.get("site")).toBe(row.id);
  await expect(page.getByRole("link",{name:"Download review (CSV)"})).toHaveAttribute("href",/format=shared-csv/);
});
