import test from "node:test";
import assert from "node:assert/strict";
import { groundInventory, screenCoverage } from "../../lib/spaces/screenCoverage";
import type { Assessment } from "../../lib/spaces/options";

const base: Assessment = {status:"reviewed",summary:"",recorded:null,baseline:"unconfirmed",
  segment:"Self-serve wash",cohort:"active",revision:"000000000001",zones:[
    {kind:"vacuum",label:"Front vacuums",points:[[0,0],[5,0],[5,10],[0,10]]},
    {kind:"clear",label:"Exit",points:[[8,0],[12,0],[12,10],[8,10]]}],
  image:{id:"0000000000000001",src:"/aerial",source:"Survey",date:"2026-01-01",width:800,height:800}};

test("aerial-only review locates missed land, independent parking, bays and working wash traffic", () => {
  const result = screenCoverage(base);
  assert.equal(result.basis,"parcel-aerial");
  assert.deepEqual([result.areas,result.areasWithEvidence],[1,0]);
  assert.deepEqual(result.questions.map(q=>q.area),["Front vacuums","Side and rear ground","Independent parking","Wash and detail bays","Entrance and exit"]);
  assert.match(result.questions.at(-1)!.check,/queue/);
});

test("a toolbar link and an unreviewed photo do not satisfy ground coverage", () => {
  const result = screenCoverage(undefined,"Industrial yard",1);
  assert.equal(result.basis,"pending");
  assert.equal(result.areasWithEvidence,0);
  assert.match(result.questions.find(q=>q.area==="Entrance and exit")!.check,/truck turns/);
  assert.ok(result.questions.some(q=>q.area==="Parcel and scale"));
  assert.ok(result.questions.some(q=>q.area==="Filed ground photos"));
});

test("portfolio summary keeps record outcomes and screened areas separate", () => {
  const empty = screenCoverage();
  const pending = {kind:"universe",screenCoverage:empty} as const;
  const aerial = screenCoverage(base);
  const reviewed = {...aerial,basis:"ground-evidence",areasWithEvidence:1} as const;
  const summary = groundInventory([pending,
    {kind:"pipeline",groundFit:{status:"conditional"},screenCoverage:aerial},
    {kind:"pipeline",groundFit:{status:"verified"},screenCoverage:reviewed},
    {kind:"universe",groundFit:{status:"hold"},screenCoverage:{...aerial,basis:"site-plan"}}]);
  assert.deepEqual(summary.records,{pipeline:2,universe:2,supported:1,conditional:1,held:1,awaitingEvidence:1});
  assert.deepEqual(summary.screening,{drawnAreas:3,areasWithEvidence:1,parcelAerialOnly:1,planOnly:1,awaitingPlanOrSource:1});
});
