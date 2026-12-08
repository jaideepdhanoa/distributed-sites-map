import assert from "node:assert/strict";
import test from "node:test";
import { pursuitCandidate } from "../../lib/acquisition/openIntake";

const lead=(sourceStatus:string|null,decision:"pursue"|"hold"|"pass"|null=null)=>({recordKind:"lead" as const,sourceStatus,decision});

test("pursuit default keeps Shortlist Pursuit, Pursuing and Pursue decisions only",()=>{
  assert.equal(pursuitCandidate(lead("Shortlist Pursuit")),true);
  assert.equal(pursuitCandidate(lead("Pursuing")),true);
  assert.equal(pursuitCandidate(lead(" pursuing ")),true);
  assert.equal(pursuitCandidate(lead("Dropped","pursue")),true);
  for (const status of ["Sourced","Shortlist Backup","Backup","Pending clarification","Dropped","LOI Pursuit","Lease Pursuit","Contracted",null]) {
    assert.equal(pursuitCandidate(lead(status)),false,String(status));
  }
  assert.equal(pursuitCandidate(lead("Shortlist Pursuit","pass")),false);
  assert.equal(pursuitCandidate(lead("Pursuing","hold")),false);
  assert.equal(pursuitCandidate({recordKind:"example",sourceStatus:"Pursuing",decision:null}),false);
});
