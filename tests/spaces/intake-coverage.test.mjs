import assert from "node:assert/strict";
import test from "node:test";
import { verifyIntakeCoverage } from "../../scripts/verify-ground-rollout.mjs";

const time="2026-01-02T00:00:00Z";
const tracked={status:"queued",firstSeenAt:time,queuedAt:time,overdue:false};
const active={id:"synthetic-active",kind:"pipeline",cohort:"active",inspectionEligible:true,
  reviewTracking:tracked,viewCoverage:{required:3,recent:0}};
const paused={...active,id:"synthetic-paused",inspectionEligible:false,reviewTracking:null};
const historical={...paused,id:"synthetic-historical",kind:"universe",cohort:"off-market"};

function reader(rows,queue=rows) {
  return async path=>{
    const params=new URL(path,"https://example.invalid").searchParams;
    assert.equal(params.get("verifyReviewCoverage"),"1");
    if (params.get("view")==="portfolio") return Response.json({rows,reviewTrackingAvailable:true,groundReviewsAvailable:true});
    assert.equal(params.get("view"),"browser-queue");
    assert.equal(params.get("scope"),"all");
    return Response.json({totalRecords:queue.length,inventoryFingerprint:"a".repeat(64),nextCursor:null,
      rows:queue.map(({id,kind,inspectionEligible})=>({id,kind,inspectionEligible,state:"waiting"}))});
  };
}

test("paused and Universe entries remain in the audit without requiring new inspections",async()=>{
  await verifyIntakeCoverage(reader([active,paused,historical]));
  await verifyIntakeCoverage(reader([active,{...historical,reviewTracking:tracked}]));
  for (const bad of [{inspectionEligible:undefined},{inspectionEligible:true},{reviewTracking:{}},
    {viewCoverage:null},{browserGroundReview:{status:"inspected",viewCount:0,reviewedAt:time}}]) {
    await assert.rejects(verifyIntakeCoverage(reader([active,{...historical,...bad}])),/Invalid|Incomplete/);
  }
});

test("inspection scope must match every queue identity even if totals are unchanged",async()=>{
  const rows=[active,paused,historical];
  for (const queue of [[active,paused],[active,paused,{...historical,id:"synthetic-unrelated"}],
    [active,paused,{...historical,inspectionEligible:undefined}],
    [{...active,inspectionEligible:false},{...paused,inspectionEligible:true},historical]]) {
    await assert.rejects(verifyIntakeCoverage(reader(rows,queue)),/browser queue differs/);
  }
});

test("an eligible missing receipt waits for registration and still requires valid coverage",async t=>{
  const rows=[{...active,reviewTracking:null},historical];
  const wait=t.mock.method(globalThis,"setTimeout",(resume,delay)=>{
    assert.equal(delay,60_000);
    assert.equal(rows[0].reviewTracking,null);
    rows[0]=active;
    resume();
  });
  await verifyIntakeCoverage(reader(rows));
  assert.equal(wait.mock.callCount(),1);
  await assert.rejects(verifyIntakeCoverage(reader([{...active,reviewTracking:null,viewCoverage:null}])),/angle coverage/);
});
