import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { pricingMatchesGeometry, verifySpaceLayouts } from "../../scripts/verify-space-layouts.mjs";

const verifier = fileURLToPath(new URL("../../scripts/verify-space-layouts.mjs", import.meta.url));
const wrapper = fileURLToPath(new URL("../../scripts/private_sync_step.sh", import.meta.url));
const origin = "https://release.example.invalid";
const site = "synthetic-site";
const credentials = { username: "synthetic", password: "synthetic" };
const file = { version: 1, reviewedOn: "2026-01-12", sites: { [site]: {} } };

function summary(status) {
  const result = spawnSync(process.execPath, [verifier, "--failure-summary", status], { encoding: "utf8" });
  assert.equal(result.status, 0);
  assert.equal(result.stderr, "");
  return result.stdout.trim();
}

test("the public summary accepts only exact failure codes", () => {
  assert.equal(summary("30"), "Layout readback failed (authentication).");
  assert.equal(summary("41"), "Layout readback failed (pricing and geometry).");
  for (const value of ["", "1", "041", "130", "41\nsynthetic marker", "untrusted.example/?some=value"]) {
    assert.equal(summary(value), "Layout readback failed (unclassified failure).");
  }
});

test("a wrapped verifier failure keeps the original output private and its status intact", () => {
  const result = spawnSync("bash", [wrapper, process.execPath, "-e",
    "console.log('synthetic private output');console.error('synthetic private error');process.exitCode=38"],
  { encoding: "utf8" });
  assert.equal(result.status, 38);
  assert.equal(result.stdout + result.stderr, "");
  assert.equal(summary(String(result.status)), "Layout readback failed (supported count).");
});

test("pricing mismatch and supported total retain distinct failing assertions", async t => {
  let groundFit;
  t.mock.method(globalThis, "fetch", async input => {
    const { pathname, searchParams } = new URL(input);
    if (pathname === "/api/login") return new Response(null, { headers: { "set-cookie": "example=synthetic; Path=/" } });
    const layout = { system: true, mixId: "example", stalls: 1, parts: [{ stalls: 1 }] };
    if (pathname === "/api/data/deals") return Response.json({ features: [{ properties: {
      deal_id: site, kind: "pipeline", chargingSpace: { layouts: [layout], count: 1, groundFit },
      charging: { preliminary: { layouts: [{ ...layout, stalls: 2 }] } },
    } }] });
    switch (searchParams.get("view")) {
      case "filed": return Response.json({ assessment: { reviewedOn: file.reviewedOn, row: {} } });
      case "portfolio": return Response.json({ rows: [{ id: site }] });
      case "map": return Response.json({ reviewsAvailable: true, sites: [{
        id: site, cohort: "active", assessed: { stalls: 1, maximum: 1, combinations: 1 }, zones: [],
      }] });
      default: throw Error("synthetic request outside this test");
    }
  });
  await assert.rejects(verifySpaceLayouts(origin, file, credentials), { exitCode: 41 });
  groundFit = { low: 0, high: 1 };
  await assert.rejects(verifySpaceLayouts(origin, file, credentials), { exitCode: 38 });
});

test("each reviewed purchase offer must price every eligible drawing exactly once", async () => {
  const layouts = [
    { mixId: "drawn-a", stalls: 2, condition: "Use shared aisle", groundFit: { status: "conditional", low: 0, high: 2 } },
    { mixId: "drawn-b", stalls: 2, condition: "Release a service bay", groundFit: { status: "conditional", low: 0, high: 2 } },
    { mixId: "drawn-c", stalls: 1, condition: "No available access", groundFit: { status: "hold", low: 0, high: 0 } },
  ];
  const offers = [
    { kind: "Price", value: 100, label: "Illustrative allocation", validation: "Verify the allocation." },
    { kind: "Price", value: 200, label: "Package price", validation: "Verify the package." },
  ];
  const record = {
    kind: "pipeline", opportunityReview: { primary: { disposition: "Investigate", route: "Site lead" }, planningInputs: offers },
    chargingSpace: { layouts, groundFit: { status: "conditional", low: 0, high: 2 } },
  };
  const rows = offers.flatMap(offer => layouts.slice(0, 2).map(layout => ({
    ...layout, ledger: { terms: "purchase", inputs: { price: offer.value }, priceBasis: offer.label, validation: offer.validation },
  })));
  const check = pricing => pricingMatchesGeometry({ ...record, charging: { preliminary: { layouts: pricing } } });
  assert.equal(await check(rows.toReversed()), true);
  for (const invalid of [
    rows.slice(1), rows.slice(0, 2), [...rows, rows[0]], [rows[0], rows[0], ...rows.slice(2)],
    [{ ...rows[0], mixId: layouts[1].mixId }, ...rows.slice(1)],
    [{ ...rows[0], condition: layouts[1].condition }, ...rows.slice(1)],
    [{ ...rows[0], stalls: 3 }, ...rows.slice(1)],
    [{ ...rows[0], ledger: { ...rows[0].ledger, inputs: { price: 300 } } }, ...rows.slice(1)],
    [{ ...rows[0], ledger: { ...rows[0].ledger, priceBasis: "Unfiled quote" } }, ...rows.slice(1)],
    [...rows, { ...layouts[2], ledger: rows[0].ledger }],
  ]) assert.equal(await check(invalid), false);
});

test("filed drawings survive land classification while operating sites remain mandatory in the portfolio", async t => {
  const filed = { ...file, sites: { active: {}, offMarket: {}, dropped: {}, land: {} } };
  const inputs = { land: { land: true }, offMarket: { land: false } };
  const checked = new Set();
  let visible = ["active", "offMarket", "dropped"];
  t.mock.method(globalThis, "fetch", async input => {
    const { pathname, searchParams } = new URL(input);
    if (pathname === "/api/login") return new Response(null, { headers: { "set-cookie": "example=synthetic; Path=/" } });
    if (pathname === "/api/data/deals") return Response.json({ features: [] });
    switch (searchParams.get("view")) {
      case "filed":
        checked.add(searchParams.get("site"));
        return Response.json({ assessment: { reviewedOn: file.reviewedOn, row: {} } });
      case "portfolio": return Response.json({ rows: visible.map(id => ({ id })) });
      case "map": return Response.json({ reviewsAvailable: true, sites: [] });
      default: throw Error("synthetic request outside this test");
    }
  });
  const check = classification => verifySpaceLayouts(origin, filed, credentials, classification);
  assert.equal(await check(inputs), 4);
  assert.deepEqual(checked, new Set(Object.keys(filed.sites)));
  await assert.rejects(check({ land: { land: "true" } }), { exitCode: 35 });
  for (const missing of ["active", "offMarket", "dropped"]) {
    visible = Object.keys(filed.sites).filter(id => id !== "land" && id !== missing);
    await assert.rejects(check(inputs), { exitCode: 35 });
  }
  visible = Object.keys(filed.sites);
  await assert.rejects(check(inputs), { exitCode: 35 });
});
