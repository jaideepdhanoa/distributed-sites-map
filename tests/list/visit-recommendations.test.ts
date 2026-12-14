import assert from "node:assert/strict";
import { reviewedVisitFrame } from "../../lib/selection/visitFrameEvidence";
import type { SiteCoverage } from "../../lib/selection/opportunity";
import type { SpaceAssessment } from "../../lib/spaces/spacePortfolio";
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

test("every qualifying site is recommended in each market, with stable ordering under new intake and input reordering",()=>{
  const rows=["G","E","D","B","A","F","C"].map(id=>row(id));
  rows.push(row("Miami example","MIA"),...Array.from({length:8},(_,i)=>row("Vegas "+(i+1),"LAS")));
  rows.forEach(r=>price(r,15,17));
  rows[0].visitFacts={...typed,businessType:"Auto repair"};
  rows[2].visitFacts={...typed,serviceArea:"near_0_5",serviceAreaDistanceMi:3};
  rows[1].visitFacts={...typed,serviceArea:"outside",serviceAreaDistanceMi:12};
  const ranked=recommendVisits(rows);
  assert.deepEqual(ranked,recommendVisits([...rows].reverse()));
  const market=ranked.filter(c=>c.city==="PHX");
  assert.equal(ranked.length,rows.length);
  const phoenix = market.filter(c=>c.status==="recommended");
  assert.deepEqual(phoenix.map(c=>c.rank),[1,2,3,4,5,6]);
  assert.deepEqual(ranked.filter(c=>c.city==="LAS" && c.status==="recommended").map(c=>c.rank),[1,2,3,4,5,6,7,8]);
  assert.equal(market[0].siteId,"A");
  assert.equal(phoenix[5].siteId,"G");
  const held=market.find(c=>c.siteId==="E");
  assert.equal(held?.status,"hold");
  assert.equal(held?.rank,null);
  assert.equal(ranked.find(c=>c.city==="MIA")?.rank,1);
  assert.equal(ranked.find(c=>c.city==="LAS")?.rank,1);
  assert.equal(recommendVisits([{...rows[0],financeVisible:false}]).length,0);
  const newIntake=row("AA");
  price(newIntake,15,17);
  const expanded=recommendVisits([...rows,newIntake]);
  assert.equal(expanded.find(c=>c.siteId==="AA")?.rank,2);
  assert.deepEqual(expanded.filter(c=>c.city==="PHX" && c.status==="recommended").map(c=>c.rank),[1,2,3,4,5,6,7]);
  assert.deepEqual(expanded.filter(c=>c.city!=="PHX"),ranked.filter(c=>c.city!=="PHX"));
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

test("known holds override economics and an unresolved offering, location or economic case defers a visit",()=>{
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
  assert.equal(recommendation(unpricedOnly).status,"evidence-needed");
  assert.equal(recommendation(unpricedOnly).rank,null);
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

const sampleSite = ["PIPE","PHX","999999"].join("-");
const countyEvidence:SiteCoverage = {
  reviewedOn:"2024-03-05",countyStatus:"Address matched",county:"Example County. A-123 · 3 Mock Way · cadastral record",
  countySource:"https://parcel.example.gov/rest/services/MapServer/0/query?where=APN%3D%27A123%27",
  spaceStatus:"Reviewed",space:"Marked parcel",layoutSource:"https://distributedsites.com/space-review?site="+sampleSite,
  financeStatus:"Pending",finance:"Awaiting review",next:"Review",source:"https://example.com",cases:[],
};
const sampleFrame:SpaceAssessment = {reviewedOn:"2024-03-05",row:{
  status:"reviewed",cohort:"active",baseline:"unconfirmed",recorded:null,segment:"Test",summary:"Reviewed marked parcel.",
  revision:"aaaaaaaaaaaa",zones:[{kind:"pad",label:"Marked area",points:[[5,5],[25,5],[25,24],[5,24]]}],
  image:{id:"aaaaaaaaaaaaaaaa",src:"/api/data/photos/aaaaaaaaaaaaaaaaaaaa.jpg",source:"County aerial",date:"2023-09-16",
    width:512,height:512,bounds:[1,2,1.001,1.999]},
}};
test("reviewed-frame geography requires one current annotated parcel-matched image and a parcel-specific dated assessor record",()=>{
  const image=sampleFrame.row.image!;
  const changed=(fields:Partial<SpaceAssessment["row"]>):SpaceAssessment=>({...sampleFrame,row:{...sampleFrame.row,...fields}});
  const read=(coverage:SiteCoverage|undefined=countyEvidence,current:SpaceAssessment|null=sampleFrame,
    offered:{address?:string;apn?:string}={})=>reviewedVisitFrame(sampleSite,"PHX",coverage,sampleFrame,current,offered);
  assert.deepEqual(read(countyEvidence,sampleFrame,{apn:"A-123",address:"3 Mock Way"}),{
    frameId:image.id,layoutRevision:sampleFrame.row.revision,reviewedOn:sampleFrame.reviewedOn,countyCheckedOn:countyEvidence.reviewedOn,
    countySource:countyEvidence.countySource,layoutSource:countyEvidence.layoutSource,imageDate:image.date,bounds:image.bounds,
  });
  const cadastral=changed({image:{...image,date:"",source:"Aerial provider; parcel: Example County Assessor"}});
  const unknownCapture=reviewedVisitFrame(sampleSite,"PHX",countyEvidence,cadastral,cadastral);
  assert.equal(unknownCapture?.imageDate,null);
  assert.equal(unknownCapture?.reviewedOn,sampleFrame.reviewedOn);
  for (const source of ["Aerial provider","Aerial provider; parcel: Different County Assessor"]) {
    const unlocated=changed({image:{...image,source,date:""}});
    assert.equal(reviewedVisitFrame(sampleSite,"PHX",countyEvidence,unlocated,unlocated),undefined);
  }
  assert.equal(reviewedVisitFrame(sampleSite,"LAS",countyEvidence,sampleFrame,sampleFrame),undefined);
  assert.equal(reviewedVisitFrame(sampleSite,"PHX",undefined,sampleFrame,sampleFrame),undefined);
  assert.equal(reviewedVisitFrame(sampleSite,"PHX",countyEvidence,null,sampleFrame),undefined);
  for (const delta of [{countyStatus:"Pin only"},{countySource:null},{countySource:"https://parcel.example.gov/viewer"},
    {countySource:"https://example.com/rest/services/MapServer/0/query?where=APN%3D%27A123%27"},
    {countySource:countyEvidence.countySource!.replace("A123","B999")},{layoutSource:countyEvidence.layoutSource+"-unrelated"},
    {reviewedOn:"2024-02-31"},{space:"The offer also names the yard across the highway."}]) {
    assert.equal(read({...countyEvidence,...delta}),undefined);
  }
  for (const current of [null,changed({zones:[]}),changed({cohort:"off-market"}),changed({status:"hold"}),
    changed({image:{...image,kind:"site-photo"}}),changed({image:{...image,bounds:[2,3,2.001,2.999]}}),
    changed({image:{...image,date:""}}),changed({image:{...image,id:"bbbbbbbbbbbbbbbb"}})]) {
    assert.equal(read(countyEvidence,current),undefined);
  }
  for (const offered of [{apn:"another parcel"},{address:"21 Mock Way"},{address:"Street address withheld"}]) {
    assert.equal(read(countyEvidence,sampleFrame,offered),undefined);
  }
});
test("the georeferenced frame can rank only within one proven operating-distance band",()=>{
  const r=row("Whole frame"); price(r,12,13);
  const proof=reviewedVisitFrame(sampleSite,"PHX",countyEvidence,sampleFrame,sampleFrame)!;
  const facts:VisitSourceFacts={...typed,serviceAreaMethod:"reviewed-frame",serviceAreaFrame:proof,
    serviceArea:"near_0_5",serviceAreaDistanceMi:undefined,serviceAreaDistanceRangeMi:[0.124,0.462]};
  const rec=(overrides:Partial<VisitSourceFacts>)=>recommendation({...r,visitFacts:{...facts,...overrides}});
  assert.equal(rec({}).status,"recommended");
  assert.match(rec({}).reasons.join(" "),/0.12–0.47 mi across the reviewed aerial/);
  assert.match(rec({serviceArea:"inside",serviceAreaDistanceRangeMi:[0,0]}).reasons.join(" "),/entire reviewed aerial inside/);
  for (const overrides of [{serviceAreaDistanceRangeMi:[4.5,5.5] as [number,number]},
    {serviceAreaDistanceRangeMi:[0,0.1] as [number,number]}, {serviceAreaDistanceRangeMi:undefined},
    {serviceAreaFrame:undefined},{serviceAreaDistanceMi:0.25}]) assert.equal(rec(overrides).status,"evidence-needed");
  assert.equal(rec({serviceArea:"outside",serviceAreaDistanceRangeMi:[11,12]}).status,"hold");
});

function signed(r:SelectionRow): NonNullable<SelectionRow["visitEvidence"]> {
  return {scopeKey:recommendation(r).screen!.scopeKey, actor:"reviewer",updatedAt:"2026-01-01T00:00:00+00:00",
    version:1,source:"Test survey and power letter",note:"Reviewed against operating plan",asOf:"2026-01-01",
    access:"verified",rights:"verified",condition:"verified",power:"verified",staffing:"verified",
    posts:2, conversion:0, displaced:0, utilityQuote:0, availableKw:1020, availableOn:"2027-01-01",neededOn:"2027-01-01"};
}

test("review scope, access, timing and operating costs control ranking without changing physical support",()=>{
  const r=row("Screen");
  price(r,12,15,20);
  const initial=recommendation(r);
  assert.equal(initial.screen?.state,"open");
  assert.equal(initial.screen?.checks.length,5);
  assert.equal(initial.screen?.trials[0].loadKw,1020);
  const evidence=signed(r);
  const check=(delta:Partial<typeof evidence>={})=>recommendation({...r,visitEvidence:{...evidence,...delta}});
  const reviewed=check();
  assert.equal(reviewed.screen?.state,"clear");
  assert.equal(reviewed.alternatives[0].support,"conditional");
  assert.equal(reviewed.alternatives[0].supportedStalls,2);
  for (const delta of [{availableKw:1019},{availableOn:"2027-01-02"},{posts:1},
    ...(["condition","rights","access","power","staffing"] as const).map(key=>({[key]:"blocked"}))]) {
    const blocked=check(delta);
    assert.equal(blocked.screen?.state,"blocked");
    assert.equal(blocked.status,"hold");
    assert.equal(blocked.rank,null);
  }
  assert.equal(check({power:"open"}).screen?.state,"open");
  assert.equal(check({displaced:1e8}).status,"evidence-needed");
  assert.equal(check({conversion:1e8}).status,"evidence-needed");
  assert.equal(check({utilityQuote:1e8}).status,"evidence-needed");
  const changed={...r,visitEvidence:evidence,chargingSpace:{...r.chargingSpace!,revision:"redrawn"}};
  const stale=recommendation(changed);
  assert.equal(stale.status,"evidence-needed");
  assert.equal(stale.screen?.stale,true);
  assert.equal(stale.screen?.reviewed,false);
  assert.deepEqual(recommendation(JSON.parse(JSON.stringify(changed))),stale);
  assert.equal(recommendation({...r,pendingDrop:true,visitEvidence:evidence}).status,"hold");
  const competitor=row("A");
  price(competitor,10,11);
  assert.equal(recommendVisits([competitor,{...r,visitEvidence:evidence}])[0].siteId,r.id);
});

test("a supported mix wins an economic tie, and reviewer constraints cannot silently switch layouts",()=>{
  const r=row("Two layouts");
  const model=ledgers(r),first=model.layouts[0];
  const supported=area("verified-court",first.stalls);
  supported.groundFit={status:"verified",low:first.stalls,high:first.stalls,checks:[]};
  r.chargingSpace!.layouts!.push(supported);
  model.layouts.push({...first,...supported});
  price(r,12,14);
  const decision=recommendation(r);
  assert.equal(decision.alternatives[0].footprintId,"verified-court");
  const e={...signed(r),access:"blocked" as const};
  const held=recommendation({...r,visitEvidence:e});
  assert.equal(held.status,"hold");
  assert.equal(held.screen?.scopeKey,e.scopeKey);
  assert.equal(held.alternatives.filter(a=>a.screen?.reviewed).length,1);
});
