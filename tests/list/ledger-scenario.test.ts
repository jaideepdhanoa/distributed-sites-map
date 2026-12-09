import assert from "node:assert/strict";
import test from "node:test";
import type { HeadlineFootprint } from "../../lib/charging/calibration";
import { headlineLedger, ledgerHigher, scenarioChanges } from "../../lib/charging/ledgerScenario";
import { fields, keys, type Inputs } from "../../lib/charging/model";
import { screenLedger, type LedgerBasis } from "../../lib/charging/screenLedger";

// Synthetic ledger: every amount is an example, not a site value.
const ledger: LedgerBasis = {mixId:"example", terms:"purchase", condition:"Example court", space:"4 drawn stalls", priceBasis:"Example terms", cashBasis:"No cash", proxy:15,
  inputs:{stalls:4, volume:100, benchmark:2_000_000, referenceYears:10, referenceStalls:40, price:600000, years:20, rate:8, closing:2, unitBuild:40000, upgrade:90000, tax:1,
    postCost:80000, perPost:2, fixed:5000, insurance:2000, ports:2, perCharger:500, cash:0, conversion:0, displaced:0}};
const head = (over: Partial<HeadlineFootprint> = {}): HeadlineFootprint => ({model:"working", ledger, stalls:4, mixId:"example", condition:"Example court", upgrade:90000, higherUpgrade:135000, higherEstimated:true, headline:0, ...over});
const perStall = 2_000_000 / 10 / 40;
const covered = 365 * 24;
// The detailed case at the ledger's own figures, as the calibration builds it.
function seed(): Inputs {
  const v = ledger.inputs, values = Object.fromEntries(keys.map(k => [k, null])) as Inputs["values"];
  Object.assign(values, {stalls:4, ask:v.price, rate:v.rate, closing:v.closing, years:v.years, tax:v.tax, build:4 * v.unitBuild, upgrade:v.upgrade, conversion:0, cash:0, loss:0,
    posts:2, wage:v.postCost / covered, fixed:v.fixed + v.insurance + 2 * v.perCharger, dwell:60 * covered / perStall, ownWeek:24, ownEnd:24, hostWeek:0, hostEnd:0, hostFee:0});
  return {values, evidence:{}, mixId:"example", layout:"Example court", terms:"purchase"} as unknown as Inputs;
}

test("the ledger's own figures reopen as no change", () => {
  const {changes, notApplied, layoutChanged} = scenarioChanges(head(), seed(), seed());
  assert.deepEqual(changes, {});
  assert.deepEqual(notApplied, []);
  assert.equal(layoutChanged, false);
});

test("a saved detailed-case scenario drives the same ledger rows", () => {
  const saved = seed();
  saved.values.ask = 540000; saved.values.upgrade = 135000; saved.values.wage = saved.values.wage! * 1.1; saved.values.dwell = 150; saved.values.hostFee = 5;
  const {changes, notApplied} = scenarioChanges(head(), saved, seed());
  assert.equal(changes.price, 540000);
  assert.equal(changes.upgrade, 135000);
  assert.ok(Math.abs(changes.postCost! - 88000) < 1e-6);
  assert.ok(Math.abs(changes.volume! - 60 * covered / 150 / perStall * 100) < 1e-9);
  assert.deepEqual(notApplied, [fields.hostFee.label]);
  assert.ok(screenLedger(ledger, changes).perCharge! > 0);
});

test("a shorter stall visit cannot exceed the calibrated volume and a stall change follows its posts", () => {
  const saved = seed();
  saved.values.dwell = 30; saved.values.stalls = 6; saved.values.posts = 3; saved.values.build = 6 * 40000; saved.values.fixed = 5000 + 2000 + 3 * 500;
  const {changes} = scenarioChanges(head(), saved, seed());
  assert.equal(changes.volume, undefined);
  assert.equal(changes.stalls, 6);
  assert.equal(changes.perPost, undefined);
  assert.equal(changes.unitBuild, undefined);
  assert.equal(changes.fixed, undefined);
});

test("the higher allowance is estimated unless it was filed or planned", () => {
  assert.deepEqual(ledgerHigher(head()), {higherUtility:undefined, label:"+50% estimate"});
  assert.deepEqual(ledgerHigher(head({higherEstimated:false})), {higherUtility:135000, label:"Filed allowance"});
  assert.deepEqual(ledgerHigher(head({model:"utility", higherUpgrade:150000})), {higherUtility:150000, label:"Higher planning estimate"});
});

test("the headline ledger opens at the utility allowance that priced the headline", () => {
  assert.equal(headlineLedger(head()), ledger);
  const central = headlineLedger(head({upgrade:1_000_000}));
  assert.equal(central.inputs.upgrade, 1_000_000);
  assert.equal(ledger.inputs.upgrade, 90000);
  assert.equal(screenLedger(central).perCharge, screenLedger(ledger, {upgrade:1_000_000}).perCharge);
  // A scenario at that allowance is no change from the headline.
  const saved = seed(); saved.values.upgrade = 1_000_000;
  assert.deepEqual(scenarioChanges(head({upgrade:1_000_000}), saved, seed()).changes, {});
});
