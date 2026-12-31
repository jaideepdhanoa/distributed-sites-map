import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { filedCasesMatch, pricingMatchesGeometry, recommendationMatches, verifySpaceLayouts } from "../../scripts/verify-space-layouts.mjs";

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
  const assumed = rows.map(row => ({...row,ledger:{...row.ledger,conversionRecorded:false,
    inputs:{...row.ledger.inputs,conversion:250000},termsValidation:row.ledger.validation,
    validation:row.ledger.validation+" · Illustrative site work · $250k"}}));
  assert.equal(await check(assumed), true);
  const standalone = {...assumed[0],ledger:{...assumed[0].ledger,termsValidation:null,validation:"Illustrative site work · $250k"}};
  const verifySingle = () => pricingMatchesGeometry({chargingSpace:{layouts:[layouts[0]]},charging:{preliminary:{layouts:[standalone]}}});
  assert.equal(await verifySingle(), true);
  standalone.ledger.inputs.conversion=0;
  assert.equal(await verifySingle(), false);
  assumed[0].ledger.validation = "Illustrative site work · $250k";
  assert.equal(await check(assumed), false);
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

test("a limited current recommendation must match the signed-in evidence replay and preserve independent drawings", async () => {
  const { require: loadTypeScript } = await import("tsx/cjs/api");
  const { pipelineFit } = loadTypeScript("../../lib/spaces/pipelineFit.ts", import.meta.url);
  const { photoFields } = loadTypeScript("../../lib/spaces/photoFields.ts", import.meta.url);
  const area = (kind, label, x, width) => ({ kind, label, points: [[x,7],[x+width,7],[x+width,49.1],[x,49.1]] });
  const zones = [area("parking", "Near court", 5, 9.5), area("vacuum", "Second court", 45, 37)];
  const image = { id: "1111111111111111", width: 100, height: 100, metersPerPixel: .3048, source: "Synthetic", date: "", src: "" };
  const row = { status: "reviewed", summary: "Synthetic", baseline: "unconfirmed", recorded: null, revision: "111111111111",
    zones, image, cohort: "active", segment: "Wash", parcelCases: zones.map((zone, i) => ({
      name: zone.label, condition: "Release this court only.", rows: [{ area: zone.label, edge: 0, angle: 90, count: i ? 4 : 1 }],
    })) };
  const site = { id: "synthetic", frame: image, revision: row.revision, zones, assessed: { stalls: 0, maximum: 5 } };
  row.photoChecks = [{ browserViewKey: "synthetic-view", footprint: photoFields(row)[0].id, bindingRevision: row.revision,
    area: "Near court", landmark: "Boundary at garage corner", effect: "constraint", date: new Date().toISOString().slice(0,10),
    sourceUrl: "https://example.invalid/view", observation: "Vehicle crossing.", nextCheck: "Verify the turn.", attribution: "Synthetic" }];
  const fit = pipelineFit(site, row, true, null);
  const system = fit.layouts.filter(l => l.system);
  assert.equal(fit.photoRecommendationLimited, true);
  assert.equal(fit.count, null);
  assert.equal(system[0].stalls, 1);
  assert.ok(fit.layouts.some(l => l.stalls === 4 && !l.groundFit));
  site.assessed.maximum = Math.max(...system.map(l => l.stalls));
  const check = (map = site, pipeline = fit, effective = row) => recommendationMatches(
    async () => Response.json({ observationsAvailable: true, assessment: { row: effective } }), map, pipeline, system);
  assert.equal(await check(), true);
  assert.equal(await check(site, { ...fit, count: 4 }), false);
  assert.equal(await check(site, { ...fit, layouts: fit.layouts.slice(0, -1) }), false);
  assert.equal(await check({ ...site, assessed: { ...site.assessed, maximum: 1 } }), false);
  assert.equal(await check({ ...site, assessed: { ...site.assessed, stalls: 1 } }), false);
  assert.equal(await check(site, fit, { ...row, revision: "222222222222" }), false);
  assert.equal(await check(site, fit, { ...row, photoChecks: [{ ...row.photoChecks[0], referenceOnly: true }] }), false);
});

test("a held area stays in the source while independent filed alternatives must survive intact", async () => {
  const { require: loadTypeScript } = await import("tsx/cjs/api");
  const { pipelineFit } = loadTypeScript("../../lib/spaces/pipelineFit.ts", import.meta.url);
  const image = { width: 100, height: 100, metersPerPixel: .3048 };
  const area = (label, x) => ({ label, kind: "parking", points: [[x,4],[x+10,4],[x+10,48],[x,48]] });
  const a = area("First", 5), b = area("Second", 35), held = area("Archived", 65);
  const proposal = (name, ...areas) => ({ name, condition: "Release this area.",
    rows: areas.map(area => ({ area: area.label, angle: 90, edge: 0, count: 1 })) });
  for (const fitHold of ["footprint", "aisle"]) {
    const zones = [a, b, { ...held, fitHold }];
    const parcelCases = [proposal("Prior layout", held), proposal("Mixed prior layout", a, held),
      proposal("First only", a), proposal("Second only", b), proposal("Both", a, b)];
    const row = { status: "reviewed", zones, image, parcelCases };
    const { layouts } = pipelineFit({ zones, frame: image }, row, true, null);
    const originals = layouts.filter(layout => layout.parcel && !layout.system);
    assert.deepEqual(originals.map(layout => layout.stalls), [1, 1, 2]);
    assert.equal(await filedCasesMatch(row, layouts), true);
    const first = originals[0], second = originals[1];
    const replaceFirst = replacement => layouts.map(layout => layout === first ? replacement : layout);
    for (const wrong of [
      layouts.filter(layout => layout !== first),
      replaceFirst(second),
      replaceFirst({ ...first, condition: second.condition }),
      replaceFirst({ ...first, parts: second.parts }),
      replaceFirst({ ...first, stalls: 2 }),
      replaceFirst({ ...first, parts: [{ area: held.label, stalls: 1 }] }),
      [...layouts, { ...first, system: true, parts: [{ area: held.label, stalls: 1 }] }],
    ]) assert.equal(await filedCasesMatch(row, wrong), false);
    assert.equal(await filedCasesMatch({ ...row, zones: [a, b, held] }, layouts), false);
  }
});
