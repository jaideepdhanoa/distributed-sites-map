import assert from "node:assert/strict";
import test from "node:test";
import { decisionLayoutsFrom, headlineDecision } from "../../lib/charging/decisionLayouts";
import { pipelineCost } from "../../lib/charging/pipelineCost";
import { headlineFootprint, workingLayoutFootprint } from "../../lib/charging/calibration";
import type { ChargingSummary } from "../../lib/charging/summary";
import type { VisitAnalysis } from "../../lib/spaces/visitAnalysis";
import type { WorkingLayout } from "../../lib/charging/workingLayout";

const working = {
  mixId: "saved-8", stalls: 8, status: "priced", baseCost: 22.18, higherCost: 23.69,
  higherEstimated: false, condition: "Saved 8-stall case", drawingAvailable: true, reason: "",
  support: "conditional", supportedStalls: 0, benchmark: 20.03, parts: [], layoutRevision: "a",
  order: 1, price: 1, baseUtility: 1, higherUtility: 2, retainedCash: 0, conversionCost: 0, annualDisplaced: 0,
  asOf: "2026-12-01", source: "https://example.com/review",
  ledger: { inputs: { stalls: 8, upgrade: 1 }, proxy: 20 },
} as WorkingLayout;

const analysis = {
  cases: [
    { id: "study:first", title: "Ten stall test", test: "Verify the west approach", drawing: { rows: [{ count: 10 }] }, ledger: { inputs: { stalls: 10, upgrade: 1000 }, proxy: 20 }, high: 1500 },
    { id: "study:smaller", title: "Nine stall fallback", test: "Keep the fallback aisle", drawing: { rows: [{ count: 9 }] }, ledger: { inputs: { stalls: 9, upgrade: 1000 }, proxy: 20 }, high: 1500 },
  ],
  fieldTest: {
    first: { id: "study:first", stalls: 10, base: 18.66, high: 19.87 },
    smaller: { id: "study:smaller", stalls: 9, base: 20.34, high: 21.68 },
  },
} as unknown as VisitAnalysis;

test("the preferred field-test layout supplies the headline while the saved pair stays labeled", () => {
  const layouts = decisionLayoutsFrom(analysis, working);
  assert.equal(headlineDecision(layouts)?.stalls, 10);
  assert.equal(layouts?.fallback?.base, 20.34);
  assert.equal(layouts?.saved?.base, 22.18);
  const charging = { workingLayout: working, decisionLayouts: layouts, result: { siteCost: 9 } } as ChargingSummary;
  assert.equal(pipelineCost(charging).amount, 18.66);
  assert.match(pipelineCost(charging).basis, /Preferred layout/);
  assert.equal(pipelineCost({ workingLayout: working, result: { siteCost: 9 } } as ChargingSummary).amount, 22.18);
  const head = headlineFootprint(charging);
  assert.equal(head?.stalls, 10);
  assert.equal(head?.higherUpgrade, 1500);
  assert.notEqual(head?.higherUpgrade, head?.upgrade);
  const filed = workingLayoutFootprint(working);
  assert.equal(filed?.headline, 22.18);
  assert.equal(filed?.mixId, "saved-8");
  assert.notEqual(filed?.headline, head?.headline);
});

test("an unpriced filed layout has no cost footprint, even when another layout is priced", () => {
  const unpriced = { ...working, mixId: "saved-4", stalls: 4, status: "needs-review", baseCost: null, higherCost: null,
    ledger: undefined, reason: "Confirm the access conflict." } as WorkingLayout;
  assert.equal(workingLayoutFootprint(unpriced), undefined);
  const preferred = { role: "preferred" as const, id: "preferred-6", title: "Six stall test", stalls: 6, base: 18.5, high: 19.5,
    higherEstimated: true, higherUtility: null, condition: "Confirm the aisle.",
    ledger: { inputs: { stalls: 6, upgrade: 1000 }, proxy: 20 } };
  const charging = { workingLayout: unpriced, decisionLayouts: { preferred }, result: { siteCost: 9 } } as ChargingSummary;
  assert.equal(headlineFootprint(charging)?.headline, 18.5);
  assert.equal(headlineFootprint(charging)?.mixId, "preferred-6");
  assert.equal(workingLayoutFootprint(charging.workingLayout), undefined);
});
