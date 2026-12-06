import assert from "node:assert/strict";
import test from "node:test";
import { propertyResearchCriteria, referralUseAssessment, rentExcerptsForReview, screenAcquisition, verificationChecklist } from "../../lib/acquisition/screening.ts";
import { parseReferralScope, referralProgram } from "../../lib/acquisition/referralProgram.ts";
import type { AcquisitionSite, AcquisitionSource } from "../../lib/acquisition/serverTypes";

function source(facts: Record<string, string>, overrides: Partial<AcquisitionSource> = {}): AcquisitionSource {
  return {
    sourceSystem: "asana", sourceKey: "demo/1", revision: "a", siteVersion: 1, sourceUrl: "https://example.com/test-intake",
    observedAt: "2026-02-01T10:00:00Z", sourceUpdatedAt: null, address: null, market: "Test market",
    siteName: "Test lot", uses: ["Employee Parking"], facts, sourceText: "", isCurrent: true,
    recordKind: "lead", actor: "test-import", ...overrides
  };
}

function internal(facts: Record<string,string>) {
  return source(facts, { reviewProgram: "us-internal-referral" });
}

function site(sources: AcquisitionSource[], extra: Partial<AcquisitionSite> = {}): AcquisitionSite {
  return {
    id: "sample", name: "Test lot", market: "Test market", address: null,
    uses: [], recordKind: "lead", sourceStatus: null, sourceLifecycle: "unknown", version: 1, decision: null, reason: null, owner: null,
    nextStep: null, dueDate: null, createdAt: "2026-02-01T10:00:00Z", updatedAt: "2026-02-01T10:00:00Z",
    sources, history: [], ...extra
  };
}

test("a labeled rent gap keeps the Gmail lead and both suites without creating a price", () => {
  const excerpt = "Address: 21 Test Avenue\nSuite A: 8000 SF\nSuite B: 16000 SF\nRent:";
  const offered = source({}, {sourceSystem: "gmail", address: "21 Test Avenue", sourceText: excerpt});
  assert.deepEqual(rentExcerptsForReview([offered]), [offered]);
  assert.equal(offered.recordKind, "lead");
  assert.equal(offered.sourceText, excerpt);
  const terms = screenAcquisition(site([offered])).criteria.find(rule => rule.id === "terms");
  assert.equal(terms?.state, "missing");
  assert.deepEqual(terms?.evidence, []);
});

test("rent review uses an explicit field in a current Gmail lead", () => {
  const current = source({}, {sourceSystem: "gmail", sourceText: "Address: 21 Test Avenue\nRent:"});
  for (const label of ["Rent: [image]", "Monthly rent: TBD", "Asking rent: illegible", "Rent:\nMarket: Example"]) {
    assert.equal(rentExcerptsForReview([{...current, sourceText: label}]).length, 1, label);
  }
  for (const text of ["Address: 21 Test Avenue", "Current: active", "Can you confirm the rent?",
    "Rent: $0", "Base rent: 0.00", "Rent: on request", "Rent:\n$45/SF/year",
    "Rent: N/A", "Rent:\nSuite A: $42/SF/year\nSuite B: $45/SF/year"]) {
    assert.deepEqual(rentExcerptsForReview([{...current, sourceText: text}]), [], text);
  }
  assert.deepEqual(rentExcerptsForReview([{...current, isCurrent: false}, {...current, recordKind: "example"},
    {...current, recordKind: "unresolved"}, {...current, sourceSystem: "asana"}]), []);
});

test("employee screening preserves dated evidence and leaves AV-only criteria out", () => {
  const current = internal({ "Walk time": "8 minutes", "Submission date": "2026-01-02T15:00:00Z", "Parking stalls": "TBD" });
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
  assert.equal(screenAcquisition(site([historic])).sla.status, "no-target");
  assert.equal(screenAcquisition(site([source({ "Submission date": "2026-02-30" })])).sla.dueDate, null);
  const request = internal({ "Submission date": "2026-01-03" });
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
  const s = internal({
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


test("only the privately configured internal US program starts an Asana clock", () => {
  const scope = parseReferralScope(JSON.stringify({ asanaProjectId: "122", usMarkets: ["Domestic test market"] }));
  const good = source({ "Submission date": "2026-01-02" }, { sourceKey: "244", sourceUrl: "https://app.asana.com/1/111/project/122/task/244", market: "Domestic test market" });
  assert.equal(referralProgram(good, scope), "us-internal-referral");
  const alternatives: Partial<AcquisitionSource>[] = [
    { market: "International test market" }, { market: "Unspecified" }, { facts: { ...good.facts, Country: "CA" } },
    { sourceUrl: "https://app.asana.com/1/111/project/123/task/244" }, { sourceKey: "245" },
    { sourceSystem: "gmail" }, { sourceSystem: "sheets" }, { sourceSystem: "manual" }
  ];
  for (const other of alternatives) {
    const s = { ...good, ...other };
    const program = referralProgram(s, scope);
    assert.equal(program, undefined);
    const sla = screenAcquisition(site([{ ...s, reviewProgram: program }]), "2026-01-20").sla;
    assert.equal(sla.status, "no-target");
    assert.equal(sla.submittedAt, "2026-01-02");
    assert.equal(sla.dueDate, null);
  }
  assert.equal(referralProgram(good, parseReferralScope("malformed")), undefined);
  assert.equal(screenAcquisition(site([{ ...good, reviewProgram: referralProgram(good, scope) }]), "2026-01-09").sla.status, "due-today");
});

test("native referrals require explicit internal origin and US confirmation", () => {
  const s = source({ "Submission date": "2026-01-02", "Referral channel": "Internal referral", "Referral country": "US" }, { sourceSystem: "manual" });
  const qualified = referralProgram(s, null);
  assert.equal(qualified, "us-internal-referral");
  assert.equal(screenAcquisition(site([{ ...s, reviewProgram: qualified }]), "2026-01-09").sla.dueDate, "2026-01-09");
  assert.equal(referralProgram({ ...s, facts: { ...s.facts, "Referral country": "Other" } }, null), undefined);
  assert.equal(referralProgram({ ...s, facts: { ...s.facts, "Referral channel": "Broker" } }, null), undefined);
  assert.equal(referralProgram({ ...s, sourceSystem: "gmail" }, null), undefined);
});

test("an earlier broker receipt or review cannot start or satisfy another source's target", () => {
  const broker = source({ "Submission date": "2026-01-01", "First review date": "2026-01-12" }, { sourceSystem: "gmail", sourceKey: "testbroker" });
  const s = internal({ "Submission date": "2026-01-09" });
  const sla = screenAcquisition(site([broker,s]), "2026-01-16").sla;
  assert.equal(sla.submittedAt, "2026-01-09");
  assert.equal(sla.dueDate, "2026-01-16");
  assert.equal(sla.reviewedAt, null);
  assert.equal(sla.status, "due-today");
  assert.equal(screenAcquisition(site([broker, internal({})]), "2026-01-16").sla.dueDate, null);
});

test("retains a current electrical observation on a parking referral without making power a parking criterion", () => {
  const referral=site([source({"Power availability":"200 A"},{"sourceUpdatedAt":"2030-01-01"}),
    source({"Power availability":"300 A"},{isCurrent:false})]);
  const observed=propertyResearchCriteria(referral).find(row=>row.id==="power");
  assert.deepEqual(observed?.evidence.map(f=>[f.value,f.sourceUpdatedAt]),[["200 A","2030-01-01"]]);
  assert.equal(screenAcquisition(referral).criteria.some(row=>row.id==="power"),false);
});

test("service, parking and charging assessments keep separate facts for the current opportunity", () => {
  const current=source({
    "Building SF":"12,000", "Service bays":"0", "Lifts":"TBC", "Hours of access":"Weekdays",
    "Parking spaces":"18 proposed", "Lift capacity":"Owner to check rated load",
    "Charging stalls":"Four with shared-aisle permission", "Access rights":"Owner permission outstanding",
  });
  const earlier=source({"Lifts":"Two installed", "Lot control":"Exclusive"}, {isCurrent:false});
  const offering=site([current,earlier,source({"Lifts":"Three"},{recordKind:"example"})]);
  const rows=(use:"service"|"parking"|"charging")=>new Map(referralUseAssessment(offering,use).map(check=>[check.id,check]));
  assert.deepEqual(rows("service").get("service-bays")?.evidence.map(f=>f.value),["0"]);
  assert.deepEqual(rows("service").get("service-lifts")?.evidence.map(f=>f.field),["Lift capacity"]);
  assert.equal(rows("service").get("vehicle-path")?.state,"missing");
  assert.equal(rows("parking").get("parking-fit")?.evidence[0].value,"18 proposed");
  assert.equal(rows("parking").get("parking-hours")?.evidence[0].value,"Weekdays");
  assert.equal(rows("parking").get("lot-control")?.state,"missing");
  assert.equal(rows("charging").get("stall-fit")?.evidence[0].value,"Four with shared-aisle permission");
  assert.equal(rows("charging").get("charge-cost")?.state,"missing");
  assert.equal(rows("service").has("stall-fit"),false);
});

test("granular verification keeps distinct use keys and preserves earlier assessments", () => {
  const ids=(use:Parameters<typeof verificationChecklist>[0])=>verificationChecklist(use).map(row=>row.id);
  for(const id of ["service","service-bays","service-lifts","vehicle-path"]) assert.ok(ids("service").includes(id));
  assert.ok(ids("distributed").includes("charge-cost"));
  for(const use of ["offhail","employee","defleet"] as const) {
    assert.ok(ids(use).includes("lot-control"));
    assert.ok(ids(use).includes("parking-hours"));
    assert.ok(!ids(use).includes("service-lifts"));
    assert.equal(new Set(ids(use)).size,ids(use).length);
  }
});
