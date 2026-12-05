import test from "node:test";
import assert from "node:assert/strict";
import { assessedCases, areaCounts } from "../../lib/spaces/assessedMix";
import { pipelineFit } from "../../lib/spaces/pipelineFit";
import { measuredLayouts } from "../../lib/charging/fitEvidence";
import { priceableLayouts } from "../../lib/charging/groundPrices";
import type { Assessment, Point, Zone } from "../../lib/spaces/options";
import type { MapSpaceSite } from "../../lib/spaces/mapCatalog";
import type { DealProps } from "../../lib/types";

const frame = {width:200, height:200, metersPerPixel:0.3048};
const box = (x:number,y:number,w:number,h:number):Point[] => [[x,y],[x+w,y],[x+w,y+h],[x,y+h]];
function bank(label:string, x:number, width:number):Zone {
  return {label, kind:"storage", points:box(x,38,width,10), driveAisle:box(x,25,width,13),
    useRight:{status:"unconfirmed",detail:"Obtain an operating and access exhibit."}};
}
const banks = [bank("Long bank",8,24),bank("Short bank",62,15)];
const reviewed = (zones:Zone[]):Assessment => ({status:"reviewed", zones} as Assessment);

test("independently replays asymmetrical banks with distinct usable aisles as conditional cases",()=>{
  const cases = assessedCases(banks,frame,reviewed(banks));
  assert.deepEqual(cases.map(c=>areaCounts(c.rows).map(p=>p.stalls)),[[5,3],[5],[3]]);
  assert.deepEqual(cases.slice(1).map(c=>c.retainedAreas),[["Short bank"],["Long bank"]]);
  assert.equal(new Set(cases.map(c=>c.mixId)).size,3);
  const native = pipelineFit({frame,zones:banks} as MapSpaceSite,reviewed(banks),true,null);
  assert.equal(native.count,8);
  const deal = {chargingSpace:native} as DealProps;
  assert.deepEqual(measuredLayouts(deal).map(l=>l.stalls),[8]);
  assert.deepEqual(priceableLayouts(deal).map(l=>l.stalls),[8,5,3]);
  for (const item of native.layouts!.slice(1)) {
    assert.equal(item.rights?.pending,item.stalls);
    assert.deepEqual([item.groundFit?.status,item.groundFit?.low,item.groundFit?.high],["conditional",0,item.stalls]);
    assert.equal(item.conversionCost,undefined);
    assert.equal(item.lostAnnualCash,undefined);
  }
  // An operating exhibit can refer to the same route even when the aisle drawings are disjoint.
  const named = banks.map(b=>({...b,approaches:[{edge:0,id:"Shared delivery entrance"}]}));
  assert.ok(!assessedCases(named,frame,reviewed(named)).some(c=>c.retainedAreas));
  const unknown = [banks[0],{...banks[1],driveAisle:undefined}];
  assert.ok(!assessedCases(unknown,frame,reviewed(unknown)).some(c=>c.retainedAreas));
  const prohibited = [banks[0],{...banks[1],useRight:{status:"unavailable" as const,detail:"Exclusive tenant use."}}];
  assert.ok(!assessedCases(prohibited,frame,reviewed(prohibited)).some(c=>c.rows.some(r=>r.area==="Short bank")));
});

test("a shared operating aisle blocks one-bank claims even when both rows can use the common lane",()=>{
  const first = bank("Upper",18,24);
  const second = {...bank("Lower",18,24),points:box(18,15,24,10),driveAisle:box(18,25,24,13)};
  const zones = [first,second];
  const cases = assessedCases(zones,frame,reviewed(zones));
  assert.ok(cases.some(c=>areaCounts(c.rows).length===2));
  assert.ok(cases.every(c=>!c.retainedAreas));
});

test("preserves existing named cases and does not prorate their recorded costs across equal-count banks",()=>{
  const zones = [8,62].map((x,i):Zone=>({label:"Court "+i,kind:"parking",points:box(x,25,22,22),driveAisle:box(x,25,22,22)}));
  const bare = assessedCases(zones, frame, reviewed(zones));
  const filed = {name:"Both courts",condition:"Price for the complete two-court plan.",rows:bare[0].rows,conversionCost:12345,lostAnnualCash:5432};
  const cases = assessedCases(zones, frame, {...reviewed(zones), parcelCases:[filed]});
  assert.deepEqual(cases.slice(0,2).map(c=>c.conversionCost),[12345,12345]);
  const incremental = cases.filter(c=>c.retainedAreas);
  assert.equal(incremental.length,2);
  assert.equal(areaCounts(incremental[0].rows)[0].stalls,areaCounts(incremental[1].rows)[0].stalls);
  assert.notEqual(incremental[0].mixId,incremental[1].mixId);
  assert.ok(incremental.every(c=>c.conversionCost==null && c.lostAnnualCash==null));
  assert.equal(cases[0].mixId,bare[0].mixId);
});
