import test from "node:test";
import assert from "node:assert/strict";
import { screenLedger, type LedgerBasis } from "../../lib/charging/screenLedger";
import { priceExpansion, priceExistingExpansion } from "../../lib/spaces/expansionEconomics";
import type { ChargingSummary } from "../../lib/charging/summary";
import type { Assessment, Zone } from "../../lib/spaces/options";
import type { CombinationResult } from "../../lib/spaces/areaCombination";

const ledger: LedgerBasis = {
  terms:"purchase", priceBasis:"Purchase terms", cashBasis:"Operating cash", condition:"Field check", space:"Test footprint",
  inputs:{stalls:12,price:800000,years:12,rate:8,closing:4,tax:2,upgrade:1000000,benchmark:600000,
    referenceYears:10,referenceStalls:12,volume:100,perPost:12,ports:2,unitBuild:9000,conversion:12000,
    displaced:2500,postCost:20000,fixed:10000,insurance:1500,perCharger:350,cash:25000}
};

function example(stalls = 16) {
  const baseCase = {name:"Parking",condition:"Release parking",mixId:"base",rows:[]};
  return {
    charging:{workingLayout:{mixId:"base",stalls:12,baseUtility:1000000,higherUtility:1500000,status:"priced",
      drawingAvailable:true,ledger}} as ChargingSummary,
    baseCase, assessment:{status:"reviewed"} as Assessment,
    branch:{baseMix:"base",baseStalls:12,stalls,changes:[{area:"Parking court",from:2,to:stalls-10}]},
    trial:{valid:true,stalls,layout:baseCase,components:[]} as CombinationResult,
    zones:[{label:"Parking court",kind:"parking"} as Zone]
  };
}
test("the service tier, completed charges, equipment, staffing and cost follow the expanded load", () => {
  const input = example();
  const result = priceExpansion(input);
  assert.equal(result.status,"priced");
  assert.equal(result.requiredKw,2720);
  assert.equal(result.baseUtility,2250000);
  assert.equal(result.highUtility,3000000);
  assert.equal(result.base,screenLedger(ledger,{stalls:16,upgrade:2250000}).perCharge);
  assert.equal(result.high,screenLedger(ledger,{stalls:16,upgrade:3000000}).perCharge);
  assert.equal(ledger.inputs.stalls,12);
});
test("same-tier comparisons retain actual filed allowances and preserve a missing high estimate", () => {
  const input=example(14);
  input.charging.workingLayout!.baseUtility=850000;
  input.charging.workingLayout!.higherUtility=null;
  const result=priceExpansion(input);
  assert.equal(result.base,screenLedger(ledger,{stalls:14,upgrade:850000}).perCharge);
  assert.equal(result.high,null);
});
test("crossing a service tier requires a new basis for a nonstandard budget", () => {
  const input=example();
  input.charging.workingLayout!.baseUtility=850000;
  assert.match(priceExpansion(input).reason!,/revised allowance/);
});
test("converting another operating area needs matching costs and displaced income", () => {
  const input=example();
  input.zones[0].kind="bay";
  assert.match(priceExpansion(input).reason!,/works and change in operating income/);
});
test("a scoped window, a missing price basis, or a stale drawing cannot supply the expansion price", () => {
  const input=example();
  input.trial.layout!.period="night";
  assert.match(priceExpansion(input).reason!,/operating hours/);
  delete input.trial.layout!.period;
  input.charging.workingLayout!.drawingAvailable=false;
  assert.equal(priceExpansion(input).base,null);
  input.trial.stalls=4;
  assert.match(priceExpansion(input).reason!,/Redraw/);
});


test("an existing larger alternative uses its own offering and cash and requires its exact ID", () => {
  const input=example();
  const target={...ledger,mixId:"target",inputs:{...ledger.inputs,stalls:20,price:1000000,cash:0}};
  const row={mixId:"target",stalls:20,parcel:true,ledger:target};
  const charging={...input.charging,preliminary:{layouts:[row]}} as unknown as ChargingSummary;
  const priced=priceExistingExpansion(charging,"target",20);
  assert.equal(priced.base,screenLedger(target,{upgrade:2250000}).perCharge);
  assert.equal(priced.high,screenLedger(target,{upgrade:3000000}).perCharge);
  assert.equal(priceExistingExpansion(charging,"different",20).base,null);
  assert.equal(priceExistingExpansion(undefined,"target",20).high,null);
});
