import assert from "node:assert/strict";
import test from "node:test";
import { displayedFit, pipelineCost, pricedCaseContext, screenBasis } from "../../lib/charging/pipelineCost";
import { listScreen, listCostFigures } from "../../lib/charging/listScreen";
import { defaultListAssumptions } from "../../lib/charging/preliminary";
import { screenLedger } from "../../lib/charging/screenLedger";
import type { ChargingSummary } from "../../lib/charging/summary";
import { resolveWorkingLayout } from "../../lib/charging/workingLayout";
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
