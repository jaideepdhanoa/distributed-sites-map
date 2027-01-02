import assert from "node:assert/strict";
import test from "node:test";
import { resolveWorkingLayout } from "../../lib/charging/workingLayout";
import { evaluate } from "../../lib/loi/economics";
import { fromSite } from "../../lib/loi/fromSite";
import { packetHtml } from "../../lib/loi/packet";
import { newProposal, parseProposal, toReport } from "../../lib/loi/proposal";
import type { PurchaseAssumptions } from "../../lib/purchaseReview";
import type { DealProps } from "../../lib/types";

const input={order:1,mixId:"sample-apron",stalls:4,price:123456,baseUtility:20000,higherUtility:26000,
  retainedCash:2600,conversionCost:5000,annualDisplaced:200,condition:"Check turning space.",
  asOf:"2026-01-01",source:"https://example.org/check"};
const assumptions={horizon:10,demand:10,capital:0.06,closing:0.07,hub:50000,
  charging:{charges:100000,perPost:3,ports:2,unitBuild:10000,upgrade:30000,
    attendant:12000,fixed:2000,insurance:1000,perCharger:500,tax:0.01}} as PurchaseAssumptions;

function draft(higherUtility:number|null,conversionCost:number,blocked=false) {
  const site={kind:"pipeline",stage_group:"desk",opportunityReview:{
    primary:{route:"Property only",disposition:"Investigate"},workingLayout:{...input,higherUtility,conversionCost}},
    chargingSpace:{layouts:[{mixId:input.mixId,parcel:true,stalls:4,parts:[{area:"Apron",stalls:4}],
      condition:"Apron",accessConflict:blocked}]}} as unknown as DealProps;
  const working=resolveWorkingLayout(site,assumptions)!;
  // Even an identical mix and stall count can carry a different set of costs.
  const charging={workingLayout:working,selectedMix:input.mixId,selectedStalls:4,term:"purchase",
    utility:{mix:input.mixId,key:"0",terms:"purchase",stalls:4,central:1,high:2,target:3,peak:4},
    preliminary:{layouts:[{mixId:input.mixId,stalls:4,ledger:{terms:"purchase",inputs:{stalls:4,conversion:1}}}]}
  } as unknown as NonNullable<DealProps["charging"]>;
  const proposal=parseProposal(fromSite({...site,charging},input.asOf));
  return {working,option:proposal.options[proposal.selected]};
}

test("a new offer keeps the shared comparison intact and never sets the opening or authority",()=>{
  for(const [high,works] of [[input.higherUtility,input.conversionCost],[null,0]] as const) {
    const {working,option}=draft(high,works);
    assert.equal(working.status,"priced");
    assert.equal(option.base.price,null);
    assert.equal(option.limit,null);
    assert.equal(option.layout,input.condition);
    assert.equal(option.base.benchmark,working.benchmark);
    assert.equal(option.base.conversion,works);
    assert.equal(option.base.upgrade,input.baseUtility);
    assert.equal(option.loadKw,null);
    assert.deepEqual(option.stress,{upgrade:high??input.baseUtility*1.5});
    assert.match(option.powerSource,high==null?/\+50% estimate/:/Filed allowance/);
    for(const [change,expected] of [[{},working.baseCost],[option.stress,working.higherCost]] as const) {
      const run=evaluate(option.base,{price:input.price,...change});
      assert.ok(run.ok && expected!=null);
      assert.ok(Math.abs(run.result.cpc-expected)<1e-9);
    }
  }
});

test("a blocked shared drawing never seeds a proposal from another screen",()=>{
  const {working,option}=draft(input.higherUtility,input.conversionCost,true);
  assert.equal(working.status,"needs-review");
  assert.equal(option.layout,working.reason);
  assert.equal(option.base.stalls,null);
  assert.equal(option.base.conversion,null);
  assert.equal(option.base.upgrade,null);
  assert.deepEqual(option.stress,{});
});

test("offer drafts ignore competing field tests and withhold inputs after drawing drift",()=>{
  const {working}=draft(input.higherUtility,input.conversionCost);
  const preferred={role:"preferred",id:"study:alternative",title:"Other drawing",condition:"Alternate apron",
    stalls:6,base:8,high:9,higherEstimated:false,higherUtility:40000,
    ledger:{...working.ledger, inputs:{...working.ledger!.inputs,stalls:6,upgrade:31000}}};
  const create=(revision:string,includeWorking=true)=>{
    const charging={result:{siteCost:null},workingLayout:includeWorking?{...working,layoutRevision:"filed"}:undefined,decisionLayouts:{preferred}};
    const site={charging, chargingSpace:{revision}} as unknown as DealProps;
    return parseProposal(fromSite(site,input.asOf)).options[0];
  };
  const current=create("filed");
  assert.equal(current.layout,input.condition);
  assert.equal(current.base.stalls,input.stalls);
  assert.equal(current.base.upgrade,input.baseUtility);
  assert.equal(current.stress.upgrade,input.higherUtility);
  assert.ok(current.powerSource.includes(input.asOf));
  const report=toReport(newProposal(input.asOf,current),{site:"sample",name:"Example",address:""},"1","Draft");
  for(const kind of ["memo","slides"] as const){
    const html=packetHtml(report,kind);
    assert.match(html,/Filed acquisition layout · sample-apron · Drawing filed · 2026-01-01/);
    assert.doesNotMatch(html,/Alternate apron|study:alternative/);
  }
  assert.doesNotMatch(packetHtml(report,"seller"),/sample-apron|Drawing filed/);
  assert.equal(current.base.price,null);
  assert.equal(current.limit,null);
  for(const option of [create("changed"),create("filed",false)]){
    assert.equal(option.base.stalls,null);
    assert.equal(option.base.upgrade,null);
    assert.deepEqual(option.stress,{});
  }
});

test("a utility screen keeps its own budgets and distinguishes unrecorded works from a filed zero",()=>{
  const {working}=draft(input.higherUtility,0);
  const screen=(recorded:boolean,picked=input.mixId,conversion=0)=>{
    const charging={selectedMix:picked,selectedStalls:4,term:"purchase",
      utility:{mix:input.mixId,stalls:4,key:"0",terms:"purchase",central:35,high:74,target:25,peak:85,price:9,drawn:true},
      preliminary:{layouts:[{mixId:input.mixId,stalls:4,condition:"Apron",ledger:{...working.ledger,
        conversionRecorded:recorded,inputs:{...working.ledger!.inputs,conversion}}}]}};
    return fromSite({charging} as unknown as DealProps,input.asOf).options[0];
  };
  const priced=screen(true);
  assert.equal(priced.base.conversion,0);
  assert.equal(priced.base.upgrade,35);
  assert.equal(priced.stress.upgrade,74);
  assert.equal(priced.loadKw,85);
  assert.equal(screen(false).base.conversion,null);
  assert.equal(screen(false,input.mixId,250000).base.conversion,null);
  assert.equal(screen(true,"other-apron").base.stalls,null);
});
