import assert from "node:assert/strict";
import test from "node:test";
import { mapChargingRangeMatches } from "../../scripts/map-charging-range.cjs";
import { automaticScreeningMatches, verifyPhotoDecisionProjection } from "../../scripts/verify-ground-rollout.mjs";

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

test("readback compares every mapped finding and affected count beyond the site-detail sample", async () => {
  const {get,rows,map,charging} = views();
  const ground = {...rows[0],id:"C"};
  map.sites.push({...map.sites[0],id:"C"});
  const deals = async path => path === "/api/data/deals" ? {features:[
    {properties:{deal_id:"A",chargingSpace:charging}}, {properties:{deal_id:"C",chargingSpace:charging}},
  ]} : get(path);
  assert.equal(await verifyPhotoDecisionProjection(deals,[...rows,ground]),2);
  const mapRow = map.sites.at(-1);
  mapRow.photoChecks = [];
  await assert.rejects(verifyPhotoDecisionProjection(deals,[...rows,ground]),/checks differ/);
  mapRow.photoChecks = ground.photoChecks;
  mapRow.assessed = {stalls:3,maximum:3};
  await assert.rejects(verifyPhotoDecisionProjection(deals,[...rows,ground]),/stall counts differ/);
  // A retired finding on any previously affected surface must also disappear.
  await assert.rejects(verifyPhotoDecisionProjection(deals,[...rows,{...ground,photoChecks:[]}]),/checks differ/);
});

test("a portfolio without a reviewed lead does not invent a projection or request downstream data", async () => {
  const read = () => { throw Error("Unexpected downstream request"); };
  assert.equal(await verifyPhotoDecisionProjection(read,[{id:"B",photoChecks:[]}]),0);
});

test("charging preserves the exact browser attribution, route and eligibility of a private finding", async () => {
  const {get,rows,charging}=views();
  const check=rows[0].photoChecks[0];
  Object.assign(check,{browserViewKey:"a".repeat(64),route:"example-aisle",referenceOnly:true});
  charging.photoChecks=[{...check,referenceOnly:false}];
  await assert.rejects(verifyPhotoDecisionProjection(get,rows),/checks differ/);
  charging.photoChecks=[{...check,route:"another-aisle"}];
  await assert.rejects(verifyPhotoDecisionProjection(get,rows),/checks differ/);
});

test("provider discovery, unreviewed records and useful image observations have separate denominators", () => {
  const counts = {records:9, reviewed:3, withFindings:1, noSource:1, waiting:3, unavailable:1, unconfigured:1, sampleReviewedId:"A"};
  assert.ok(automaticScreeningMatches(counts));
  assert.equal(automaticScreeningMatches({...counts, withFindings:4}),false);
  assert.equal(automaticScreeningMatches({...counts, noSource:0}),false);
  assert.equal(automaticScreeningMatches({...counts, reviewed:4}),false);
  assert.equal(automaticScreeningMatches({...counts,sampleReviewedId:null}),false);
  assert.ok(automaticScreeningMatches({...counts,reviewed:0,withFindings:0,waiting:6,sampleReviewedId:null}));
});

test("the drawn maximum, supported stalls and conditional ceiling reconcile independently", () => {
  const layouts = [4, 8].map(stalls => ({system:true, stalls, parts:[{area:"Example court",stalls}]}));
  const groundFit = {status:"conditional",low:2,high:6,checks:["Confirm the shared exit."]};
  const fit = {count:2,layouts,groundFit,photoChecks:[{effect:"constraint"}]};
  const map = {stalls:2,maximum:6,drawnMaximum:8,combinations:2};
  assert.ok(mapChargingRangeMatches(map,fit,{groundFit}));
  for (const change of [{stalls:4},{maximum:8},{drawnMaximum:6},{combinations:1}])
    assert.equal(mapChargingRangeMatches({...map,...change},fit,{groundFit}),false);
  assert.equal(mapChargingRangeMatches(map,fit,{groundFit:{...groundFit,high:8}}),false);
  assert.equal(mapChargingRangeMatches(map,{...fit,layouts:[layouts[0],{...layouts[1],stalls:7}]},{groundFit}),false);

  const pending = {count:null,layouts,photoChecks:[{effect:"constraint"}]};
  const unselected = {...map,stalls:0,maximum:8};
  assert.ok(mapChargingRangeMatches(unselected,pending,{}));
  assert.equal(mapChargingRangeMatches({...unselected,stalls:4},pending,{}),false);
  assert.ok(mapChargingRangeMatches({...unselected,stalls:4},{count:4,layouts},{}));
});
