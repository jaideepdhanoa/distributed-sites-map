import assert from "node:assert/strict";
import test from "node:test";
import type { Inputs } from "../../lib/selection/screen";
import type { SiteProps } from "../../lib/types";
import type { Assessment } from "../../lib/spaces/options";
import { inventorySpaceSites, mergeSpaceAssessment, type SpaceSite } from "../../lib/spaces/spacePortfolio";
import { promotedAssessment } from "../../lib/spaces/spacePromotion";
import { eligibleInspectionSite } from "../../lib/spaces/inspectionScope";
import { nextGroundJobs } from "../../lib/spaces/groundQueue";

const id = "PIPE-PHX-9100", universe = "PHX-U9100";
function site(site_id:string, rest:Partial<SiteProps> = {}) {
  return {geometry:null,properties:{site_id,city:"PHX",name:"Test site",...rest} as SiteProps};
}
const filed:Assessment = {status:"reviewed",summary:"Filed",recorded:3,baseline:"recorded",zones:[],
  segment:"Example",cohort:"active",revision:"f".repeat(12),
  image:{src:"/api/data/photos/"+"a".repeat(20)+".jpg",kind:"site-plan",id:"b".repeat(16),source:"Test",width:800,height:600,date:""}};
const entry:SpaceSite = {id,kind:"pipeline",city:"PHX",name:"Test",cohort:"active",stage:"Review",mapped:false,linkedSiteIds:[]};
const reviewedOn="2026-01-01";

test("inventory keeps distinct offers, unmapped records, and both durable site ids; rejects land and quarantine", () => {
  const deals=[{properties:{deal_id:id, kind:"pipeline",city:"PHX",universe_id:universe,stage:"Review"}},
    {properties:{deal_id:"LAND-PHX-9101",kind:"land"}},
    {properties:{deal_id:"PIPE-PHX-9107",kind:"pipeline",land_only:true}},
    {properties:{deal_id:"PIPE-PHX-9108",kind:"pipeline"}}];
  const inventory=inventorySpaceSites(deals,[site(universe,{linked_deal_id:id}),site("WB-PHX-9102"),site("PHX-U9103",{land_only:true}),
    site("PHX-U9104",{quarantine:true}),site("PHX-U9105",{linked_deal_ids:["PIPE-PHX-0006"]})],
    [["PIPE-PHX-9106",filed],["PHX-U9103",filed],["PHX-U9104",filed],["PHX-U9105",filed],["PIPE-PHX-9107",filed],["PIPE-PHX-9108",filed]],
    {"PIPE-PHX-9108":{land:true} as Inputs});
  assert.deepEqual(inventory.map(s=>s.id).sort(),[id,universe,"WB-PHX-9102","PIPE-PHX-9106"].sort());
  assert.deepEqual(inventory.find(s=>s.id === universe)?.linkedSiteIds,[id]);
  assert.deepEqual(inventory.find(s=>s.id === id)?.linkedSiteIds,[universe]);
  assert.equal(inventory.find(s=>s.id === universe)?.city,"PHX");
  assert.equal(inventory.find(s=>s.id === "WB-PHX-9102")?.cohort,"off-market");
});

test("a signed-in empty record and failed model inference never invent geometry", () => {
  assert.equal(mergeSpaceAssessment(entry,null,null,[]),null);
  const older={row:filed,reviewedOn};
  assert.deepEqual(mergeSpaceAssessment(entry,older,null,[]),older);
});

test("ground review preserves the filed frame, dimensions, case count and human footprint", () => {
  const points:[[number,number],[number,number],[number,number]]=[[0,0],[10,0],[0,10]];
  const existing={row:{...filed,zones:[{kind:"bay" as const,label:"West",points}]},reviewedOn};
  const draft={row:{...filed,revision:"e".repeat(12),recorded:99,groundReview:{photos:[],findings:[]},
    zones:[{kind:"bay" as const,label:"West",points:points.slice().reverse()}, {kind:"pad" as const,label:"East",points}]},reviewedOn};
  const result=mergeSpaceAssessment(entry,existing,draft,[])!;
  assert.equal(result.row.revision,filed.revision);
  assert.equal(result.row.recorded,3);
  assert.deepEqual(result.row.zones[0],existing.row.zones[0]);
  assert.equal(result.row.zones[1].label,"East");
  const moved={...draft,row:{...draft.row,image:{...filed.image!,id:"c".repeat(16)}}};
  assert.deepEqual(mergeSpaceAssessment(entry,existing,moved,[]),existing);
});

test("queue prioritizes ground sources, rotates past failed jobs, handles removals", () => {
  const jobs=[{id:"B",ground:false},{id:"C",ground:true},{id:"A",ground:true}];
  const first=nextGroundJobs(jobs,null,2);
  assert.deepEqual(first.map(item=>item.job.id),["A","C"]);
  assert.deepEqual(nextGroundJobs(jobs,first[1].cursor,2).map(item=>item.job.id),["B","A"]);
  assert.deepEqual(nextGroundJobs(jobs.filter(item=>item.id!=="C"),"0:C",1).map(item=>item.job.id),["B"]);
});

test("same-parcel promotion retains physical geometry and permitted input metadata, while use rights stay offer-specific", () => {
  const ground = {role:"site_visit",view_url:"/api/data/photos/"+"c".repeat(20)+".jpg"};
  const deals = [{properties:{deal_id:id,kind:"pipeline",city:"PHX",universe_id:universe,stage:"Active",address:"100 Sample Avenue",
    apn:"12-345-067",parcel_match:"parcel number"}}];
  const peer=site(universe,{linked_deal_id:id,apn:"12345067",parcel_match:"parcel number",photos:[ground],
    service_area_class:"inside",business_type:"Car Wash"});
  const rows=inventorySpaceSites(deals,[peer],[]);
  const active=rows.find(s=>s.id===id)!;
  assert.deepEqual(rows.filter(eligibleInspectionSite).map(s=>s.id),[id]);
  const parked=inventorySpaceSites(deals,[peer],[],{},new Set(),{[id]:{primary:{disposition:"Service diligence"}}});
  assert.deepEqual(parked.filter(eligibleInspectionSite),[]);
  assert.equal(parked.find(s=>s.id===id)?.inheritedFrom,universe);
  assert.equal(active.inheritedFrom,universe);
  assert.equal(active.physicalSiteId,universe);
  assert.equal(active.serviceArea,"inside");
  assert.deepEqual(active.source?.photos,[ground]);
  const points:[[number,number],[number,number],[number,number]]=[[0,0],[10,0],[0,10]];
  const plan={row:{...filed,zones:[{kind:"bay" as const,label:"Wash",points,useRight:{status:"documented" as const,detail:"Prior operator"}}]},reviewedOn};
  const moved=promotedAssessment(active,null,plan);
  assert.deepEqual(moved.assessment?.row.zones[0].points,points);
  assert.equal(moved.assessment?.row.zones[0].useRight,undefined);
  assert.equal(moved.assessment?.row.recorded,null);
  assert.equal(moved.assessment?.row.revision,filed.revision);
  const changed={...plan,row:{...plan.row,image:{...filed.image!,id:"d".repeat(16)}}};
  assert.deepEqual(promotedAssessment(active,changed,plan).assessment,changed);
  assert.match(promotedAssessment(active,changed,plan).check || "",/different aerial/);
  const mismatch=inventorySpaceSites(deals,[site(universe,{linked_deal_id:id,apn:"999",parcel_match:"parcel number",photos:[ground]})],[]);
  assert.ok(mismatch.find(s=>s.id===id)?.linkCheck);
  assert.equal(mismatch.find(s=>s.id===id)?.inheritedFrom,undefined);
  assert.equal(mismatch.find(s=>s.id===id)?.source?.photos,undefined);
});

test("retains an active private selection record before its first location, aerial or field note", () => {
  const data={stage:"Desk research",land:false,operating:true,segment:"Car Wash"} as Inputs;
  const only=inventorySpaceSites([],[],[],{[id]:data,"PIPE-PHX-9101":{...data,land:true}});
  assert.deepEqual(only.map(s=>s.id),[id]);
  assert.equal(only[0].mapped,false);
  assert.equal(only[0].operating,"operating");
  assert.equal(only[0].source,undefined);
});
