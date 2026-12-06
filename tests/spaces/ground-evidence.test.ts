import assert from "node:assert/strict";
import test from "node:test";
import { assessedCases, areaCounts } from "../../lib/spaces/assessedMix";
import { groundApproachId, groundFootprintId, groundRouteIds, hasGroundCoverage, groundObservationSchema, reconcileGroundEvidence, type GroundObservation } from "../../lib/spaces/groundEvidence";
import { sketchCase, type ParcelCase } from "../../lib/spaces/parcelLayout";
import type { Assessment, Zone } from "../../lib/spaces/options";
import { caseWithSpaceEvidence, pricingFitReview } from "../../lib/charging/fitEvidence";
import type { Inputs } from "../../lib/charging/model";
import type { DealProps } from "../../lib/types";

const image = {id:"1111111111111111",src:"",source:"Synthetic site plan",date:"2026-01-01",width:200,height:200,metersPerPixel:0.3048};
const west:Zone = {id:"west",kind:"parking",label:"West parking",points:[[10,10],[40,10],[40,40],[10,40]]};
const revision = "111111111111";
const note = (overrides:Partial<GroundObservation> = {}): GroundObservation => ({
  id:"measure",area:west.label,areaId:west.id,revision,frame:image.id,source:{kind:"field-measurement",reference:"Synthetic measurement",date:"2026-01-01",permission:"permitted"},
  finding:"supports",detail:"Measured the outlined parking area.",...overrides,
});
const evidence = (observations:GroundObservation[], zones:Zone[] = [west]):Assessment => ({
  reviewedOn:"2026-01-01",status:"reviewed",summary:"Fixture",recorded:null,baseline:"unconfirmed",segment:"Wash",cohort:"active",
  revision,image,zones,groundEvidence:{observations},
});
const release = note({id:"release",source:{kind:"lease",date:"2026-01-02",reference:"Synthetic signed agreement",permission:"permitted"},
  access:"confirmed",control:"confirmed",operations:"released",period:"all-hours"});
const row = {area:west.label,edge:0,angle:90 as const,count:4};
const drawn:ParcelCase = {name:"West",condition:"Synthetic parking",rows:[row]};
const count = (c:ParcelCase) => c.rows.reduce((n,r) => n + r.count, 0);

test("a drawing, a measured count, access and operating release each establish a separate fact", () => {
  assert.ok(sketchCase(drawn,[west],image));
  const photo = note({id:"photo",stalls:[4,4],source:{kind:"street-view",reference:"Map link",date:"2026-01-02",permission:"reference-only"}});
  assert.equal(reconcileGroundEvidence(evidence([photo,release]),[west],[drawn])?.summary.low,0);
  const measured = note({stalls:[4,4]});
  assert.deepEqual(reconcileGroundEvidence(evidence([measured,release]),[west],[drawn])?.summary,{status:"verified",low:4,high:4,checks:[]});
  const weekend = {...release,period:"weekends"};
  assert.equal(reconcileGroundEvidence(evidence([measured,weekend]),[west],[drawn])?.cases[0].status,"conditional");
});

test("shared-aisle approval is scoped to the actual approach and operating period", () => {
  const c = {...drawn,system:true,rows:[{...row,sharedAisle:true}]};
  const measured = note({stalls:[4,4]});
  const proof = {...release,id:"aisle",approach:groundApproachId(west,1)};
  assert.equal(reconcileGroundEvidence(evidence([measured,release,proof]),[west],[c])?.summary.low,0);
  assert.equal(reconcileGroundEvidence(evidence([measured,release,{...proof,approach:groundApproachId(west,0)}]),[west],[c])?.summary.low,4);
});

test("overlapping alternatives never add; measured area cap also covers facing rows", () => {
  const duplicate:Zone = {...west,id:"copy",label:"Same parking described twice"};
  const a = evidence([note({stalls:[0,3]})],[west,duplicate]);
  const computed = assessedCases(a.zones,image,a);
  assert.ok(computed.length);
  for (const c of computed) {
    assert.ok((areaCounts(c.rows).find(p => p.area === west.label)?.stalls ?? 0) <= 3);
    assert.ok(sketchCase(c,a.zones,image));
  }
  const alternative = {...drawn,rows:[{...row,area:duplicate.label}]};
  const summary = reconcileGroundEvidence(evidence([note({stalls:[4,4]}),release],[west,duplicate]),[west,duplicate],[drawn,alternative])!.summary;
  assert.deepEqual([summary.low,summary.high],[4,4]);
});

test("unlocated ground, changed registration and conflicting evidence cannot certify extra stalls", () => {
  const missed = note({id:"rear",area:"Possible rear pad",areaId:undefined,revision:"unassessed",frame:undefined,finding:"candidate",stalls:[8,8]});
  assert.ok(groundObservationSchema.safeParse(missed).success);
  assert.ok(!groundObservationSchema.safeParse({...missed,finding:"supports"}).success);
  const unresolved = reconcileGroundEvidence(evidence([missed]),[west],[drawn])!.summary;
  assert.deepEqual([unresolved.low,unresolved.high],[0,4]);
  assert.match(unresolved.checks.join(" "),/trace this candidate/);
  const resized:Zone = {...west,points:[[10,10],[45,10],[45,40],[10,40]]};
  assert.equal(reconcileGroundEvidence(evidence([note({stalls:[4,4]}),release]),[resized],[drawn])!.summary.low,0);
  const contradictory = evidence([note({stalls:[4,4]}),note({id:"second",stalls:[1,2]}),release]);
  assert.equal(reconcileGroundEvidence(contradictory,[west],[drawn])!.summary.status,"hold");
  const retired = evidence([note({stalls:[4,4]}),note({id:"second",stalls:[5,5],supersedes:["measure"]}),release]);
  assert.equal(reconcileGroundEvidence(retired,[west],[drawn])!.summary.status,"verified");
});

test("blocked space cannot appear in a different case; a different physical pocket survives", () => {
  const east:Zone = {...west,id:"east",label:"East parking",points:[[60,60],[90,60],[90,90],[60,90]]};
  const assessment = evidence([note({id:"gate",finding:"obstruction",detail:"Permanent fence."})],[west,east]);
  const cases = assessedCases(assessment.zones,image,assessment);
  assert.ok(cases.length && cases.every(c => !c.rows.some(r => r.area === west.label)));
  const result = reconcileGroundEvidence(assessment,assessment.zones,cases)!.summary;
  assert.equal(result.high,Math.max(...cases.map(count)));
  assert.ok(result.high > 0);
});

test("a verified selection requires the same drawing and count; conditional highs cannot set a site price", () => {
  const verified = {status:"verified" as const,low:4,high:4,checks:[]};
  const conditional = {status:"conditional" as const,low:4,high:7,checks:["Confirm shared access."]};
  const deal = {chargingSpace:{groundFit:conditional,layouts:[
    {mixId:"supported",stalls:4,groundFit:verified},{mixId:"upper",stalls:7,groundFit:conditional},
  ]}} as unknown as DealProps;
  const selected = (mixId:string,stalls:number) => ({mixId,values:{stalls},evidence:{stalls:{status:"verified",date:"2026-01-02",source:"Old plan"}}}) as unknown as Inputs;
  assert.equal(caseWithSpaceEvidence(deal,selected("supported",4)).values.stalls,4);
  assert.equal(caseWithSpaceEvidence(deal,selected("upper",7)).values.stalls,null);
  assert.equal(caseWithSpaceEvidence(deal,selected("other",4)).values.stalls,null);
});

test("navigation references cannot change geometry, supersede a field check or certify stalls", () => {
  const nav = note({id:"map",finding:"obstruction",source:{kind:"other",reference:"https://maps.app.goo.gl/example",date:"2026-01-03",permission:"reference-only"}});
  assert.equal(reconcileGroundEvidence(evidence([nav]),[west],[drawn]),undefined);
  assert.ok(!groundObservationSchema.safeParse({...nav,source:{...nav.source,permission:"permitted",permissionBasis:"A link was provided."}}).success);
  const field = note({stalls:[4,4]});
  const link = {...field,id:"copy",finding:"obstruction" as const,supersedes:[field.id],source:{...field.source,permission:"reference-only" as const}};
  assert.equal(reconcileGroundEvidence(evidence([field,link,release]),[west],[drawn])?.summary.low,4);
});

test("a licensed panorama can document a visible area without certifying a stall or a property right", () => {
  const source:GroundObservation["source"] = {kind:"street-view",reference:"https://www.google.com/maps/@?api=1&map_action=pano&pano=example",
    date:"2026-03",permission:"permitted",permissionBasis:"Project imagery agreement"};
  const view = note({source, finding:"candidate",detail:"The photographed frontage includes the marked outside bay."});
  assert.ok(groundObservationSchema.safeParse(view).success);
  assert.equal(hasGroundCoverage(evidence([view]),west),true);
  assert.equal(reconcileGroundEvidence(evidence([view]),[west],[drawn]),undefined);
  assert.equal(groundObservationSchema.safeParse({...view,control:"confirmed"}).success,false);
  assert.equal(groundObservationSchema.safeParse({...view,stalls:[4,4]}).success,false);
  assert.equal(groundObservationSchema.safeParse({...view,source:{...source,permissionBasis:undefined}}).success,false);
  assert.equal(groundObservationSchema.safeParse({...view,source:{...source,reference:"Reference pending"}}).success,false);
});

test("two distinct parking areas can share an expressly identified approach", () => {
  const westA:Zone = {...west,approaches:[{edge:0,id:"delivery-aisle"}]};
  const east:Zone = {...west,id:"east",label:"East",approaches:[{edge:1,id:"delivery-aisle"}],points:[[60,10],[90,10],[90,40],[60,40]]};
  const third:Zone = {...west,id:"other",label:"Third",points:[[60,60],[90,60],[90,90],[60,90]]};
  const zones = [westA,east,third];
  const block = note({id:"lock",finding:"obstruction",approach:groundApproachId(westA,0),access:"blocked"});
  const assessment = evidence([block], zones);
  const separate = (zone:Zone,edge:number,sharedAisle=true):ParcelCase => ({...drawn,rows:[{...row,area:zone.label,edge,sharedAisle}]});
  const cases = [separate(westA,0),separate(east,1),separate(third,0),separate(east,0),separate(east,1,false)];
  const result = reconcileGroundEvidence(assessment,zones,cases)!;
  assert.deepEqual(result.cases.map(f => f.high),[0,0,4,4,4]);
  assert.ok(assessedCases(zones,image,assessment).every(c => !c.rows.some(r =>
    r.sharedAisle && ((r.area === westA.label && r.edge === 0) || (r.area === east.label && r.edge === 1)))));
});

test("an intact geometry remains usable after unrelated source changes; a moved blocker or cap cannot follow it", () => {
  const a = evidence([]);
  const footprint = groundFootprintId(a,west);
  const same = {...a,revision:"222222222222",groundEvidence:{observations:[note({stalls:[4,4],footprint}),{...release,footprint}]}};
  assert.equal(reconcileGroundEvidence(same,[west],[drawn])?.summary.low,4);
  const aged = evidence([note({stalls:[1,1],footprint}),note({id:"wall",finding:"obstruction",footprint})]);
  const moved:Zone = {...west,points:[[11,11],[41,11],[41,41],[11,41]]};
  const rerun = assessedCases([moved],image,aged);
  assert.ok(rerun.some(c => count(c) > 1));
  assert.equal(reconcileGroundEvidence(aged,[moved],rerun)?.summary.openArea,true);
});

test("retained vacuum operation and visual obstruction leave a conditional conversion", () => {
  const vacuum:Zone = {...west,kind:"vacuum"};
  const assessment = evidence([note({id:"retained",operations:"retained",source:{...release.source},detail:"Busy vacuums, obtain a displacement case."})],[vacuum]);
  assessment.groundReview = {photos:[],findings:[{area:vacuum.label,effect:"obstruction",observation:"Vehicles parked in turnaround.",photo:"example"}]} as Assessment["groundReview"];
  const cases = assessedCases([vacuum],image,assessment);
  assert.ok(cases.length);
  const result = reconcileGroundEvidence(assessment,[vacuum],cases)!;
  assert.equal(result.summary.status,"conditional");
  assert.ok(result.summary.high > 0 && result.summary.low === 0);
  assert.match(result.summary.checks.join(" "),/displacement/i);
});

test("an explicitly released operating period is distinguished from full-day coverage", () => {
  const measured = note({stalls:[4,4]});
  const released = {...release,period:"overnight"};
  const result = reconcileGroundEvidence(evidence([measured,released]),[west],[{...drawn,period:"overnight"}])!.cases[0];
  assert.equal(result.windowLow,4);
  assert.equal(result.period,"overnight");
  assert.equal(result.status,"conditional");
  assert.equal(result.low,0);
});

test("historical whole-site disposition requires compatible upper bounds and no unresolved pocket", () => {
  const deal = (high:number,openArea=false) => ({chargingSpace:{groundFit:{status:"hold",low:0,high,checks:[],openArea}},opportunityReview:{primary:{route:"Operating acquisition"}}}) as unknown as DealProps;
  const selected = {allOptionsReviewed:true,siteMaximumStalls:0,terms:"purchase",values:{stalls:0},evidence:{stalls:{status:"verified",date:"2026-01-02",source:"Measured every pocket."}}} as unknown as Inputs;
  assert.equal(pricingFitReview(deal(0),selected)?.status,"insufficient");
  assert.equal(pricingFitReview(deal(0,true),selected)?.status,"unmeasured");
  assert.equal(pricingFitReview(deal(4),selected)?.status,"unmeasured");
});

test("dated user observations can connect two previously unregistered edges and hold conflicting memberships", () => {
  const east:Zone = {...west,id:"east",label:"East",points:[[60,10],[90,10],[90,40],[60,40]]};
  const zones = [west,east];
  const route = "North service drive";
  const binding = (zone:Zone, edge:number, id:string) => note({id,area:zone.label,areaId:zone.id,edge,approach:route,
    source:{kind:"site-plan",date:"2026-01-02",reference:"Filed circulation plan",permission:"permitted"}});
  const westBind = binding(west,0,"west-route");
  const eastBind = binding(east,1,"east-route");
  const gate = {...release,id:"gate",area:west.label,areaId:west.id,edge:0,approach:route,access:"blocked" as const};
  const assessed = evidence([westBind,eastBind,gate],zones);
  assert.deepEqual(groundRouteIds(assessed,east,1),[route]);
  const eastCase = {...drawn,rows:[{...row,area:east.label,edge:1,sharedAisle:true}]};
  assert.equal(reconcileGroundEvidence(assessed,zones,[eastCase])!.summary.high,0);
  const alternate = {...eastCase,rows:[{...eastCase.rows[0],edge:2}]};
  assert.equal(reconcileGroundEvidence(assessed,zones,[alternate])!.summary.high,4);
  const rights = {...release,id:"east-release",area:east.label,areaId:east.id};
  const measured = note({id:"east-measure",area:east.label,areaId:east.id,stalls:[4,4]});
  const approval = {...gate,access:"confirmed" as const};
  const alternativeName = {...eastBind,id:"second-name",approach:"Rear service drive",source:{...eastBind.source,reference:"Second plan"}};
  const conflict = evidence([westBind,eastBind,rights,measured,approval,alternativeName],zones);
  assert.equal(reconcileGroundEvidence(conflict,zones,[eastCase])!.summary.low,0);
  const unqualifiedBinding = {...eastBind,source:{kind:"site-photo" as const,reference:"Photo",date:"2026-01-02",permission:"permitted" as const,permissionBasis:"Team-owned"}};
  assert.deepEqual(groundRouteIds(evidence([unqualifiedBinding],zones),east,1),[groundApproachId(east,1)]);
});

test("ground coverage needs a dated permitted observation tied to one area", () => {
  assert.equal(hasGroundCoverage(evidence([release]),west),false);
  assert.equal(hasGroundCoverage(evidence([note({source:{...release.source,kind:"site-plan"}})]),west),false);
  assert.equal(hasGroundCoverage(evidence([note({frame:"2222222222222222"})]),west),false);
  assert.equal(hasGroundCoverage(evidence([note()]),west),true);
  const a = evidence([]);
  const path = "/api/data/photos/11111111111111111111.jpg";
  const photo = {src:path,role:"street_level",source:"site_visit",permission:"team_owned",date:"2026-01-03"} as const;
  const finding = {area:west.label,effect:"obstruction",observation:"Vehicles parked across the lower apron.",photo:path} as const;
  a.groundReview = {photos:[photo],findings:[finding]} as Assessment["groundReview"];
  assert.equal(hasGroundCoverage(a,west),true);
  assert.equal(hasGroundCoverage({...a,groundReview:{...a.groundReview!,photos:[{...a.groundReview!.photos[0],date:""}]}},west),false);
  assert.equal(hasGroundCoverage({...a,groundReview:{...a.groundReview!,findings:[{...finding,effect:"unlocated"}]}},west),false);
});
