import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { verifySpaceLayouts } from "../../scripts/verify-space-layouts.mjs";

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
