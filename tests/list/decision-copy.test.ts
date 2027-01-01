import assert from "node:assert/strict";
import test from "node:test";
import { attractivenessLine, decisionRisk, depotComparison, earningsConflictNote, layoutLabel, savedLayoutNote, sourceDate } from "../../lib/decisionCopy.ts";
import { brokerAskFromComms, contactFromComms } from "../../lib/visitDisplay.ts";
import { collectSearchHits } from "../../lib/search.ts";
import { askingView } from "../../lib/selection/acquisitionPrice.ts";

test("why this site keeps a place fact and drops a layout restatement", () => {
  assert.equal(attractivenessLine("Corner lot with frontage on the arterial."), "Corner lot with frontage on the arterial.");
  assert.equal(attractivenessLine("The 15 stall layout is $17.34 / $18.14 per charge. The saved eight remains a separate comparison."), "");
  assert.equal(attractivenessLine("Not screened yet."), "");
  assert.equal(attractivenessLine("County check confirmed about 0.2 ac of spare land on the parcel."), "");
  assert.equal(attractivenessLine(""), "");
});

test("a filed site risk stays visible and a missing earnings figure is not treated as zero", () => {
  assert.equal(decisionRisk({ stage_blocker: "Confirm the parcel and measurements." } as never), "");
  assert.equal(decisionRisk({ stage_blocker: "—", biggest_gap: "Little spare area on the lot." } as never), "Little spare area on the lot.");
  assert.equal(decisionRisk({ stage_blocker: "We owe a reply", chips: [{ family: "biggest_gap", note: "Power service is unknown.", label: "Power" }] } as never), "Power service is unknown.");
  assert.equal(decisionRisk({ charging: { decisionLayouts: { preferred: { condition: "Test four individual middle openings." } } } } as never), "");
  assert.equal(decisionRisk({ deal_id: "PIPE-EX-0001", biggest_gap: "Stays dropped: little spare area and about 21x 2025 EBITDA" } as never), "little spare area and about 21x 2025 EBITDA");
  assert.equal(decisionRisk({ deal_id: "PIPE-EX-0002", biggest_gap: "Payable price is conditional: power service and upgrade scope unknown; Normalized EBITDA carries no labor cost." } as never), "Payable price is conditional: power service and upgrade scope unknown; Normalized EBITDA carries no labor cost.");
  assert.equal(earningsConflictNote([
    { label: "Pipeline", value: "$120,000" },
    { label: "statement", value: "$90,000" },
    { label: "purchase notes", value: "$80,000" },
    { label: "cost notes", value: "$0" },
  ]), "Pipeline $120,000; statement $90,000; purchase notes $80,000 disagree. Each stays on file with its source.");
});

test("layout labels do not repeat the stall count and depot compares both cases", () => {
  assert.equal(layoutLabel(15, "15 · East 9 plus split middle"), "15 stalls · East 9 plus split middle");
  assert.equal(layoutLabel(20, "20 north and 11 middle"), "20 stalls · north and 11 middle");
  assert.equal(layoutLabel(6, "6 in two frontage parking pockets"), "6 stalls · two frontage parking pockets");
  assert.equal(depotComparison(19.36, 20.79, 20.03, (value) => "$" + value.toFixed(2)), "Below base · At or above higher · $20.03");
  assert.equal(depotComparison(null, null, 20.03, (value) => "$" + value.toFixed(2)), "Unpriced");
  assert.equal(sourceDate(""), "date not recorded");
});

test("an access-conflict reason that already contains the condition is shown once", () => {
  const condition = "Keep the shared drive open at peak.";
  const reason = "Access conflict. Redraw the approach before using this price. " + condition;
  assert.equal(savedLayoutNote(condition, reason, false), reason);
  assert.equal(savedLayoutNote("Access conflict.", "Access conflict. Redraw the approach before using this price. Access conflict.", false), "Access conflict. Redraw the approach before using this price.");
  assert.equal(savedLayoutNote(condition, condition, true), condition);
});

test("a broker ask needs asking language beside the amount", () => {
  assert.equal(brokerAskFromComms([{ summary: "Power upgrade quoted at $1,000,000.", at: "2026-12-16T12:00:00-05:00" }]), null);
  assert.equal(brokerAskFromComms([{ summary: "We just acquired a $1million price reduction on the wash.", person: "Listing desk", at: "2026-12-16" }]), null);
  assert.deepEqual(brokerAskFromComms([{ summary: "Broker asking price is $250,000.", person: "Listing desk", at: "2026-12-16T12:00:00-05:00" }]), {
    amount: 250000, source: "Listing desk · broker email", date: "2026-12-16",
  });
  assert.deepEqual(brokerAskFromComms([{ summary: "The price is $230,000.", person: "Listing desk", at: "Dec 16, 2026" }]), {
    amount: 230000, source: "Listing desk · broker email", date: "2026-12-16",
  });
  assert.equal(brokerAskFromComms([{ summary: "Whether the $2.3M flyer price still stands.", person: "Listing desk", at: "2026-11-07" }])?.amount, 2300000);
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

test("two different asks stay visible with their sources", () => {
  const quote = {
    asking_price_source: "Workbook asking price",
    asking_price_as_of: "2026-11-25",
    asking_price_scope: "property" as const,
    brokerAsk: { amount: 230000, source: "Listing desk · broker email", date: "2026-12-16" },
  };
  Object.assign(quote, { ["asking_" + "price"]: 210000, ["asking_" + "price_display"]: "$210,000" });
  const view = askingView(quote);
  assert.match(view.amount, /\$210,000/);
  assert.match(view.amount, /\$230,000/);
  assert.match(view.detail, /2026-11-25/);
  assert.match(view.detail, /2026-12-16/);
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
