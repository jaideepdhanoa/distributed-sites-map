import assert from "node:assert/strict";
import test from "node:test";
import type { OpportunitySite } from "../../lib/selection/opportunity";
import type { SelectionRow } from "../../lib/selection/screen";
import { recommendVisits, visitAlternatives, type VisitSourceFacts } from "../../lib/selection/visitRecommendations";
import type { ChargingFootprint } from "../../lib/spaces/pipelineFit";
import type { DealProps } from "../../lib/types";
import { summarize } from "../../lib/charging/summary";
import type { LayoutCost } from "../../lib/charging/preliminary";
import { offerPointAtUtility } from "../../lib/charging/acquisitionOffer";
import { utilityEvidence, compareUtility, utilityLayouts } from "../../lib/charging/utility";

const route: OpportunitySite = {name:"Example", alternatives:[], primary:{
  route:"Operating acquisition",disposition:"Investigate",rank:null,rationale:"Review the acquisition.",next:"Request current terms.",
  owner:null,offering:null,revisitOn:null,reviewedOn:"2026-01-01",evidence:"https://example.com/property"}};
const conditions = ["Measure the rear aisle at shift change."];
function area(id:string, stalls=6):ChargingFootprint {
  return {mixId:id,stalls,parcel:true,condition:"Rear court test",parts:[{area:"Rear court",stalls}],
    groundFit:{status:"conditional",low:2,high:stalls,checks:conditions}};
}
const trialPrice = 100;
const typed:VisitSourceFacts = {listed:true,operating:true,businessType:"Car wash",serviceArea:"inside",
  serviceAreaPolygon:"Test polygon",serviceAreaDistanceMi:0,comparableAsk:trialPrice};
function row(id:string, city="PHX"): SelectionRow {
  const shape = area("mix-court");
  const site = {kind:"pipeline",stage:"Desk screen",asking_price:trialPrice,business_type:"Car wash",
    purchase:{inputs:{cash:5000,ownership:"Yes"},assumptions:{horizon:10,demand:10,hub:1000000,capital:0,closing:0.1,
      charging:{charges:100000,perPost:3,ports:2,unitBuild:10000,upgrade:20000,attendant:12000,
        fixed:2000,insurance:1000,perCharger:500,tax:0.01}}},
    chargingSpace:{count:2,value:"Rear court",basis:"Operating aisle requires measurement",revision:"private-version",layouts:[shape],groundFit:shape.groundFit}} as DealProps;
  return {id,city,name:id,mapped:true,stage:"Desk screen",mirrorStage:"Desk screen",priority:"Measure fourth stall",instruction:"Check queue",
    geometry:"Rear court",section:"Review",amount:null,chargingSpace:site.chargingSpace,charging:summarize(site,"native-version"),
    option:"Charging",evidenceDate:"",assessed:true,readiness:"Review",financeVisible:true,quickLube:false,
    visitFacts:{...typed},review:route};
}
function ledgers(r:SelectionRow) {
  const model=r.charging!.preliminary!;
  assert.ok("layouts" in model);
  return model;
}
function price(r:SelectionRow, base:number, high:number, target=20) {
  const model=ledgers(r);
  model.layouts=model.layouts.map(l => ({...l,base:{...l.base,perCharge:base},downside:{...l.downside,perCharge:high},ledger:{...l.ledger,proxy:target}}));
}
function recommendation(r:SelectionRow) { return recommendVisits([r])[0]; }

test("all current sites are classified; per-market cap, preferences and tie-break stay stable on new intake and input reordering",()=>{
  const rows=["G","E","D","B","A","F","C"].map(id=>row(id));
  rows.push(row("New market A","MIA"),row("New market B","LAS"));
  rows.forEach(r=>price(r,15,17));
  rows[0].visitFacts={...typed,businessType:"Auto repair"};
  rows[2].visitFacts={...typed,serviceArea:"near_0_5",serviceAreaDistanceMi:3};
  rows[1].visitFacts={...typed,serviceArea:"outside"};
  const ranked=recommendVisits(rows);
  assert.deepEqual(ranked,recommendVisits([...rows].reverse()));
  const market=ranked.filter(c=>c.city==="PHX");
  assert.equal(ranked.length,9);
  assert.equal(market.filter(c=>c.status==="recommended").length,5);
  assert.equal(market[0].siteId,"A");
  assert.equal(market.find(c=>c.siteId==="G")?.status,"reserve");
  assert.equal(market.find(c=>c.siteId==="E")?.status,"hold");
  assert.equal(ranked.find(c=>c.city==="MIA")?.rank,1);
  assert.equal(ranked.find(c=>c.city==="LAS")?.rank,1);
  assert.equal(recommendVisits([{...rows[0],financeVisible:false}]).length,0);
  const newIntake=row("AA");
  price(newIntake,15,17);
  assert.equal(recommendVisits([...rows,newIntake]).find(c=>c.siteId==="AA")?.rank,2);
  price(newIntake,12,15);
  assert.equal(recommendVisits([...rows,newIntake]).find(c=>c.siteId==="AA")?.rank,1);
});

test("history, previous lists and choices cannot qualify a site, change the rank or rewrite the acquisition decision",()=>{
  const r=row("Example");
  price(r,12,14);
  const expected=recommendation(r);
  assert.equal(expected.status,"recommended");
  assert.equal(expected.sourceRevision,"native-version");
  assert.equal(expected.layoutRevision,"private-version");
  assert.match(expected.nextCheck,/rear aisle/);
  const changed={...r,fieldVisit:{stalls:300,base:0},visitPlan:{status:"ready"},review:{
    ...route,visitPlan:{decision:"Book immediately",scenario:"Legacy rank"}}} as unknown as SelectionRow;
  assert.deepEqual(recommendation(changed),expected);
  assert.equal(r.review!.primary.disposition,"Investigate");
  assert.equal(r.review!.primary.rank,null);
  const missing={...changed,charging:undefined,chargingSpace:undefined};
  assert.equal(recommendation(missing).status,"evidence-needed");
  assert.equal(recommendation(missing).rank,null);
  assert.deepEqual(recommendation(missing).alternatives,[]);
  assert.equal(recommendation({...r,review:undefined}).status,"recommended");
});

test("known holds override economics; an unknown offering, location or economic support cannot fill a visit quota",()=>{
  const r=row("Checks");
  price(r,12,13);
  for (const blocked of [
    {...r,pendingDrop:true}, {...r,city:"OTHER"}, {...r,visitHold:"Filed acquisition hold"},
    {...r,stage:"Dropped"}, {...r,pipelineTrack:"service" as const},
    ...[{land:true},{operating:false},{controlBlocked:true},{listingRemoved:true},{unavailable:true},{outside:true},{currentOffer:false}].map(f=>({...r,visitFacts:{...typed,...f}})),
  ]) assert.equal(recommendation(blocked).status,"hold");
  for (const facts of [{listed:false},{serviceAreaDistanceMi:null},{serviceAreaPolygon:""},{serviceArea:"unknown" as const},{priceConflict:true},{priceKind:"historical" as const}]) {
    assert.equal(recommendation({...r,visitFacts:{...typed,...facts}}).rank,null);
  }
  price(r,21,26);
  assert.equal(recommendation(r).status,"evidence-needed");
  price(r,19,22);
  assert.match(recommendation(r).reasons.join(" "),/higher budget exceeds/);
  const empty={...r,charging:undefined,chargingSpace:undefined};
  assert.equal(recommendVisits([empty]).filter(c=>c.status==="recommended").length,0);
  assert.equal(recommendation({...r,visitFacts:{...typed,comparableAsk:299}}).rank,null);
});

test("only intact real footprints carry CPC; conditional subsets, blocked areas and hypothetical layouts earn none",()=>{
  const r=row("Layout");
  price(r,13,14);
  const model=ledgers(r),first=model.layouts[0],side=area("mix-side",4),unpriced=area("mix-yard",5);
  r.chargingSpace!.layouts!.push(side,unpriced);
  model.layouts.push({...first,...side,base:{...first.base,perCharge:17},downside:{...first.downside,perCharge:25}},
    {...first,...unpriced,ledger:{...first.ledger,hypothetical:true}});
  const alternatives=visitAlternatives(r);
  assert.deepEqual(alternatives.map(a=>[a.footprintId,a.stalls,a.supportedStalls,a.conditionalStalls,a.baseCost,a.highCost]),[
    ["mix-court",6,2,4,13,14],["mix-side",4,2,2,17,25],["mix-yard",5,2,3,null,null]]);
  assert.equal(alternatives.some(a=>a.stalls===2),false);
  const unpricedOnly={...r,charging:undefined};
  assert.equal(recommendation(unpricedOnly).status,"recommended");
  assert.match(recommendation(unpricedOnly).reasons.join(" "),/unresolved/);
  assert.deepEqual(visitAlternatives({...r,chargingSpace:{...r.chargingSpace!,groundFit:{status:"hold",low:0,high:0,checks:["Survey access"]}}}),[]);
  assert.deepEqual(visitAlternatives({...r,chargingSpace:{...r.chargingSpace!,layouts:[{...side,mixId:undefined}]}}),[]);
});

test("equal-count footprints, same-footprint commercial cases and independently costed utility budgets retain their identities",()=>{
  const r=row("Alternatives"),model=ledgers(r),first=model.layouts[0];
  const second:LayoutCost={...first,ledger:{...first.ledger,inputs:{...first.ledger.inputs,cash:350}}};
  const side=area("mix-other",first.stalls);
  r.chargingSpace!.layouts!.push(side);
  model.layouts=[first,second,{...first,...side}];
  r.charging!.grid=utilityEvidence({} as DealProps);
  const canonical=compareUtility(utilityLayouts(model),r.charging!.grid).rows;
  const choices=visitAlternatives(r);
  assert.equal(choices.length,3);
  assert.equal(new Set(choices.map(c=>c.key)).size,3);
  for (const c of choices) {
    const origin=canonical[c.screenIndex!];
    assert.deepEqual([c.baseCost,c.highCost,c.baseUtility,c.highUtility,c.benchmark],
      [origin.priceCentral,origin.priceHigh,origin.central,origin.high,origin.layout.target]);
    assert.equal(c.retainedCash,model.layouts[c.screenIndex!].ledger.inputs.cash);
    assert.equal(c.basePriceCeiling,offerPointAtUtility(origin,origin.central)?.ceiling);
    assert.equal(c.highPriceCeiling,offerPointAtUtility(origin,origin.high)?.ceiling);
  }
  const keys=choices.map(c=>c.key);
  model.layouts.reverse();
  assert.deepEqual(visitAlternatives(r).map(c=>c.key),keys);
});

test("native geometry and cost edits affect only their own markets and a decision cannot preserve discontinued membership",()=>{
  const r=row("Local"),independent=row("Other","LAS");
  price(r,10,12); price(independent,10,12);
  const previous=recommendVisits([r,independent]);
  assert.equal(previous.every(c=>c.status==="recommended"),true);
  price(r,24,28);
  const next=recommendVisits([r,independent]);
  assert.deepEqual(next.find(c=>c.siteId==="Other"),previous.find(c=>c.siteId==="Other"));
  assert.equal(next.find(c=>c.siteId==="Local")?.status,"evidence-needed");
  assert.equal(recommendation({...r,stage:"Off-market"}).status,"hold");
});

test("current fleet coverage controls visits independently of the acquisition boundary; a recorded yes alone cannot justify a tour",()=>{
  const r=row("Geography"); price(r,12,13);
  const outside=recommendation({...r,visitFacts:{...typed,serviceArea:"outside",serviceAreaDistanceMi:14,recordedServiceArea:"inside"}});
  assert.equal(outside.status,"hold");
  assert.match(outside.reasons.join(" "),/Recorded acquisition area · Inside.*Current fleet operating area · Outside.*14.0 mi/);
  const inside=recommendation({...r,visitFacts:{...typed,recordedServiceArea:"outside"}});
  assert.equal(inside.status,"recommended");
  assert.match(inside.reasons.join(" "),/Recorded acquisition area · Outside/);
  assert.equal(recommendation({...r,visitFacts:{...typed,insideOrNear:true,serviceAreaPolygon:"",serviceAreaDistanceMi:null}}).status,"evidence-needed");
});

test("a negotiated offer can justify investigating exactly its own eligible footprint",()=>{
  const r=row("Price negotiation");
  price(r,24,28);
  const first=ledgers(r).layouts[0];
  const offer={key:"0",stalls:first.stalls,condition:first.condition,ask:trialPrice,tier:"negotiated" as const,modeledPrice:trialPrice,
    priceBasis:"Property",offer:80,discount:0.2,target:20,utilityBasis:"Planning",
    central:{upgrade:15,ceiling:80,atAsk:24},high:{upgrade:20,ceiling:65,atAsk:28},low:null};
  r.charging!.offerCase=offer;
  const rec=recommendation(r);
  assert.equal(rec.status,"recommended");
  assert.match(rec.reasons.join(" "),/qualifying offer/);
  assert.equal(rec.alternatives[0].offerPrice,80);
  assert.equal(rec.alternatives[0].offerTier,"negotiated");
  r.charging!.offerCase={...offer,key:"1"};
  assert.equal(recommendation(r).status,"evidence-needed");
  r.charging!.offerCase={...offer,ask:trialPrice+1};
  assert.equal(recommendation(r).status,"evidence-needed");
});

test("each priced footprint carries its own modeled construction, displacement and actual net cash credit",()=>{
  const r=row("Operating alternatives"), model=ledgers(r), first=model.layouts[0];
  const variant=(values:Partial<typeof first.ledger.inputs>, flags:Partial<typeof first.ledger>={})=>({
    ...first,ledger:{...first.ledger,...flags,inputs:{...first.ledger.inputs,...values}}});
  model.layouts=[
    variant({cash:30,displaced:7,conversion:11},{conversionRecorded:true,displacedRecorded:true}),
    variant({cash:30,displaced:7,conversion:11},{creditCash:false}),
    variant({cash:0,displaced:0,conversion:0},{conversionRecorded:false,displacedRecorded:false}),
    variant({cash:-4,displaced:0,conversion:0},{conversionRecorded:true,displacedRecorded:true}),
    variant({cash:30,displaced:7,conversion:11},{allocationNeeded:["displaced"]}),
  ];
  const cases=visitAlternatives(r).sort((a,b)=>a.screenIndex!-b.screenIndex!);
  assert.deepEqual(cases.map(c=>[c.retainedCash,c.netCashCredit,c.conversionCost,c.displacedIncome]),[
    [30,23,11,7],[30,0,11,7],[0,0,null,null],[-4,-4,0,0],[30,null,11,null]]);
  assert.equal(cases[4].baseCost,null);
  assert.equal(cases[4].highCost,null);
  assert.equal(cases[4].basePriceCeiling,null);
  assert.equal(cases[4].offerPrice,undefined);
});

test("an unpriced site-specific utility case never borrows a published workbook unit cost",()=>{
  const r=row("Power evidence"), model=ledgers(r), first=model.layouts[0];
  model.layouts=[{...first,base:{...first.base,sessions:0,perCharge:11},downside:{...first.downside,perCharge:13}}];
  r.charging!.grid=utilityEvidence({} as DealProps);
  const [result]=visitAlternatives(r);
  assert.deepEqual([result.baseCost,result.highCost,result.basePriceCeiling,result.highPriceCeiling],[null,null,null,null]);
});
