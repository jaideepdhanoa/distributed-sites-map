import assert from "node:assert/strict";
import test from "node:test";
import { acquisitionOffer } from "../../lib/charging/acquisitionOffer";
import { calculate, initialCase, modelVersion } from "../../lib/charging/model";
import { groundPrices } from "../../lib/charging/groundPrices";
import { summarize } from "../../lib/charging/summary";
import { pipelineCost, pricedCaseContext, screenBasis } from "../../lib/charging/pipelineCost";
import { listScreen, listSpace } from "../../lib/charging/listScreen";
import { displayedFit } from "../../lib/charging/pipelineCost";
import type { PreliminaryCost } from "../../lib/charging/preliminary";
import { compareUtility, utilityEvidence, type UtilityLayout } from "../../lib/charging/utility";
import { siteReadings } from "../../lib/siteMeasures";
import type { PipelineFit } from "../../lib/spaces/pipelineFit";
import { applyPhotoChecks } from "../../lib/spaces/photoChecks";
import { acquisitionReview } from "../../lib/selection/acquisitionShortlist";
import { recommendVisits } from "../../lib/selection/visitRecommendations";
import type { SelectionRow } from "../../lib/selection/screen";
import { fitProjectionMatches } from "../../scripts/verify-visit-projection.mjs";
import type { DealProps } from "../../lib/types";

const fit:PipelineFit = {value:"Earlier estimate", count:12, basis:"Earlier layout",
  groundFit:{status:"conditional",low:4,high:7,checks:["Check the shared aisle during the wash queue."]}};
const checked = {status:"verified" as const,low:4,high:4,checks:[]};

test("pipeline, comparison and map keep the supported count beside its conditional ceiling",()=>{
  const display = displayedFit(fit)!;
  assert.equal(display.value,"4 supported · up to 7 conditional");
  assert.equal(display.count,4);
  assert.match(display.basis,/shared aisle/);
  const pins = siteReadings({chargingSpace:fit} as DealProps);
  assert.equal(pins.spaces.pin,"4–7 spaces");
  assert.equal(pins.spaces.mark,"ring");
  const unresolved = {...fit, groundFit:{...fit.groundFit!, low:0}};
  assert.equal(listSpace(unresolved).group,"positive");
  assert.equal(listSpace({...fit,groundFit:{status:"hold",low:0,high:0,checks:[]}}).count,null);
  assert.equal(listSpace({...fit,groundFit:{...checked,low:0,high:0}}).group,"zero");
});

test("only a costed compatible footprint supplies a supported price",()=>{
  const estimate = {layouts:[
    {condition:"Shared edge",stalls:7,groundFit:fit.groundFit,base:{perCharge:12},downside:{perCharge:14}},
    {condition:"Side court",stalls:4,groundFit:checked,base:{perCharge:18},downside:{perCharge:20}},
  ]} as PreliminaryCost;
  const prices = groundPrices(fit,estimate)!;
  assert.equal(prices.conditional?.central,12);
  assert.equal(prices.supported?.central,18);
  assert.equal(prices.supported?.condition,"Side court");
  assert.ok("layouts" in estimate);
  const partial = groundPrices(fit,{...estimate,layouts:estimate.layouts.slice(0,1)})!;
  assert.equal(partial.supported,undefined);
  assert.equal(partial.conditional?.higher,14);
});

test("a traced conditional-only site reaches the public pricing projection without a supported offer",()=>{
  const conditional = {status:"conditional" as const,low:0,high:7,checks:["Document the shared aisle."]};
  const site = {kind:"pipeline",stage:"Desk screen",business_type:"Car wash",asking_price:100,
    purchase:{inputs:{cash:5000,ownership:"Yes"},assumptions:{horizon:10,demand:10,hub:1000000,capital:0,closing:0.1,
      charging:{charges:100000,perPost:3,ports:2,unitBuild:10000,upgrade:20000,attendant:12000,
        fixed:2000,insurance:1000,perCharger:500,tax:0.01}}},
    chargingSpace:{value:"Earlier outline",basis:"Example",count:0,groundFit:conditional,layouts:[
      {mixId:"shared-court",stalls:7,parcel:true,condition:"Shared court",groundFit:conditional}]}} as DealProps;
  site.charging = summarize(site,"example");
  assert.equal(site.charging.fitReview?.status,"unmeasured");
  assert.equal(site.charging.groundPrices?.conditional?.stalls,7);
  assert.equal(site.charging.groundPrices?.supported,undefined);
  assert.equal(site.charging.offerCase,undefined);
  assert.equal(site.charging.result.siteCost,null);
  assert.equal(listScreen(site).group,"conditional");
  assert.match(pipelineCost(site.charging).basis,/Conditional fit/);
  assert.equal(screenBasis(site.charging),"screen");
});

test("a conditional aisle cannot win a supported utility screen or an acquisition offer",()=>{
  const layout = (key:string,stalls:number,basis:"supported"|"conditional"):UtilityLayout=>({key,name:key,condition:key,
    drawn:true,assumed:false,stalls,sessions:stalls*1000,annualFactor:0.1,purchaseFactor:0.1,annualWithoutUtility:50000,
    target:500,terms:"purchase",price:100,priceBasis:"Example",cashBasis:"Example",mix:key,areas:undefined,
    priceSource:null,priceDate:null,validation:undefined,groundBasis:basis});
  const smaller = layout("0",4,"supported"), larger = layout("1",7,"conditional");
  const grid = utilityEvidence({} as DealProps);
  const pair = compareUtility([larger,smaller],grid);
  assert.equal(pair.central?.layout.key,smaller.key);
  assert.equal(acquisitionOffer(pair.rows,100)?.stalls,4);
  const only = compareUtility([larger],grid);
  assert.equal(only.central,undefined);
  assert.equal(only.reference?.layout.key,larger.key);
  assert.equal(acquisitionOffer(only.rows,100),undefined);
});

test("a constrained recommendation leaves other footprints priced individually until a current selection", () => {
  const layouts = [1,4,8].map(stalls => ({mixId:"mix-"+stalls,stalls,parcel:true,condition:"Court "+stalls,
    parts:[{area:"Court "+stalls,stalls}]}));
  const today = new Date().toISOString().slice(0,10);
  const space = applyPhotoChecks({count:1,value:"1 space",basis:"Reviewed single court",layouts}, [{
    browserViewKey:"a".repeat(64),effect:"constraint",anchored:true,area:"Court 1",date:today,
    observation:"The queue crosses this court.",nextCheck:"Measure the working queue.",
    sourceUrl:"https://example.com/observation",attribution:"Synthetic",
  }]);
  assert.equal(space.photoRecommendationLimited,true);
  assert.equal(space.count,null);
  for (const qualifies of [false,true]) {
    const site = {kind:"pipeline",stage:"Desk",asking_price:10,business_type:"Car wash",chargingSpace:space,
      opportunityReview:{primary:{route:"Operating acquisition",disposition:"Investigate"}},
      purchase:{inputs:{cash:5000,ownership:"Yes"},assumptions:{horizon:10,demand:10,
        hub:qualifies ? 100000000 : 100,capital:0,closing:0.1,charging:{charges:100000,perPost:3,ports:2,
          unitBuild:10000,upgrade:20000,attendant:12000,fixed:2000,insurance:1000,perCharger:500,tax:0.01}}},
    } as DealProps;
    const pending = summarize(site,"current");
    const review = acquisitionReview(site.opportunityReview,{...site,charging:pending});
    const visit = (charging: typeof pending) => recommendVisits([{
      id:"example-selected-court",city:"LAS",stage:"Desk",financeVisible:true,chargingSpace:space,charging,
      review:acquisitionReview(site.opportunityReview,{...site,charging}),
      visitFacts:{currentOffer:true,operating:true,businessType:"Car wash",serviceArea:"inside",
        serviceAreaDistanceMi:0,serviceAreaPolygon:"Example service area",comparableAsk:10},
    } as SelectionRow])[0];
    assert.equal(review?.primary.disposition,"Investigate");
    assert.equal(pending.utility,undefined);
    assert.equal(pending.offerCase,undefined);
    assert.equal(pending.result.siteCost,null);
    assert.equal(fitProjectionMatches({chargingSpace:space,charging:pending,review}),true);
    assert.equal(fitProjectionMatches({chargingSpace:space,charging:pending,review:{primary:{disposition:"Shortlist"}}}),false);
    const unselectedVisit = visit(pending);
    assert.equal(unselectedVisit.status,qualifies ? "recommended" : "evidence-needed");
    if (qualifies) assert.match(unselectedVisit.reasons.join(" "),/alternative.*recommended footprint still needs verification/);
    assert.ok(pending.preliminary && "layouts" in pending.preliminary);
    assert.deepEqual(pending.preliminary.layouts.map(row=>row.stalls).sort((a,b)=>a-b),[1,4,8]);
    const chosen = pending.preliminary.layouts.find(row=>row.mixId==="mix-4")!;
    const inputs = initialCase(site,chosen);
    Object.assign(inputs.values,{supply:400,load:0,charger:100,dwell:30,energy:40,efficiency:100,
      uptime:100,demand:6,fixed:0});
    inputs.evidence.stalls = {status:"verified",source:"Measured court",date:today};
    const selected = {id:"case",name:"Four-stall court",model:modelVersion,revision:1,
      author:"Reviewer",at:today+"T12:00:00Z",selected:true,
      sourceRevision:"current",inputs,result:calculate(inputs)};
    assert.ok(selected.result.siteCost!=null);
    const active = summarize(site,"current",selected);
    assert.equal(active.result.siteCost,selected.result.siteCost);
    assert.equal(active.fitReview,undefined);
    assert.equal(displayedFit(space,active)?.count,4);
    assert.equal(active.utility?.stalls,4);
    assert.equal(active.utility.qualifying,qualifies ? 4 : 0);
    assert.equal(active.offerCase?.stalls,qualifies ? 4 : undefined);
    assert.equal(acquisitionReview(site.opportunityReview,{...site,charging:active})?.primary.disposition,
      qualifies ? "Shortlist" : "Investigate");
    const selectedVisit = visit(active);
    assert.equal(selectedVisit.status,qualifies ? "recommended" : "evidence-needed");
    if (qualifies) assert.equal(selectedVisit.alternatives[0].footprintId,"mix-4");
    assert.ok(selectedVisit.alternatives.some(row=>row.footprintId==="mix-8"));
    const point = active.preliminary && "layouts" in active.preliminary ? active.preliminary.layouts : [];
    assert.equal(point[Number(active.utility.key)]?.mixId,chosen.mixId);
    if (active.offerCase) assert.equal(point[Number(active.offerCase.key)]?.mixId,chosen.mixId);
    assert.equal(listScreen({...site,charging:active}).cost.amount,active.utility.price);
    // Newly entered sites may have no acquisition route and use the workbook calculation.
    const intake = {...site,opportunityReview:undefined};
    const fromWorkbook = summarize(intake,"intake",{...selected,sourceRevision:"intake"});
    assert.equal(fromWorkbook.utility,undefined);
    assert.equal(displayedFit(space,fromWorkbook)?.count,4);
    assert.equal(pricedCaseContext(fromWorkbook)?.stalls,4);
    assert.equal(listScreen({...intake,charging:fromWorkbook}).cost.amount,chosen.base.perCharge);
    assert.equal(fromWorkbook.offerCase?.stalls,qualifies ? 4 : undefined);
    const stale = summarize(site,"changed",selected);
    assert.equal(stale.fitReview?.status,"unmeasured");
    assert.equal(stale.result.siteCost,null);
    assert.equal(stale.offerCase,undefined);
    assert.equal(stale.utility,undefined);
  }
});
