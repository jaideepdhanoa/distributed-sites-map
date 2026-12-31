import assert from "node:assert/strict";
import test from "node:test";
import { displayedFit, pipelineCost, pricedCaseContext, screenBasis } from "../../lib/charging/pipelineCost";
import { listScreen, listCostFigures } from "../../lib/charging/listScreen";
import { defaultListAssumptions } from "../../lib/charging/preliminary";
import { screenLedger } from "../../lib/charging/screenLedger";
import { publishedCost } from "../../lib/charging/costPerCharge";
import { workingOffer } from "../../lib/charging/acquisitionOffer";
import type { ChargingSummary } from "../../lib/charging/summary";
import { resolveWorkingLayout, verifyWorkingPair } from "../../lib/charging/workingLayout";
import { preliminaryCost } from "../../lib/charging/preliminary";
import { utilityEvidence } from "../../lib/charging/utility";
import { recommendVisits,visitAlternatives } from "../../lib/selection/visitRecommendations";
import { sharedAcquisitionTable } from "../../lib/selection/sharedAcquisition";
import { visitExport } from "../../lib/selection/visitShortlist";
import type { SelectionRow } from "../../lib/selection/screen";
import type { PurchaseAssumptions } from "../../lib/purchaseReview";
import type { WorkingLayoutInput } from "../../lib/selection/opportunity";
import type { ChargingFootprint } from "../../lib/spaces/pipelineFit";
import type { DealProps } from "../../lib/types";

const input: WorkingLayoutInput = {order:1, mixId:"mix-demo-west", stalls:4, price:100000, baseUtility:20000,
  higherUtility:27000, retainedCash:5000, conversionCost:2000, annualDisplaced:500,
  condition:"Check access to the west apron.", asOf:"2026-01-01", source:"https://example.com/review"};
const assumptions = {horizon:10, demand:10, capital:0, closing:0.1, hub:50000,
  charging:{charges:100000, perPost:3, ports:2, unitBuild:10000, upgrade:30000,
    attendant:12000, fixed:2000, insurance:1000, perCharger:500, tax:0.01}} as PurchaseAssumptions;
const footprint: ChargingFootprint = {mixId:input.mixId, parcel:true, stalls:4, parts:[{area:"West apron",stalls:4}],
  condition:"West apron", groundFit:{status:"conditional",low:1,high:4,checks:["Confirm release."]}};
const site = {kind:"pipeline", stage_group:"desk", opportunityReview:{primary:{route:"Property only",disposition:"Investigate"},
  workingLayout:input}, chargingSpace:{value:"Different default",basis:"Older case",count:1,revision:"a",
    layouts:[{...footprint, mixId:"mix-demo-east",condition:"East apron"},footprint]}} as unknown as DealProps;

test("the exact shared drawing uses the filed purchase, cash, and two distinct utility budgets everywhere", () => {
  const working = resolveWorkingLayout(site,assumptions);
  assert.ok(working?.ledger);
  assert.equal(working.drawingAvailable,true);
  assert.equal(working.supportedStalls,1);
  assert.deepEqual(working.parts,footprint.parts);
  assert.equal(working.baseCost,(11000+4000+200+2000+620+24000+4000+500-5000)/4000);
  assert.equal(working.higherCost,screenLedger(working.ledger,{upgrade:27000}).perCharge);
  const summary = {workingLayout:working, utility:{price:99}, result:{siteCost:77}} as ChargingSummary;
  assert.equal(pipelineCost(summary).amount, working.baseCost);
  assert.equal(pricedCaseContext(summary)?.workingLayout,working);
  assert.equal(pricedCaseContext(summary,"offer"),undefined);
  assert.equal(displayedFit(site.chargingSpace,summary)?.count,4);
  assert.equal(screenBasis(summary),"working");
  const row = listScreen({...site,charging:summary});
  assert.equal(row.workingLayout,working);
  assert.match(listCostFigures(row),/higher utility/);
  const trial = listScreen({...site,charging:summary},{...defaultListAssumptions,unitBuild:20000});
  assert.equal(trial.workingLayout?.mixId,input.mixId);
  assert.equal(trial.cost.amount,screenLedger(working.ledger,{unitBuild:20000}).perCharge);
});

test("an unconfirmed higher allowance is priced as a labeled +50% estimate, including list trials", () => {
  const data = {...site,opportunityReview:{...site.opportunityReview!,workingLayout:{...input,higherUtility:null}}};
  const working = resolveWorkingLayout(data,assumptions)!;
  assert.equal(working.status,"priced");
  assert.equal(working.higherEstimated,true);
  assert.equal(working.higherCost,screenLedger(working.ledger!,{upgrade:input.baseUtility*1.5}).perCharge);
  const trial = listScreen({...site,charging:{workingLayout:working} as ChargingSummary},{...defaultListAssumptions,upgrade:10000});
  assert.equal(trial.workingLayout?.higherEstimated,true);
  assert.equal(trial.workingLayout?.higherCost,screenLedger(trial.workingLayout!.ledger!,{upgrade:15000}).perCharge);
  assert.match(listCostFigures(trial),/\+50% estimate/);
});

test("stale geometry, held rights and missing finance cannot inherit an alternative price", () => {
  const noMatch = {...site,chargingSpace:{...site.chargingSpace!,layouts:[{...footprint,mixId:"mix-demo-east"}]}};
  const unresolved = resolveWorkingLayout(noMatch,assumptions)!;
  assert.equal(unresolved.drawingAvailable,false);
  const held = resolveWorkingLayout(site,assumptions,undefined,"unavailable")!;
  const missing = resolveWorkingLayout(site,undefined)!;
  assert.deepEqual(held.parts,footprint.parts);
  assert.equal(held.drawingAvailable,true);
  assert.equal(missing.drawingAvailable,true);
  for (const working of [unresolved,held,missing]) {
    assert.equal(working.status,"needs-review");
    assert.equal(working.baseCost,null);
    assert.equal(pipelineCost({workingLayout:working,utility:{price:5}} as ChargingSummary).amount,null);
  }
});

function currentRow() {
  const workingLayout=resolveWorkingLayout(site,{...assumptions,hub:5000000})!;
  return {id:"example-working-review", name:"Synthetic drawing",city:"PHX",stage:"Desk screen",
    financeVisible:true,pipelineTrack:"charging",review:site.opportunityReview,chargingSpace:site.chargingSpace,
    visitFacts:{listed:true,currentOffer:true,serviceArea:"inside",serviceAreaDistanceMi:0,
      serviceAreaPolygon:"Example",comparableAsk:input.price},
    charging:{workingLayout,grid:utilityEvidence(site),sourceRevision:"example",
      preliminary:preliminaryCost({...site,asking_price:input.price,purchase:{inputs:{ownership:"Yes"}} as DealProps["purchase"]},assumptions)}
  } as unknown as SelectionRow;
}

test("decimal half cents publish consistently without changing ranking precision",()=>{
  assert.equal(publishedCost(18.275),"18.28");
  assert.equal(publishedCost(18.27499),"18.27");
  assert.equal(publishedCost(0),"0.00");
  assert.equal(publishedCost(null),null);
  assert.equal(publishedCost(NaN),null);
});

test("list, visit, sensitivity and shared export use one filed pair despite competing budgets and equally sized layouts",()=>{
  const row=currentRow(), working=row.charging!.workingLayout!;
  assert.ok(verifyWorkingPair(working));
  const [rec]=recommendVisits([row]);
  assert.equal(rec.status,"recommended");
  const lead=rec.alternatives[0];
  assert.equal(lead.footprintId,working.mixId);
  assert.equal(lead.conversionCost,input.conversionCost);
  assert.equal(lead.displacedIncome,input.annualDisplaced);
  assert.deepEqual([lead.baseUtility,lead.highUtility],[input.baseUtility,input.higherUtility]);
  assert.equal(lead.baseCost,pipelineCost(row.charging).amount);
  assert.equal(lead.highCost,working.higherCost);
  assert.deepEqual([rec.screen!.trials[0].base,rec.screen!.trials[0].high],[lead.baseCost,lead.highCost]);
  assert.equal(rec.screen!.stressAssumed,false);
  const {header,rows}=sharedAcquisitionTable([row],new URL("https://example.org"));
  assert.equal(rows[0][header.indexOf("Base cost per charge")],Number(lead.baseCost!.toFixed(2)));
  assert.equal(rows[0][header.indexOf("Higher cost per charge")],Number(lead.highCost!.toFixed(2)));
  const csv=visitExport([{row,recommendation:rec}],undefined,"https://example.org");
  for (const n of [lead.baseCost!,lead.highCost!]) assert.ok(csv.includes(n.toFixed(2)));
});

test("signed workbook readback checks the shared visit against both list and map ledgers",async()=>{
  const {alternativesMatch,nativeVisitsMatch}=await import("../../scripts/verify-visit-projection.mjs");
  const row=currentRow();
  const review=JSON.parse(JSON.stringify({rows:[row],filed:[],visitRecommendations:recommendVisits([row])}));
  const [visit]=review.visitRecommendations;
  const deal=review.rows[0];
  const map=new Map([[row.id,deal]]);
  const preferences={visits:{},canChoose:true,canCoordinate:false};
  assert.equal(nativeVisitsMatch(review,map,preferences),true);
  const [lead]=visit.alternatives;
  assert.ok(lead.working);
  for (const change of [{baseCost:lead.baseCost+0.01},{highUtility:1},{conversionCost:0},{working:false},
      {priceDate:"outdated"},{netCashCredit:0},{screenIndex:0},{offerPrice:1},{footprintId:"mix-demo-east"}]) {
    assert.equal(alternativesMatch({...visit,alternatives:[{...lead,...change}]},deal),false);
  }
  const other=structuredClone(deal);
  other.charging.workingLayout.layoutRevision="old";
  assert.equal(nativeVisitsMatch(review,new Map([[row.id,other]]),preferences),false);
});

test("drift, a changed revision, a missing saved input and blocked geometry cannot promote a competing layout",()=>{
  for(const bad of ["price","revision","work","hold"]){
    const row=currentRow(), working=row.charging!.workingLayout!;
    if(bad==="price") working.baseCost=working.baseCost!+0.01;
    if(bad==="revision") row.chargingSpace={...row.chargingSpace!,revision:"changed"};
    if(bad==="work") working.ledger!.inputs.conversion=0;
    if(bad==="hold") row.charging!.workingLayout=resolveWorkingLayout(site,assumptions,undefined,"unavailable");
    assert.deepEqual(visitAlternatives(row),[]);
    assert.notEqual(recommendVisits([row])[0].status,"recommended");
  }
  const missing={...site,opportunityReview:{...site.opportunityReview!,workingLayout:{...input,conversionCost:null}}};
  assert.equal(resolveWorkingLayout(missing as unknown as DealProps,assumptions)?.status,"needs-review");
});

test("only an explicit zero removes the planning allowance from both budgets",()=>{
  const compare=(work?:number)=>{
    const drawing={...footprint,conversionCost:work};
    const deal={...site,asking_price:input.price,purchase:{inputs:{ownership:"Yes"}},
      chargingSpace:{...site.chargingSpace!,layouts:[drawing],groundFit:drawing.groundFit},opportunityReview:undefined};
    const estimate=preliminaryCost(deal as unknown as DealProps,assumptions);
    assert.ok("layouts" in estimate);
    return estimate.layouts[0];
  };
  const missing=compare(),zero=compare(0),custom=compare(1100);
  assert.match(missing.ledger.validation!,/Illustrative site work/);
  assert.equal(missing.ledger.conversionRecorded,false);
  assert.equal(zero.ledger.conversionRecorded,true);
  assert.equal(custom.ledger.inputs.conversion,1100);
  for (const key of ["base","downside"] as const) {
    assert.equal(missing[key].annualCost-zero[key].annualCost,27500);
    assert.equal(custom[key].annualCost-zero[key].annualCost,121);
  }
});

test("signed cost differences stop scheduling and never replace the two shared budgets",()=>{
  const row=currentRow(), working=row.charging!.workingLayout!;
  const first=recommendVisits([row])[0];
  row.visitEvidence={scopeKey:first.screen!.scopeKey,actor:"reviewer",updatedAt:"2026-01-01T00:00:00+00:00",
    version:1,source:"Field notes",note:"Updated site work",asOf:"2026-01-01",
    rights:"verified",conversion:working.conversionCost+5,displaced:working.annualDisplaced,
    staffing:"open",power:"open",access:"open",condition:"open"};
  const changed=recommendVisits([row])[0];
  assert.equal(changed.status,"hold");
  assert.match(changed.nextCheck,/Reconcile/);
  assert.equal(changed.screen?.trials[0].base,working.baseCost);
  assert.equal(changed.screen?.trials[0].high,working.higherCost);
  working.higherCost=working.higherCost!+0.02;
  const table=sharedAcquisitionTable([row],new URL("https://example.org"));
  assert.equal(table.rows[0][table.header.indexOf("Base cost per charge")],null);
  assert.throws(()=>visitExport([{row,recommendation:first}],undefined,"https://example.org"),/Refresh/);
});

test("a working drawing can support the existing negotiated window only at matching purchase terms",()=>{
  const working=currentRow().charging!.workingLayout!;
  const supported={...working,support:"supported" as const,benchmark:working.baseCost!-0.3};
  assert.equal(workingOffer(supported,working.price)?.tier,"negotiated");
  assert.equal(workingOffer(supported,null),undefined);
  assert.equal(workingOffer(supported,working.price+1),undefined);
  assert.equal(workingOffer(working,working.price),undefined);
  assert.equal(workingOffer({...supported,benchmark:0.1},working.price),undefined);
});
