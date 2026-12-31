import { test } from "node:test";
import assert from "node:assert/strict";
import { inspectionAreas, inspectionIndex } from "../../lib/spaces/inspectionAreas";
import { browserViewKey, browserDecisionViewSetKey, type BrowserGroundReview } from "../../lib/spaces/browserGround";
import { photoFields } from "../../lib/spaces/photoFields";
import type { Assessment } from "../../lib/spaces/options";
import { visitAnalysis } from "../../lib/spaces/visitAnalysis";

const view={area:"North opening",observation:"Posts",angle:"front",sourceUrl:"https://example.org/a",
  viewpoint:"Across the road",captureDate:"2018-01",heading:100,visibility:"clear"} as BrowserGroundReview["views"][number];
const second={...view,heading:45,area:"End of drive"};
const receipt={status:"inspected",views:[view,second]} as BrowserGroundReview;
const entry={id:"area-0000000000000001",label:"North driveway",kind:"Access",
  sightings:receipt.views.map(v=>browserDecisionViewSetKey([v]))};
const key=browserViewKey(view);

test("opposite approaches remain one inspection area without creating space",()=>{
  const areas=inspectionAreas([entry],receipt);
  assert.equal(areas.length,1);
  assert.deepEqual(areas[0].keys,[key,browserViewKey(second)]);
  const analysis=visitAnalysis({browser:receipt,current:true,checks:[],areas});
  assert.deepEqual(analysis.inspection.withoutDrawing,areas[0].keys);
  assert.deepEqual(analysis.inspection.unassigned,[]);
  assert.deepEqual(analysis.cases,[]);
});

test("edits, duplicate assignments or withdrawn locations cannot inherit a link",()=>{
  assert.deepEqual(inspectionAreas([entry],null),[]);
  assert.deepEqual(inspectionAreas([entry],{...receipt,status:"identity-uncertain"}),[]);
  assert.deepEqual(inspectionAreas([entry,{...entry,id:"area-0000000000000002"}],receipt),[]);
  const updated={...receipt,views:[{...view,heading:111},second]};
  const areas=inspectionAreas([entry],updated);
  assert.deepEqual(areas[0].keys,[browserViewKey(second)]);
  assert.deepEqual(inspectionIndex(areas,updated,undefined,[],true,new Set()).unassigned,[key]);
});

test("only the matched footprint gets a historical reference, with no propagation to adjacent views",()=>{
  const row:Assessment={status:"reviewed",baseline:"unconfirmed",recorded:null,revision:"aaaaaaaaaaaa",
    segment:"test",cohort:"active",summary:"Check access",
    image:{id:"aaaaaaaaaaaaaaaa",src:"",width:100,height:100,source:"fixture",date:"",metersPerPixel:1},
    zones:[{label:"Inside",id:"north",kind:"parking",points:[[5,5],[90,5],[90,90],[5,90]]}]};
  const binding={footprint:photoFields(row)[0].id,layoutRevision:row.revision,landmark:"Inner post"};
  const review={...receipt,decisionFindings:[{viewKey:key,area:"Inside",effect:"constraint" as const,
    observation:"Posts",nextCheck:"Measure",binding}]};
  const areas=inspectionAreas([entry],review);
  const inspect=(r:Assessment)=>inspectionIndex(areas,review,r,r.zones,true,new Set());
  const active=inspect(row);
  assert.deepEqual(active.references.north,[key]);
  assert.deepEqual(active.referenceOnly,[key]);
  assert.deepEqual(active.withoutDrawing,[browserViewKey(second)]);
  assert.equal(inspect({...row,revision:"bbbbbbbbbbbb"}).withoutDrawing.length,2);
  assert.equal(inspect({...row,zones:[...row.zones,...row.zones]}).withoutDrawing.length,2);
});