import assert from "node:assert/strict";
import test from "node:test";
import { preliminaryCost } from "../../lib/charging/preliminary";
import type { PurchaseAssumptions } from "../../lib/purchaseReview";
import type { ChargingFootprint } from "../../lib/spaces/pipelineFit";
import type { DealProps } from "../../lib/types";

const assumptions = {horizon:10,demand:10,capital:0,closing:0.1,
  charging:{charges:100000,perPost:3,ports:2,unitBuild:10000,upgrade:20000,
    attendant:12000,fixed:2000,insurance:1000,perCharger:500,tax:0.01}} as PurchaseAssumptions;
const filed = {mixId:"filed-example",stalls:6,condition:"Filed parking design",parcel:true};
const generated = {mixId:"mix-example",stalls:6,condition:"Alternative area",parcel:true,system:true};
function costs(layouts:ChargingFootprint[],propertyTerms:boolean) {
  const site = {kind:"pipeline",asking_price:propertyTerms ? 100000 : null,
    purchase:{inputs:{ownership:propertyTerms ? "Yes" : "No",cash:1200}},
    opportunityReview:{primary:{route:"Operating acquisition",disposition:"Investigate"},
      coverage:{cases:[{stalls:6,price:100000,cash:8500,base:10}]}},
    chargingSpace:{count:6,value:"6 drawn stalls",basis:"Drawing",layouts}} as unknown as DealProps;
  return preliminaryCost(site,assumptions);
}

test("new footprints never inherit a filed case's commercial terms, even at the same stall count",()=>{
  const alone=costs([filed,generated],false);
  assert.ok("layouts" in alone);
  assert.deepEqual(alone.layouts.map(l=>[l.mixId,l.ledger.inputs.cash]),[[filed.mixId,8500]]);
  const independent=costs([filed,generated],true);
  assert.ok("layouts" in independent);
  const original=independent.layouts.find(l=>l.mixId===filed.mixId)!;
  const alternative=independent.layouts.find(l=>l.mixId===generated.mixId)!;
  assert.equal(original.ledger.inputs.cash,8500);
  assert.equal(alternative.ledger.inputs.cash,1200);
  assert.notEqual(original.ledger.priceBasis,alternative.ledger.priceBasis);
  assert.ok(alternative.base.perCharge>original.base.perCharge);
});

test("a count-only filing cannot distinguish different original drawings with equal counts",()=>{
  const other={...filed,mixId:"filed-second",condition:"Other parcel design"};
  assert.ok("reason" in costs([filed,other],false));
  const priced=costs([filed,other],true);
  assert.ok("layouts" in priced);
  assert.deepEqual(priced.layouts.map(layout=>layout.ledger.inputs.cash),[1200,1200]);
  const ambiguousPair=[{...filed,mixId:"filed-left",stalls:4},{...filed,mixId:"filed-right",stalls:4}];
  const distinct=costs([filed,...ambiguousPair],false);
  assert.ok("layouts" in distinct);
  assert.deepEqual(distinct.layouts.map(l=>l.mixId),[filed.mixId]);
});
