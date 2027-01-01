import assert from "node:assert/strict";
import test from "node:test";
import { pricingMatchesGeometry } from "../../scripts/verify-space-layouts.mjs";
import { planningPriceCases } from "../../lib/charging/planningInputs.ts";

const layouts = [
  { mixId: "drawn-a", stalls: 4, condition: "Use the shared aisle.", groundFit: { status: "conditional", low: 0, high: 4 } },
];

function deal(asks) {
  return {
    deal_id: "SITE-FIXTURE",
    kind: "pipeline",
    city: "MIA",
    stage: "1 Desk screen",
    stage_group: "desk",
    asking_price: 10,
    opportunityReview: {
      primary: { disposition: "Investigate", route: "Site lead" },
    },
    chargingSpace: { layouts, groundFit: { status: "conditional", low: 0, high: 4 } },
    ...(asks ? { brokerAsks: asks } : {}),
  };
}

function priced(record) {
  return planningPriceCases(record).flatMap(offer => layouts.map(layout => ({
    ...layout,
    ledger: { terms: "purchase", inputs: { price: offer.value }, priceBasis: offer.label, validation: offer.validation },
  })));
}

test("layout readback fails when broker asks are attached after the layouts are priced", async () => {
  const asks = [{ amount: 12, source: "fixture note", date: "2026-12-01" }];
  const before = deal(null);
  const after = deal(asks);
  const late = { ...after, charging: { preliminary: { layouts: priced(before) } } };
  const early = { ...after, charging: { preliminary: { layouts: priced(after) } } };
  assert.equal(await pricingMatchesGeometry(late), false);
  assert.equal(await pricingMatchesGeometry(early), true);
  assert.equal(planningPriceCases(after).some(offer => offer.value === 12), true);
});
