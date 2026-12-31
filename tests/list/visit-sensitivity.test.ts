import assert from "node:assert/strict";
import test from "node:test";
import { screenLedger, type LedgerBasis } from "../../lib/charging/screenLedger";
import { currentUtilityRates as rates } from "../../lib/charging/utility";
import { visitSensitivities } from "../../lib/selection/visitSensitivity";

const ledger:LedgerBasis = {
  mixId:"example", terms:"purchase", condition:"Example", space:"Court",
  priceBasis:"Synthetic terms", cashBasis:"None", proxy:25,
  inputs:{stalls:23,volume:100,benchmark:500000,referenceYears:5,referenceStalls:20,
    price:200000,years:10,rate:0,closing:2,unitBuild:40000,upgrade:50000,tax:2,
    postCost:90000,perPost:10,fixed:5000,insurance:2000,ports:2,perCharger:500,
    cash:0,conversion:0,displaced:0},
};
const example = {ledger,baseUtility:50000,highUtility:80000,conversion:null,displaced:null};
const grid = {spare:null,frontage:null,nearby:null,conflict:false};
const inputs = (changes:Partial<LedgerBasis["inputs"]>)=>({...ledger,inputs:{...ledger.inputs,...changes}});
const close = (a:number|null,b:number)=>assert.ok(a!=null && Math.abs(a-b)<1e-8);

test("smaller trials recompute load, staffing, ports and utilization without changing the drawing",()=>{
  const trials = visitSensitivities(example);
  assert.deepEqual(trials.map(t=>t.stalls),[23,22,21,20,19,11,10,9]);
  assert.deepEqual(trials.map(t=>t.posts),[3,3,3,2,2,2,1,1]);
  for (const t of trials) {
    const base = screenLedger(ledger,{stalls:t.stalls,upgrade:50000,conversion:250000});
    const high = screenLedger(ledger,{stalls:t.stalls,upgrade:80000,conversion:250000});
    assert.equal(t.loadKw,t.stalls*170);
    assert.equal(t.base,base.perCharge);
    assert.equal(t.high,high.perCharge);
    const annual = high.annualCost;
    close(t.stress,annual/high.sessions);
    close(t.extraPost,(annual+90000)/high.sessions);
    close(t.annualRoom,25*high.sessions-annual);
  }
  assert.equal(ledger.inputs.stalls,23);
  assert.deepEqual(visitSensitivities({...example,ledger:inputs({stalls:5})}).map(t=>t.stalls),[5,4]);
  assert.deepEqual(visitSensitivities({...example,ledger:inputs({stalls:2})}).map(t=>t.stalls),[2]);
  assert.deepEqual(visitSensitivities({...example,ledger:inputs({stalls:0})}),[]);
  const custom = visitSensitivities({...example,ledger:inputs({stalls:17,perPost:6})});
  assert.deepEqual(custom.filter(t=>Math.abs(t.stalls-12)<=1).map(t=>t.posts),[3,2,2]);
});

test("utility plans follow service and feeder thresholds, including a covered smaller load",()=>{
  const drawn = visitSensitivities({...example,grid});
  const bySize = (n:number)=>drawn.find(t=>t.stalls===n)!;
  assert.equal(bySize(14).highUtility,rates.smallServiceUSD.high);
  assert.equal(bySize(15).highUtility,rates.largeServiceUSD.high);
  assert.equal(bySize(15).baseUtility,(rates.largeServiceUSD.low+rates.largeServiceUSD.high)/2);
  const limited = visitSensitivities({...example,grid:{...grid,spare:1020,frontage:0,nearby:0.34}});
  assert.equal(limited.find(t=>t.stalls===6)!.highUtility,0);
  assert.equal(limited.find(t=>t.stalls===8)!.highUtility,rates.smallServiceUSD.high);
  assert.equal(limited.find(t=>t.stalls===9)!.highUtility,rates.largeServiceUSD.high);
});

test("a scoped quote and reviewed staffing apply only to the exact layout",()=>{
  const [drawn,reduced] = visitSensitivities({...example,utilityQuote:0,posts:4});
  assert.equal(drawn.highUtility,0);
  assert.equal(drawn.baseUtility,0);
  assert.equal(drawn.posts,4);
  const base = screenLedger(ledger,{upgrade:0,conversion:250000});
  close(drawn.base,(base.annualCost+90000)/base.sessions);
  assert.equal(reduced.highUtility,80000);
  assert.equal(reduced.posts,3);
  const [native,other] = visitSensitivities({...example,grid,utilityQuote:4000,posts:1});
  assert.equal(native.posts,3);
  assert.equal(native.highUtility,4000);
  assert.equal(other.highUtility,rates.largeServiceUSD.high);
});

test("reviewed totals replace previous charges and distinguish unknown works from a verified zero",()=>{
  const recorded = inputs({conversion:10000,displaced:3000});
  for (const conversion of [0,30000]) {
    const trials = visitSensitivities({...example,ledger:recorded,conversion,displaced:1000});
    for (const trial of trials) {
      const expected = screenLedger(recorded,{stalls:trial.stalls,upgrade:80000,conversion,displaced:1000});
      assert.equal(trial.stress,expected.perCharge);
      assert.equal(trial.stress,trial.high);
    }
  }
  const [known] = visitSensitivities({...example,ledger:{...ledger,conversionRecorded:true}});
  assert.equal(known.high,known.stress);
  const [existing] = visitSensitivities({...example,ledger:recorded});
  assert.equal(existing.high,existing.stress);
});

test("only explicit displacement can release withheld income, subject to the ledger credit policy",()=>{
  const withheld = {...ledger,withheldOperatingCash:4000};
  const [unknown] = visitSensitivities({...example,ledger:withheld,conversion:0});
  assert.equal(unknown.stress,screenLedger(ledger,{upgrade:80000}).perCharge);
  const [verified] = visitSensitivities({...example,ledger:withheld,conversion:0,displaced:1500});
  assert.equal(verified.high,screenLedger(ledger,{upgrade:80000,cash:4000,displaced:1500}).perCharge);
  const [noCredit] = visitSensitivities({...example,ledger:{...withheld,creditCash:false},conversion:0,displaced:1500});
  assert.equal(noCredit.high,unknown.high);
});

test("a conversion illustration cannot fill an unresolved allocation or make a missing benchmark pass",()=>{
  const split:LedgerBasis = {...ledger,allocationNeeded:["displaced","conversion"]};
  for (const basis of [split,inputs({volume:0})]) {
    const [trial] = visitSensitivities({...example,ledger:basis,displaced:0});
    assert.deepEqual([trial.base,trial.high,trial.stress,trial.annualRoom,trial.extraPost],[null,null,null,null,null]);
  }
  const [allocated] = visitSensitivities({...example,ledger:split,displaced:0,conversion:0});
  assert.equal(allocated.high,screenLedger(ledger,{upgrade:80000}).perCharge);
  const [missing] = visitSensitivities({...example,ledger:{...ledger,proxy:null}});
  assert.equal(missing.annualRoom,null);
});
