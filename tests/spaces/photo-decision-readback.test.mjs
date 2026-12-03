import assert from "node:assert/strict";
import test from "node:test";
import { verifyPhotoDecisionProjection } from "../../scripts/verify-ground-rollout.mjs";

function views() {
  const constraint = {area:"South aisle",effect:"constraint",nextCheck:"Measure the bay exit.",
    sourceUrl:"https://example.com/photo",date:"2025-02-12",anchored:true,landmark:"Brick entry pier"};
  const lead = {...constraint, area:"Rear pad",effect:"candidate",anchored:false,landmark:undefined,
    nextCheck:"Locate this pad on the parcel plan."};
  const groundFit = {low:2,high:3,status:"conditional",checks:[constraint.nextCheck]};
  const drawn = {id:"A",photoChecks:[constraint],groundFit};
  const unlocated = {id:"B",photoChecks:[lead]};
  const map = {sites:[{id:"A",photoChecks:[constraint],assessed:{stalls:2,maximum:3}}],reviewsAvailable:true};
  const charging = {photoChecks:[constraint],groundFit};
  const details = new Map([["A",{photoChecks:[constraint],assessment:{row:{photoChecks:[constraint]}}}],
    ["B",{photoChecks:[lead],assessment:null}]]);
  const get = async path => {
    if (path === "/api/data/space-options?view=map") return map;
    if (path === "/api/data/deals") return {features:[{properties:{deal_id:"A",chargingSpace:charging}}]};
    return details.get(new URL(path,"https://example.com").searchParams.get("site"));
  };
  return {get,rows:[drawn,unlocated],details,map,charging};
}

test("signed-in readback exercises a shared-aisle constraint and an unlocated opportunity", async () => {
  const {get,rows} = views();
  assert.equal(await verifyPhotoDecisionProjection(get,rows),2);
});

test("readback catches a dropped field question or a charging case that still prices a blocked stall", async () => {
  const {get,rows,details,charging} = views();
  const original = details.get("B").photoChecks;
  details.get("B").photoChecks = [];
  await assert.rejects(verifyPhotoDecisionProjection(get,rows),/checks differ/);
  details.get("B").photoChecks = original;
  charging.groundFit = {...charging.groundFit,low:3};
  await assert.rejects(verifyPhotoDecisionProjection(get,rows),/stall counts differ/);
});

test("a portfolio without a reviewed lead does not invent a projection or request downstream data", async () => {
  const read = () => { throw Error("Unexpected downstream request"); };
  assert.equal(await verifyPhotoDecisionProjection(read,[{id:"B",photoChecks:[]}]),0);
});
