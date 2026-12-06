import assert from "node:assert/strict";
import test from "node:test";
import { browserDecisionViewSetKey, browserGroundFile, browserGroundForLocation, browserViewKey, parcelFindingsReviewed } from "../../lib/spaces/browserGround";
import { browserLayoutDelta } from "../../lib/spaces/reviewCoverageLog";
import type { PipelineFit } from "../../lib/spaces/pipelineFit";

const sourceUrl="https://www.google.com/maps/@?api=1&map_action=pano&pano=fixture";
const view={
  angle:"entrance" as const, area:"North entry", sourceUrl, captureDate:"2025-02",
  viewpoint:"Across the road", heading:90, visibility:"clear", observation:"A gate spans the drive.",
  nextCheck:"Check which traffic uses the gate.",
};
const row={
  status:"inspected", reviewedAt:"2026-03-03T09:00:00Z", siteAddress:"18 Example Road",
  note:"Gate visible from the road.", views:[view],
};
const finding={
  effect:"constraint", viewKey:browserViewKey(view), area:"North approach", observation:view.observation,
  nextCheck:view.nextCheck, binding:{footprint:"geo-aabbccddeeff0011",layoutRevision:"123456abcdef",landmark:"Gate at the entrance to the drawn aisle."},
};
function parse(record:unknown) {
  const id="PIPE-PHX-9800";
  return browserGroundFile.parse({version:1,sites:{[id]:record}}).sites[id];
}

test("parcel findings retain their observation across new cameras and refuse dangling or inferred evidence",()=>{
  const another={...view,area:"Storefront",observation:"A sign is visible."};
  const inspected=parse({...row,views:[another,view],decisionFindings:[finding]});
  assert.equal(inspected.decisionFindings?.[0].viewKey,browserViewKey(view));
  const stamp=browserDecisionViewSetKey(inspected.views);
  assert.equal(parcelFindingsReviewed(parse({...inspected,views:[view,another],decisionViewSetKey:stamp})),true);
  assert.equal(parcelFindingsReviewed(parse({...inspected,views:[view,{...another,visibility:"uncertain"}],decisionViewSetKey:stamp})),false);
  assert.equal(parcelFindingsReviewed(parse({...inspected,views:[view],decisionViewSetKey:stamp})),false);
  assert.equal(parse(row).decisionFindings,undefined);
  assert.deepEqual(parse({...row,decisionFindings:[]}).decisionFindings,[]);
  for (const views of [[another],[{...view,captureDate:null}],[{...view,visibility:"uncertain"}]]) {
    assert.throws(()=>parse({...row,views,decisionFindings:[finding]}));
  }
  // A dated observation can have a question about an area without changing any footprint.
  assert.equal(parse({...row,views:[{...view,visibility:"obscured"}],decisionFindings:[{...finding,binding:undefined}]}).decisionFindings?.length,1);
  for (const extra of [{stalls:5},{price:5},{access:"confirmed"},{image:"pixels"}]) {
    assert.throws(()=>parse({...row,decisionFindings:[{...finding,...extra}]}));
  }
  assert.throws(()=>parse({...row,views:[],status:"needs-location",decisionFindings:[]}));
  const moved=browserGroundForLocation(inspected,{streetAddress:"20 Example Road"});
  assert.equal(moved.status,"identity-uncertain");
  assert.equal(moved.decisionFindings,undefined);
});

test("readback distinguishes the original authority, a missing candidate and a changed measured case",async()=>{
  const {decisionProjectionMatches}=await import("../../scripts/verify-browser-ground.mjs");
  const record=parse({...row,decisionFindings:[{...finding,binding:undefined}]});
  const check={...finding,browserViewKey:finding.viewKey,attribution:"Google Street View",sourceUrl,date:view.captureDate,anchored:false};
  assert.equal(decisionProjectionMatches(record,{photoChecks:[check]}),true);
  assert.equal(decisionProjectionMatches(record,{photoChecks:[]}),false);
  assert.equal(decisionProjectionMatches(record,{photoChecks:[{...check,date:row.reviewedAt}]}),false);
  assert.equal(decisionProjectionMatches(record,{photoChecks:[{...check,anchored:true}]}),false);
  const before:PipelineFit={count:2,value:"2 spaces",basis:"Measured",layouts:[
    {mixId:"fixture",condition:"Retain operations",stalls:2,groundFit:{status:"verified",low:2,high:2,checks:[]}},
  ]};
  const after:PipelineFit={...before,count:null,layouts:[{...before.layouts![0],groundFit:{status:"conditional",low:0,high:2,checks:["Check access."]}}]};
  assert.deepEqual(browserLayoutDelta(before,after),{countChanged:true,newlyConditionalLayouts:1,lowerBoundsReduced:1});
  assert.deepEqual(browserLayoutDelta(after,after),{countChanged:false,newlyConditionalLayouts:0,lowerBoundsReduced:0});
});
