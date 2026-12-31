import assert from "node:assert/strict";
import test from "node:test";
import type { DealProps } from "../../lib/types";
import type { PurchaseAssumptions } from "../../lib/purchaseReview";
import { preliminaryCost } from "../../lib/charging/preliminary";
import { costRange, displayedDepot, displayedFit, pipelineCost } from "../../lib/charging/pipelineCost";
import { initialCase, amounts } from "../../lib/charging/model";
import type { ChargingSummary } from "../../lib/charging/summary";

const assumptions = {horizon:10, demand:10, capital:0, closing:0.1,
  charging:{charges:100000, perPost:3, ports:2, unitBuild:10000, upgrade:20000,
    attendant:12000, fixed:2000, insurance:1000, perCharger:500, tax:0.01}} as PurchaseAssumptions;
const deal = {kind:"pipeline", asking_price:100000, purchase:{inputs:{cash:5000,ownership:"Yes"}},
  chargingSpace:{count:0, value:"0 spaces", layouts:[{stalls:4,conversionCost:0,condition:"Parking with shared aisle access"}]}} as DealProps;

test("site range reconciles separate site costs and scaled completed charges", () => {
  const estimate = preliminaryCost(deal, assumptions);
  assert.ok("layouts" in estimate);
  const [layout] = estimate.layouts;
  assert.equal(estimate.space,"0 spaces");
  assert.match(layout.condition,/shared aisle/);
  assert.deepEqual(layout.base,{sessions:4000,upgrade:20000,annualCost:40600,perCharge:10.15});
  assert.deepEqual(layout.downside,{sessions:4000,upgrade:30000,annualCost:41700,perCharge:10.425});
  const summary = {result:{siteCost:null},screen:[],preliminary:estimate} as unknown as ChargingSummary;
  assert.equal(pipelineCost(summary).value,costRange(layout));
  const staleSaved={...summary,selected:"saved:1",stale:true,result:{...summary.result,siteCost:4}};
  assert.equal(pipelineCost(staleSaved).amount,layout.base.perCharge);
  assert.match(pipelineCost(staleSaved).basis,/selected case needs recalculation/);
  assert.equal(listScreen({...deal,charging:staleSaved}).cost.value,costRange(layout));
  assert.equal(pipelineCost({...summary,result:{...summary.result,siteCost:4},selected:"selected"}).amount,layout.base.perCharge);
});

test("a missing measurement, stale offer, or incomplete assumption cannot generate a price", () => {
  const blocked=(d:DealProps, a=assumptions)=>assert.ok("reason" in preliminaryCost(d,a));
  blocked({...deal,chargingSpace:{count:0,value:"0 spaces",basis:"Pad alone"}});
  blocked({...deal,chargingSpace:undefined});
  blocked({...deal,listing_removed:true});
  blocked({...deal,asking_price:null});
  blocked({...deal,selectionResearch:{basis:"Public quote; scope restricted or unresolved",quote:100000} as DealProps["selectionResearch"]});
  blocked(deal,{...assumptions,charging:{...assumptions.charging,charges:null}});
});

test("limited rights and lease terms do not inherit a purchase price or the seller's income", () => {
  const selected=initialCase(deal);
  selected.terms="lease"; selected.values.rent=800;
  assert.ok("reason" in preliminaryCost(deal,assumptions,selected));
  selected.rights="controlled";
  const estimate=preliminaryCost(deal,assumptions,selected);
  assert.ok("layouts" in estimate);
  assert.equal(estimate.cash,0);
  assert.equal(estimate.price,800);
  assert.equal(estimate.layouts[0].base.annualCost,44200);
});

import { listScreen, listSpace } from "../../lib/charging/listScreen";
import { defaultListAssumptions } from "../../lib/charging/preliminary";

test("list coverage counts a conditional layout, a scoped zero and an unknown separately", () => {
  const fit = listSpace(deal.chargingSpace);
  assert.equal(fit.count, 4);
  assert.match(fit.value, /4 spaces/);
  assert.match(fit.basis, /shared aisle.*0 spaces inside/);
  assert.equal(listSpace({value:"0 spaces", count:0, basis:"Parking"}).group,"zero");
  assert.equal(listSpace().group,"unmeasured");
});

test("cost edits and old list links cannot supply a missing footprint", () => {
  const emptyFit = {...deal, chargingSpace:undefined};
  const c = {result:{siteCost:null},screen:[],screenAssumptions:assumptions,preliminary:preliminaryCost(emptyFit,assumptions)} as unknown as ChargingSummary;
  const trial = {...defaultListAssumptions, assumeFit:true, upgrade:0};
  assert.equal(listScreen({...emptyFit, charging:c},trial).cost.amount,null);
  assert.ok("reason" in preliminaryCost(emptyFit,assumptions,undefined,{assumptions:trial,hypothetical:true}));
});

import {screenLedger,savedChanges} from "../../lib/charging/screenLedger";
import {saveScreen,screenHistory,screenSaveSchema} from "../../lib/charging/screenStore";
import {caseHistory,activeCases} from "../../lib/charging/store";
import {randomUUID} from "node:crypto";
import {migrate} from "../../lib/actions/migrate";
import {memorySql} from "../helpers/sql";

test("screening ledger sums to each list scenario and recalculates threshold costs",()=>{
  const estimate=preliminaryCost(deal,assumptions);
  assert.ok("layouts" in estimate);
  const l=estimate.layouts[0];
  for(const upgrade of [0,20000,30000]){
    const r=screenLedger(l.ledger,{upgrade});
    assert.equal(Object.values(r.costs).reduce((sum,n)=>sum+n,0),r.annualCost);
    assert.equal(r.sessions,l.base.sessions);
    assert.equal(r.perCharge,r.annualCost/r.sessions);
  }
  assert.equal(screenLedger(l.ledger).perCharge,l.base.perCharge);
  assert.equal(screenLedger(l.ledger,{upgrade:30000}).perCharge,l.downside.perCharge);
  const archived=savedChanges({id:"archive",author:"Reviewer",at:"2025-01-01",name:"Historic",inputs:{basis:l.ledger,changes:{},scenario:3}});
  assert.equal(screenLedger(l.ledger,archived).perCharge,13.9);
  const trial=screenLedger(l.ledger,{stalls:3});
  assert.equal(trial.posts,1);assert.equal(trial.chargers,2);assert.equal(trial.sessions,3000);
  assert.equal(trial.costs.staffing,12000);
  assert.equal(screenLedger(l.ledger,{stalls:0}).perCharge,null);
  assert.equal(screenLedger(l.ledger,{volume:0}).perCharge,null);
  assert.equal(l.ledger.inputs.stalls,4);
});

test("saved screening alternative is immutable, retries safely and stays out of selected and detailed cases",async()=>{
  const sql=await memorySql();await migrate(sql);
  const estimate=preliminaryCost(deal,assumptions);
  assert.ok("layouts" in estimate);
  const basis=estimate.layouts[0].ledger,site="PIPE-PHX-9997";
  const request=screenSaveSchema.parse({kind:"screen",name:"Three stalls",id:randomUUID(),sourceRevision:"b".repeat(24),basis:JSON.parse(JSON.stringify(basis)),scenario:0,changes:{stalls:3}});
  const saved=await saveScreen(sql,site,"reviewer",request,estimate);
  assert.equal(saved.inputs.basis.inputs.stalls,4);
  assert.equal(saved.inputs.changes.stalls,3);
  assert.equal((await saveScreen(sql,site,"reviewer",request,estimate)).id,saved.id);
  assert.equal((await screenHistory(sql,site)).length,1);
  await assert.rejects(saveScreen(sql,site,"reviewer",{...request,name:"Other"},estimate),/another alternative/);
  await assert.rejects(saveScreen(sql,site,"reviewer",{...request,basis:{}},estimate),/changed/);
  await assert.rejects(saveScreen(sql,site,"reviewer",{...request,changes:{volume:75}},estimate),/shared across/);
  assert.equal((await caseHistory(sql,site)).length,0);assert.equal((await activeCases(sql)).length,0);
  assert.equal(screenSaveSchema.safeParse({...request,changes:{perPost:0}}).success,false);
  assert.equal(screenSaveSchema.safeParse({...request,changes:{stalls:1.5}}).success,false);
});

test("the headline ledger saves a named scenario with an operating volume change",async()=>{
  const sql=await memorySql();await migrate(sql);
  const estimate=preliminaryCost(deal,assumptions);
  assert.ok("layouts" in estimate);
  const basis=estimate.layouts[0].ledger,site="PIPE-PHX-9996";
  const request=screenSaveSchema.parse({kind:"screen",name:"Slower turnover",id:randomUUID(),sourceRevision:"c".repeat(24),basis:JSON.parse(JSON.stringify(basis)),scenario:0,changes:{volume:75}});
  await assert.rejects(saveScreen(sql,site,"reviewer",request,estimate),/shared across/);
  await assert.rejects(saveScreen(sql,site,"reviewer",request,estimate,{...basis,condition:"Another"}),/shared across/);
  const saved=await saveScreen(sql,site,"reviewer",request,estimate,basis);
  assert.equal(saved.inputs.changes.volume,75);
  // A headline ledger that is not one of the compared layouts still saves.
  const only=await saveScreen(sql,site,"reviewer",{...request,id:randomUUID()},undefined,basis);
  assert.equal(only.inputs.basis.inputs.stalls,basis.inputs.stalls);
  await assert.rejects(saveScreen(sql,site,"reviewer",{...request,id:randomUUID(),changes:{benchmark:1}},estimate,basis),/shared across/);
});

test("a layout's conversion and displaced income reconcile when business credit is removed",()=>{
  for(const lostAnnualCash of [1000,8000]){
    const layout={stalls:4,condition:"Parking",parcel:true,conversionCost:10000,lostAnnualCash};
    const site={...deal,chargingSpace:{count:4,value:"4 spaces",basis:"Conditional",layouts:[layout]}};
    const result=preliminaryCost(site,assumptions,undefined,{hypothetical:false,assumptions:{...defaultListAssumptions,creditCash:false}});
    assert.ok("layouts" in result);
    const row=result.layouts[0];
    assert.equal(row.layoutCash,Math.min(0,5000-lostAnnualCash));
    const calc=screenLedger(row.ledger);
    assert.equal(calc.costs.conversion,1000);
    assert.equal(calc.costs.displaced+calc.costs.cash,Math.max(0,lostAnnualCash-5000));
    assert.equal(calc.annualCost,row.base.annualCost);
    assert.equal(row.base.annualCost,40600+5000+1100+Math.max(0,lostAnnualCash-5000));
  }
});

test("a parcel row includes documented conversion cost and income displacement once",()=>{
  const row={stalls:4,condition:"North parking",parcel:true,conversionCost:10000,lostAnnualCash:1000};
  const priced=preliminaryCost({...deal,chargingSpace:{count:4,value:"4 spaces",basis:"Conditional",layouts:[row]}},assumptions);
  assert.ok("layouts" in priced);
  const prior=preliminaryCost({...deal,chargingSpace:{count:4,value:"4 spaces",basis:"Conditional",layouts:[{...row,conversionCost:0,lostAnnualCash:0}]}},assumptions);
  assert.ok("layouts" in prior);
  assert.equal(priced.layouts[0].build-prior.layouts[0].build,10000);
  assert.equal(priced.layouts[0].base.annualCost-prior.layouts[0].base.annualCost,2100);
});

test("combined cases retain equal utilization and remove unverified income from a conversion",()=>{
  const layouts=[{stalls:8,condition:"Parking",system:true,parcel:true},
    {stalls:12,condition:"Parking and bay refit",system:true,parcel:true,operatingConversion:true}];
  const fit={value:"8 spaces",count:8,basis:"System estimate",layouts};
  const estimate=preliminaryCost({...deal,chargingSpace:fit},assumptions);
  assert.ok("layouts" in estimate);
  const [conversion,parking]=estimate.layouts;
  assert.ok(conversion.base.perCharge < parking.base.perCharge);
  assert.equal(conversion.base.sessions,parking.base.sessions*1.5);
  assert.equal(conversion.ledger.inputs.cash,0);
  assert.equal(parking.ledger.inputs.cash,5000);
  assert.equal(conversion.ledger.withheldOperatingCash,5000);
  assert.equal(screenLedger(conversion.ledger,{displaced:1250}).costs.cash,-5000);
  assert.equal(screenLedger(conversion.ledger,{displaced:1250,cash:0}).costs.cash,0);
  assert.equal(screenLedger(conversion.ledger,{displaced:1250}).annualCost,conversion.base.annualCost-3750);
  assert.equal(conversion.ledger.inputs.price,parking.ledger.inputs.price);
  assert.equal(conversion.ledger.conversionRecorded,false);
  const reduced=screenLedger(conversion.ledger,{stalls:4});
  assert.ok(reduced.perCharge!=null && costRange(conversion,4).startsWith(amounts(reduced.perCharge,2)));
  assert.equal(costRange(parking,parking.stalls),costRange(parking));
});

test("the site editor and list follow current assessed geometry and preserve a measured zero",()=>{
  for(const count of [null,0,7]){
    const physical={count,value:String(count),basis:"Current drawing"};
    assert.equal(initialCase({...deal,bays_that_fit:18,chargingSpace:physical}).values.stalls,count);
  }
});

test("filing an acquisition as investigated or shortlisted preserves its pricing evidence",()=>{
  const current={...deal,chargingSpace:{count:5,value:"5 spaces",basis:"Drawn",
    layouts:[{stalls:5,condition:"Parking",parcel:true,system:false}]}};
  const cases=[{stalls:5,price:current.asking_price,cash:1000,base:1}];
  const run=(disposition:string)=>preliminaryCost({...current,opportunityReview:{
    primary:{disposition,route:"Operating acquisition"},coverage:{cases}}} as typeof deal,assumptions);
  assert.deepEqual(run("Investigate"),run("Shortlist"));
  const result=run("Investigate");
  assert.ok("layouts" in result);
  assert.match(result.priceBasis,/Filed/);
});

test("uncombining uses the exact remaining geometry and requires allocation of bundled works",async()=>{
  const {remainingBasis}=await import("../../lib/charging/screenLedger");
  const result=preliminaryCost(deal,assumptions);
  assert.ok("layouts" in result);
  const seed=result.layouts[0].ledger;
  const original={...seed,inputs:{...seed.inputs,stalls:6,conversion:10000,cash:0},withheldOperatingCash:2000,
    parts:[{area:"Parking",stalls:4},{area:"Bay",stalls:2}],areaKinds:{Parking:"parking",Bay:"bay"},componentIds:{Parking:"row1",Bay:"row2"}};
  const parking=remainingBasis(original,["Bay"],[]);
  assert.equal(parking.inputs.cash,2000);
  assert.equal(parking.inputs.conversion,0);
  assert.equal(parking.inputs.stalls,4);
  const bays=remainingBasis(original,["Parking"],[]);
  assert.equal(screenLedger(bays).perCharge,null);
  assert.ok(screenLedger(bays,{conversion:1000}).perCharge!=null);
  assert.equal(remainingBasis(original,["Bay"],[parking]),parking);
});

test("a selected local case and a priced system layout each retain their own comparator and stall count",()=>{
  const preliminary=preliminaryCost(deal,{...assumptions,hub:2000000});
  assert.ok("layouts" in preliminary);
  const c={result:{siteCost:null,depot:7},preliminary,comparator:"local",selected:"case:1",selectedStalls:9,name:"Local case"} as unknown as ChargingSummary;
  assert.deepEqual(displayedDepot(c),{amount:20,label:"Workbook depot proxy"});
  const selected={...c,result:{...c.result,siteCost:6}};
  assert.deepEqual(displayedDepot(selected),{amount:20,label:"Workbook depot proxy"});
  assert.equal(displayedFit(deal.chargingSpace,selected)?.count,preliminary.layouts[0].stalls);
  const savedOnly={...selected,preliminary:undefined};
  assert.deepEqual(displayedDepot(savedOnly),{amount:7,label:"Local depot"});
  assert.equal(displayedFit(deal.chargingSpace,savedOnly)?.count,9);
});

test("identified opportunities automatically price conflicting inputs and preserve the physical count",()=>{
  const site={...deal,stage:"Desk screen",chargingSpace:{count:null,value:"Needs measurement",basis:"Aisle unresolved"},
    asking_price:140000,selectionResearch:{quote:110000,scope:"Property",basis:"Public whole-property ask"},
    opportunityReview:{primary:{disposition:"Investigate",route:"Property only",next:"Check the aisle"},coverage:{countyStatus:"Address matched",cases:[]}}} as unknown as DealProps;
  const priced=preliminaryCost(site,assumptions);
  assert.ok("reason" in priced);
  const drawn = {...site, chargingSpace:deal.chargingSpace};
  const supported = preliminaryCost(drawn,assumptions);
  assert.ok("layouts" in supported);
  assert.deepEqual(supported.layouts.map(l=>[l.stalls,l.ledger.inputs.price]), [[4,110000],[4,140000]]);
  assert.match(supported.layouts[0].ledger.validation!, /prices disagree/);
  assert.ok("reason" in preliminaryCost({...site,opportunityReview:{...site.opportunityReview!,coverage:undefined}},assumptions));
  assert.ok("reason" in preliminaryCost(site,assumptions,{rights:"unavailable",terms:"purchase",values:{rent:null}}));
});

test("reviewed price and fit tests retain losses and identify availability triggers",()=>{
  const site={...deal,asking_price:null,purchase:{inputs:{cash:-500,ownership:"No"}},
    chargingSpace:{count:null,value:"Needs measurement",basis:"Unclear"},
    opportunityReview:{primary:{disposition:"Watch availability",route:"Offered acquisition"},coverage:{countyStatus:"Address matched",cases:[]},
      planningInputs:[{kind:"Stalls",value:1,label:"Released bay",validation:"Measure the opening.",source:"https://example.org/plan"},
      {kind:"Price",value:145000,label:"Historical price",validation:"Verify sale terms.",source:"https://example.org/terms"}]}} as unknown as DealProps;
  assert.ok("reason" in preliminaryCost(site,assumptions));
  const drawn={...site,chargingSpace:{count:1,value:"1 stall",basis:"Measured",layouts:[{stalls:1,condition:"Measured bay"}]}};
  const priced=preliminaryCost(drawn,assumptions);
  assert.ok("layouts" in priced);
  const {ledger}=priced.layouts[0];
  assert.equal(ledger.inputs.stalls,1);assert.equal(ledger.inputs.cash,-500);
  const withRecast=preliminaryCost({...drawn,purchase:{...site.purchase!,inputs:{...site.purchase!.inputs,cash:null,normalized:-800}}},assumptions);
  assert.ok("layouts" in withRecast);
  assert.equal(withRecast.layouts[0].ledger.inputs.cash,-800);
  assert.match(withRecast.layouts[0].ledger.cashBasis,/normalized EBITDA/);
  assert.equal(ledger.source,"https://example.org/terms");
  assert.match(ledger.validation!,/becomes available.*sale terms/);
  assert.ok("reason" in preliminaryCost({...site,opportunityReview:{...site.opportunityReview!,primary:{...site.opportunityReview!.primary,disposition:"Service diligence"}}},assumptions));
});

test("a confirmed whole-site zero recommends drop after all alternatives are reviewed",async()=>{
  const {calculate}=await import("../../lib/charging/model");
  const c=initialCase(deal);
  c.values.stalls=0;c.allOptionsReviewed=true;
  c.evidence.stalls={status:"assumed",source:"One area",date:"2026-01-01"};
  assert.notEqual(calculate(c).decision,"Suggest drop");
  c.evidence.stalls={status:"verified",source:"Whole-parcel parking, open land and conversion review",date:"2026-01-01"};
  assert.equal(calculate(c).decision,"Suggest drop");
  c.allOptionsReviewed=false;
  assert.notEqual(calculate(c).decision,"Suggest drop");
});

test("an uncapped base-cost layout supplies the cost, count, comparator and ledger even when utility stress misses parity", async () => {
  const {diligenceLayout} = await import("../../lib/charging/diligenceLayout");
  const {listCostLabel} = await import("../../lib/charging/listScreen");
  const layouts = [4, 16, 28].map(stalls => ({stalls, mixId:"mix-"+stalls, system:true, condition:"Layout "+stalls}));
  const site = {...deal, chargingSpace:{count:4, value:"4 spaces", basis:"Parking", layouts}};
  const priced = preliminaryCost(site,assumptions);
  assert.ok("layouts" in priced);
  const best = priced.layouts[0];
  assert.equal(best.stalls,28);
  const pricedAssumptions={...assumptions,hub:(best.base.perCharge+best.downside.perCharge)/2*assumptions.charging!.charges!};
  const estimate=preliminaryCost(site,pricedAssumptions);
  assert.ok("layouts" in estimate);
  const charging={preliminary:estimate,screenAssumptions:pricedAssumptions,result:{siteCost:80},selected:"saved:7",selectedStalls:4} as unknown as ChargingSummary;
  const screen=listScreen({...site,charging});
  assert.equal(diligenceLayout(estimate)?.mixId,best.mixId);
  assert.equal(screen.cost.amount,pipelineCost(charging).amount);
  assert.equal(screen.cost.value,costRange(best));
  assert.equal(listSpace(site.chargingSpace,charging,screen.estimate).count,best.stalls);
  assert.match(listCostLabel(screen,charging),/Illustrative site work.*Validate build cost/);
});

test("site pricing distinguishes missing dimensions, a single tested area and a verified site-wide maximum", async () => {
  const {pricingFitReview} = await import("../../lib/charging/fitEvidence");
  const {summarize} = await import("../../lib/charging/summary");
  const {acquisitionReview} = await import("../../lib/selection/acquisitionShortlist");
  const site = {...deal,chargingSpace:{count:0,value:"0 spaces",basis:"North pad only"},
    opportunityReview:{primary:{route:"Property only",disposition:"Investigate"},planningInputs:[
      {kind:"Stalls",value:3,validation:"Measure the interior and independent approach."}]}} as DealProps;
  const inputs = initialCase(site);
  const pending = summarize(site,"revision",undefined,assumptions);
  assert.equal(pipelineCost(pending).amount,null);
  assert.match(pending.fitReview!.next,/interior/);
  assert.equal(pending.fitReview?.status,"unmeasured");
  assert.equal(pending.utility,undefined);
  inputs.values.stalls=3;
  inputs.evidence.stalls={status:"verified",source:"Dimensioned survey",date:"2026-01-01"};
  inputs.allOptionsReviewed=true;
  assert.equal(pricingFitReview(site,inputs),undefined);
  inputs.siteMaximumStalls=3;
  assert.equal(pricingFitReview(site,inputs)?.status,"insufficient");
  const selected = {id:"case",revision:1,name:"Reviewed",sourceRevision:"revision",model:"site-parity/1",inputs,result:{siteCost:6}} as import("../../lib/charging/model").SavedCase;
  const charging=summarize(site,"revision",selected,assumptions);
  assert.equal(charging.result.siteCost,null);
  assert.equal(charging.result.decision,"Suggest drop");
  assert.equal(charging.merit.action,"Suggest drop");
  assert.equal(summarize(site,"changed",selected,assumptions).fitReview?.status,"unmeasured");
  const review=acquisitionReview(site.opportunityReview,{...site,charging});
  assert.equal(review?.primary.disposition,"Suggest drop");
  assert.equal(review?.primary.dropReason,"Lot too small");
  inputs.values.stalls=4;
  assert.equal(pricingFitReview(site,inputs),undefined);
  inputs.values.stalls=3; inputs.evidence.stalls.status="assumed";
  assert.equal(pricingFitReview(site,inputs)?.status,"unmeasured");
});

test("a protected area uses independent property terms and never inherits a different footprint's filed price or cash",()=>{
  const offerPrice = 210000, scopedCash = 17000, propertyCash = 1200;
  const filed = {mixId:"filed-aggregate",stalls:8,condition:"Both courts",parcel:true,system:false};
  const subset = {mixId:"mix-one-court",stalls:3,condition:"Keep deliveries operating",parcel:true,system:true,retainedAreas:["Delivery court"],
    groundFit:{status:"conditional" as const,low:0,high:3,checks:["Measure truck access."]}};
  const current = {...deal,asking_price:null,purchase:{inputs:{ownership:"No",cash:propertyCash}},
    opportunityReview:{primary:{route:"Operating acquisition",disposition:"Investigate"},coverage:{cases:[{stalls:8,price:offerPrice,cash:scopedCash,base:14}]}},
    chargingSpace:{count:8,value:"8 drawn",basis:"Both courts",layouts:[filed]}} as unknown as DealProps;
  const original = preliminaryCost(current,assumptions);
  assert.ok("layouts" in original);
  const both = {...current,chargingSpace:{...current.chargingSpace!,layouts:[filed,subset]}};
  const withoutProperty = preliminaryCost(both,assumptions);
  assert.ok("layouts" in withoutProperty);
  assert.deepEqual(withoutProperty.layouts,original.layouts);
  const owned = {...both,asking_price:offerPrice,purchase:{inputs:{ownership:"Yes",cash:propertyCash}}} as DealProps;
  const withProperty = preliminaryCost(owned,assumptions);
  assert.ok("layouts" in withProperty);
  const bank = withProperty.layouts.find(l=>l.mixId===subset.mixId)!;
  assert.equal(bank.ledger.inputs.price,offerPrice);
  assert.equal(bank.ledger.inputs.cash,propertyCash);
  assert.equal(bank.ledger.inputs.stalls,3);
  assert.notEqual(bank.ledger.priceBasis,"Filed test price · confirm the offering");
  assert.equal(withProperty.layouts.find(l=>l.mixId===filed.mixId)?.ledger.inputs.cash,scopedCash);
});
