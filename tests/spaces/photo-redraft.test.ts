import assert from "node:assert/strict";
import test from "node:test";
import { validatePhotoRedraft } from "../../lib/spaces/photoRedraft";
import type { Assessment, Point } from "../../lib/spaces/options";

const rect=(left:number,top:number,right:number,bottom:number)=>[
  {x:left,y:top},{x:right,y:top},{x:right,y:bottom},{x:left,y:bottom},
];
const drawing:Assessment={status:"reviewed",summary:"No rows drawn",recorded:0,baseline:"unconfirmed",
  zones:[],segment:"Wash",cohort:"active",revision:"test",image:{id:"registered",width:200,height:100,
    metersPerPixel:.5,src:"https://example.com/plan",source:"County outlined aerial",date:"2025-03-01"}};
const view={id:"lead-A",area:"East finishing pad",description:"Canopy end behind the wall",image:Buffer.from("fixture")};
const args={assessment:drawing,views:[view],confirmedParcelOutline:true};
const boundary=rect(4,5,90,90), points=rect(30,40,55,60);
const candidate={view:1,kind:"vacuum",points,accessCheck:"Check the return path while the wash operates.",
  landmarks:[{name:"Wall corner",aerial:"L bend near the apron",ground:"Wall bends by canopy edge"},
    {name:"Canopy tip",aerial:"A short canopy on the east edge",ground:"Last column opposite the wall bend"}]};

test("a zero-row aerial can gain a localized, explicitly unconfirmed conversion area",()=>{
  const [proposal]=validatePhotoRedraft({boundary,candidates:[candidate]},args);
  assert.equal(proposal.lead,view.id);
  assert.equal(proposal.zone.kind,"vacuum");
  assert.equal(proposal.zone.useRight?.status,"unconfirmed");
  assert.equal("stalls" in proposal.zone,false);
});

test("exclude neighboring land, occupied geometry and uncertain evidence",()=>{
  for (const result of [
    {boundary,candidates:[{...candidate,points:rect(80,80,99,99)}]},
    {boundary:rect(0,0,100,100),candidates:[candidate]},
    {boundary,candidates:[{...candidate,landmarks:[candidate.landmarks[0]]}]},
    {boundary,candidates:[{...candidate,landmarks:[candidate.landmarks[0],candidate.landmarks[0]]}]},
  ]) assert.deepEqual(validatePhotoRedraft(result,args),[]);
  const signs=points.map(({x,y}):Point=>[x,y]);
  const result={boundary,candidates:[candidate]};
  assert.deepEqual(validatePhotoRedraft(result,{...args,assessment:{...drawing,zones:[{kind:"clear",label:"Fire lane",points:signs}]}}),[]);
  assert.deepEqual(validatePhotoRedraft(result,{...args,parcelBoundary:[[5,5],[15,5],[15,15],[5,15]]}),[]);
  assert.deepEqual(validatePhotoRedraft(result,{...args,confirmedParcelOutline:false}),[]);
  assert.deepEqual(validatePhotoRedraft(result,{...args,assessment:{...drawing,image:undefined}}),[]);
});

test("ambiguous overlapping proposals do not add the same pavement twice",()=>{
  const second={...view,id:"lead-B",area:"Back apron"};
  assert.deepEqual(validatePhotoRedraft({boundary,candidates:[candidate,{...candidate,view:2}]},{...args,views:[view,second]}),[]);
});
