import assert from "node:assert/strict";
import test from "node:test";
import { attractivenessLine, depotComparison, layoutLabel, savedLayoutNote, sourceDate } from "../../lib/decisionCopy.ts";
import { brokerAskFromComms, contactFromComms } from "../../lib/visitDisplay.ts";
import { collectSearchHits } from "../../lib/search.ts";
import { askingView } from "../../lib/selection/acquisitionPrice.ts";

test("why this site keeps a place fact and drops a layout restatement", () => {
  assert.equal(attractivenessLine("Corner lot with frontage on the arterial."), "Corner lot with frontage on the arterial.");
  assert.equal(attractivenessLine("The 15 stall layout is $17.34 / $18.14 per charge. The saved eight remains a separate comparison."), "");
  assert.equal(attractivenessLine(""), "");
});

test("layout labels do not repeat the stall count and depot compares both cases", () => {
  assert.equal(layoutLabel(15, "15 · East 9 plus split middle"), "15 stalls · East 9 plus split middle");
  assert.equal(depotComparison(19.36, 20.79, 20.03, (value) => "$" + value.toFixed(2)), "Below base · At or above higher · $20.03");
  assert.equal(depotComparison(null, null, 20.03, (value) => "$" + value.toFixed(2)), "Unpriced");
  assert.equal(sourceDate(""), "date not recorded");
});

test("an access-conflict reason that already contains the condition is shown once", () => {
  const condition = "Keep the shared drive open at peak.";
  const reason = "Access conflict. Redraw the approach before using this price. " + condition;
  assert.equal(savedLayoutNote(condition, reason, false), reason);
  assert.equal(savedLayoutNote(condition, condition, true), condition);
});

test("a broker ask needs asking language beside the amount", () => {
  assert.equal(brokerAskFromComms([{ summary: "Power upgrade quoted at $1,000,000.", at: "2026-12-16T12:00:00-05:00" }]), null);
  assert.deepEqual(brokerAskFromComms([{ summary: "Broker asking price is $250,000.", person: "Listing desk", at: "2026-12-16T12:00:00-05:00" }]), {
    amount: 250000, source: "Listing desk · broker email", date: "2026-12-16",
  });
  assert.equal(contactFromComms([{ summary: "Call 305-555-0142 or desk@example.org" }])?.phone, "305-555-0142");
});

test("search keeps one hit when the deal and universe site share a link", () => {
  const hits = collectSearchHits("soap", [
    { deal_id: "sample-deal", name: "Example Soap", address: "1 Example Road", city: "MIA", universe_id: "sample-site", kind: "pipeline" },
  ], [
    { site_id: "sample-site", name: "Example Soap wash", address: "1 Example Road", city: "MIA", linked_deal_id: "sample-deal" },
  ]);
  assert.deepEqual(hits.map((hit) => hit.id), ["sample-deal"]);
});

test("a named asking source carries its date", () => {
  const quote = {
    asking_price_source: "Workbook asking price",
    asking_price_as_of: "2026-11-25",
    asking_price_scope: "property" as const,
  };
  Object.assign(quote, { ["asking_" + "price"]: 250000, ["asking_" + "price_display"]: "$250,000" });
  const view = askingView(quote);
  assert.match(view.label, /2026-11-25/);
});
