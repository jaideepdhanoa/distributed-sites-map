import assert from "node:assert/strict";
import test from "node:test";
import { pricedCaseContext, pricedCaseLabel } from "../../lib/charging/pipelineCost";
import { proxyReading } from "../../lib/charging/listScreen";
import type { ChargingSummary } from "../../lib/charging/summary";
import type { LayoutCost } from "../../lib/charging/preliminary";

function layout(id:string, parts:{area:string;stalls:number}[], price:number, perCharge:number):LayoutCost {
  const stalls=parts.reduce((total,row)=>total+row.stalls,0);
  return {mixId:id,stalls,parts,condition:"Court layout. Verify access.",
    rights:{pending:stalls,documented:0,checks:[]},groundFit:{status:"conditional",low:0,high:stalls,checks:["Confirm access."]},
    ledger:{terms:"purchase",inputs:{price}},
    base:{perCharge},downside:{perCharge:perCharge+1}} as LayoutCost;
}
const front=layout("front",[{area:"Front parking",stalls:6}],100,9);
const rear=layout("rear",[{area:"Rear apron",stalls:4},{area:"Service bays",stalls:2}],200,16);
const summary={selected:"saved:1",selectedStalls:3,name:"Previous operating case",result:{siteCost:28},
  preliminary:{layouts:[front,rear]},utility:{key:"1",mix:"rear",stalls:6,terms:"purchase",price:17,target:20,condition:"Court layout"},
  offerCase:{key:"0",stalls:6,condition:front.condition,modeledPrice:100}} as unknown as ChargingSummary;

test("app and acquisition pricing identify their own footprint even when stall totals match",()=>{
  const app=pricedCaseContext(summary),offer=pricedCaseContext(summary,"offer");
  assert.equal(app?.layout?.mixId,"rear");
  assert.equal(offer?.layout?.mixId,"front");
  assert.match(pricedCaseLabel(app),/6 charger stalls.*2 mapped operating areas \(Rear apron, Service bays\).*Conditional layout.*Use rights pending for 6 stalls/);
  assert.match(pricedCaseLabel(offer),/1 mapped operating area \(Front parking\)/);
  assert.deepEqual(pricedCaseContext({...summary,utility:{...summary.utility!,mix:"different"}})?.parts,[]);
  assert.deepEqual(pricedCaseContext({...summary,offerCase:{...summary.offerCase!,modeledPrice:333}},"offer")?.parts,[]);
});

test("saved, site-wide and workbook figures cannot supply each other's operating areas",()=>{
  const workbook=pricedCaseContext({...summary,utility:undefined});
  assert.equal(workbook?.layout,front);
  const saved=pricedCaseContext({...summary,utility:undefined,preliminary:undefined});
  assert.equal(pricedCaseLabel(saved),"Saved operating case · 3 charger stalls");
  assert.equal(saved?.layout,undefined);
  assert.equal(pricedCaseContext({...summary,parcelGap:{next:"Measure the parcel."} as NonNullable<ChargingSummary["parcelGap"]>}),undefined);
});

test("the utility comparison uses the indexed headline even when the first workbook row is cheaper",()=>{
  const reading=proxyReading({cost:{amount:17,value:"17",basis:"Central utility"},group:"priced",
    estimate:summary.preliminary,proxy:20,utility:summary.utility});
  assert.match(reading,/3.00 below the depot benchmark at central utility/);
});
