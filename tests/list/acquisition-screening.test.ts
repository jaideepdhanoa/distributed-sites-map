import assert from "node:assert/strict";
import test from "node:test";
import { screenAcquisition } from "../../lib/acquisition/screening.ts";
import type { AcquisitionSite, AcquisitionSource } from "../../lib/acquisition/serverTypes";

function source(facts: Record<string, string>, overrides: Partial<AcquisitionSource> = {}): AcquisitionSource {
  return {
    sourceSystem: "asana", sourceKey: "demo/1", revision: "a", siteVersion: 1, sourceUrl: "https://example.com/test-intake",
    observedAt: "2026-02-01T10:00:00Z", sourceUpdatedAt: null, address: null, market: "Test market",
    siteName: "Test lot", uses: ["Employee Parking"], facts, sourceText: "", isCurrent: true,
    recordKind: "lead", actor: "test-import", ...overrides
  };
}

function site(sources: AcquisitionSource[], extra: Partial<AcquisitionSite> = {}): AcquisitionSite {
  return {
    id: "sample", name: "Test lot", market: "Test market", address: null,
    uses: [], recordKind: "lead", sourceStatus: null, sourceLifecycle: "unknown", version: 1, decision: null, reason: null, owner: null,
    nextStep: null, dueDate: null, createdAt: "2026-02-01T10:00:00Z", updatedAt: "2026-02-01T10:00:00Z",
    sources, history: [], ...extra
  };
}

test("employee screening preserves dated evidence and leaves AV-only criteria out", () => {
  const current = source({ "Walk time": "8 minutes", "Submission date": "2026-01-02T15:00:00Z", "Parking stalls": "TBD" });
  const result = screenAcquisition(site([current]), "2026-01-09");
  assert.equal(result.sla.status, "due-today");
  assert.equal(result.sla.dueDate, "2026-01-09");
  assert.equal(result.strongestFact?.sourceUrl, current.sourceUrl);
  assert.equal(result.strongestFact?.value, "8 minutes");
  assert(!result.criteria.some(rule => rule.id === "power" || rule.id === "daily"));
  assert.equal(result.criteria.find(rule => rule.id === "parking")?.state, "missing");
  assert.equal(result.coverage.reported, 2);
});

test("distinct operating uses accumulate checks without double-counting common evidence", () => {
  const result = screenAcquisition(site([source({ "Parking Stall Qty": "0" }, { uses: ["Off-hail parking", "Defleet Parking"] })]));
  assert(result.criteria.some(rule => rule.id === "daily"));
  assert(result.criteria.some(rule => rule.id === "emergency"));
  assert.equal(result.criteria.filter(rule => rule.id === "parking").length, 1);
  assert.equal(result.criteria.find(rule => rule.id === "parking")?.state, "flagged");
  assert.equal(result.strongestFact?.value, "0");
});

test("comparable numeric discrepancies retain both sources, older revisions do not contribute", () => {
  const first = source({ "Phase 1 Power (MW)": "3", "Phase 2 Power (MW)": "8" }, { uses: ["Pit Stop"] });
  const second = source({ "Phase 1 Power (MW)": "4" }, { sourceSystem: "sheets", sourceKey: "demo/2", uses: ["Pit Stop"] });
  const old = source({ "Phase 1 Power (MW)": "5" }, { revision: "archived", isCurrent: false });
  const result = screenAcquisition(site([old, first, second]));
  const power = result.criteria.find(rule => rule.id === "power");
  assert.equal(power?.state, "conflicting");
  assert.equal(power?.evidence.length, 3);
  assert.match(result.uncertainty, /Reconcile/);
  assert.equal(screenAcquisition(site([old, first])).criteria.find(rule => rule.id === "power")?.state, "reported");
});

test("narrative concern is source-reported and superseded examples cannot trigger a flag", () => {
  const current = source({ "Why you like the site / site details": "Adjacent to a substation", "Potential Concerns": "Access restrictions" }, {uses: ["Pit Stop"]});
  const result = screenAcquisition(site([current]));
  assert.equal(result.strongestFact?.value, "Access restrictions");
  assert.equal(result.criteria.find(rule => rule.id === "power")?.state, "missing");
  assert.equal(result.criteria.find(rule => rule.id === "risk")?.state, "flagged");
  const prior = source({ "Zoning": "prohibited" }, { recordKind: "example", uses: ["Pit Stop"] });
  assert.equal(screenAcquisition(site([current, prior])).criteria.find(rule => rule.id === "entitlement")?.state, "missing");
});

test("only documented intake dates start the clock and a human review closes it", () => {
  const historic = source({ "Date Shared": "2025-01-01", "Asana completion date": "2025-01-10" }, { sourceSystem: "sheets" });
  assert.equal(screenAcquisition(site([historic])).sla.status, "unknown");
  assert.equal(screenAcquisition(site([source({ "Submission date": "2026-02-30" })])).sla.dueDate, null);
  const request = source({ "Submission date": "2026-01-03" });
  const merged = site([request, historic], { dueDate: "2026-03-01" });
  assert.equal(screenAcquisition(merged, "2026-01-08").sla.status, "awaiting");
  assert.equal(screenAcquisition(merged, "2026-01-10").sla.status, "overdue");
  assert.equal(screenAcquisition({...merged, recordKind: "example"}, "2026-01-10").sla.status, "not-applicable");
  const reviewed = screenAcquisition({...merged, history: [{ at: "2026-01-08T16:00:00Z", actor: "reviewer", version: 2,
    decision: "hold", reason: "Await access confirmation", owner: null, nextStep: null, dueDate: null }]}, "2026-01-10");
  assert.equal(reviewed.sla.status, "reviewed");
  assert.equal(reviewed.sla.reviewedAt, "2026-01-08");
  assert.equal(reviewed.sla.dueDate, "2026-01-09");
});

test("sheet placeholders do not substantiate pricing and raw context cannot verify business income", () => {
  const s = source({ "Asking Price (Sale)": "$0.00", "Power Availability": "TBD",
    "Why you like the site / site details": "A promising business" }, { sourceSystem: "sheets", uses: ["Distributed"] });
  const result = screenAcquisition(site([s]));
  for (const id of ["cashflow", "power", "terms"]) assert.equal(result.criteria.find(rule => rule.id === id)?.state, "missing");
  assert.equal(result.strongestFact?.value, "A promising business");
  assert.equal(result.coverage.reported, 1);
});

test("source-documented initial review and open questions survive a blank workflow disposition", () => {
  const s = source({
    "Submission date": "2026-01-05", "First review date": "2026-01-07", "Offered terms": "Available to lease",
    "Outstanding verification": "Confirm the renewal option with the owner"
  });
  const result = screenAcquisition(site([s]), "2026-01-23");
  assert.equal(result.sla.status, "reviewed");
  assert.equal(result.sla.reviewedAt, "2026-01-07");
  assert.equal(result.uncertainty, s.facts["Outstanding verification"]);
  assert.equal(result.strongestFact?.field, "Offered terms");
  assert.equal(site([s]).decision, null);
});

test("a generic parking label requests clarification without applying fleet eligibility assumptions", () => {
  const s = source({ "Site Type": "Parking" }, { uses: ["Parking"] });
  const result = screenAcquisition(site([s]));
  assert.match(result.uncertainty, /intended operating use/);
  assert(!result.criteria.some(rule => rule.id === "daily" || rule.id === "walk" || rule.id === "power"));
});
