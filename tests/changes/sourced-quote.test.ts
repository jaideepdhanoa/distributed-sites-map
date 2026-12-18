import assert from "node:assert/strict";
import test from "node:test";
import { migrate } from "../../lib/actions/migrate";
import { applyBatch, VersionConflictError } from "../../lib/changes/apply";
import { validateBatch, type Actor } from "../../lib/changes/schema";
import { agentSiteFacts } from "../../lib/agent/siteFacts";
import { memorySql } from "../helpers/sql";
import { fixtureSiteId, sampleTerms } from "../fixtures/sample-terms.mjs";

const muse: Actor = { kind: "agent", id: "muse" };
const old = sampleTerms(true).asking_price!;
const revised = old * 0.8;
const source = "Sample memorandum";
const change = (payload: Record<string, unknown>, expected_version = 1) => ({
  changes: [{ entity_type: "site", site_id: fixtureSiteId, expected_version, source, payload }],
});
const quote = {
  asking_price: revised, asking_price_scope: "leasehold", asking_price_as_of: "2026-03-01",
  sources: { asking_price: source },
};

test("a quote needs a capture writer, citation and a complete pair of date and scope", () => {
  for (const bad of [
    { ...quote, sources: {} }, { ...quote, asking_price_scope: undefined }, { ...quote, asking_price_as_of: "2026-02-31" },
    { ...quote, asking_price: null }, { ...quote, asking_price: -1 }, { facts: { asking_price_scope: "property" } },
  ]) assert.throws(() => validateBatch(muse, "invalid", change(bad)));
  assert.throws(() => validateBatch({ kind: "agent", id: "indie" }, "owner", change(quote)));
  assert.doesNotThrow(() => validateBatch(muse, "legacy", change({ asking_price: revised, sources: quote.sources })));
});

test("the versioned site write reads back before workbook sync and keeps prior evidence", async t => {
  const sql = await memorySql(t);
  await migrate(sql);
  await applyBatch(sql, { kind: "human", role: "contributor", id: "sample" }, "seed",
    change({ name: "Sample site", market: "PHX", asking_price: old, sources: { asking_price: "Prior memorandum" } }, 0));
  const request = change(quote);
  const saved = await applyBatch(sql, muse, "price-change", request);
  assert.equal(saved.results[0].version, 2);
  assert.equal((await applyBatch(sql, muse, "price-change", request)).replayed, true);
  const read = await agentSiteFacts(sql, "muse", fixtureSiteId, "Requested");
  assert.ok(read);
  assert.equal(read.version, 2);
  assert.equal(read.asking_price, revised);
  assert.equal(read.asking_price_source, source);
  assert.equal(read.asking_price_scope, "leasehold");
  assert.equal(read.package_version, 0);
  assert.equal(read.package_status, "Requested");
  const held = await sql.query("SELECT facts, sheet_writes FROM sites WHERE site_id = $1", [fixtureSiteId]);
  assert.equal(held.rows[0].facts.asking_price_previous, String(old));
  assert.equal(held.rows[0].sheet_writes["Asking price ($)"], String(revised));
  assert.equal(await agentSiteFacts(sql, "shared", fixtureSiteId, ""), null);
  const verifier = await agentSiteFacts(sql, "indie", fixtureSiteId, "");
  assert.ok(verifier && !("asking_price" in verifier) && !("package_version" in verifier));
  await assert.rejects(applyBatch(sql, muse, "stale-version", request), VersionConflictError);
  await assert.rejects(applyBatch(sql, muse, "stale-date", change({ ...quote, asking_price_as_of: "2026-02-01" }, 2)), /older evidence/);
});
