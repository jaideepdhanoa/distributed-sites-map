import assert from "node:assert/strict";
import test from "node:test";
import { migrate } from "../../lib/actions/migrate";
import { syncEventFeed } from "../../lib/agent/eventFeed";
import { applyBatch, type Actor } from "../../lib/changes/apply";
import { DERIVED_POWER_SOURCE } from "../../lib/changes/site";
import { derivePowerRating } from "../../lib/score/power-rating";
import { memorySql } from "../helpers/sql";

const site = "PIPE-LAS-9421";
const human: Actor = { id: "reviewer", kind: "human", role: "contributor" };
const indie: Actor = { id: "indie", kind: "agent" };

function edit(version: number, payload: Record<string, unknown>, source = "Sample check") {
  return { changes: [{ entity_type: "site", site_id: site, expected_version: version, source, payload }] };
}

test("a photo edit does not credit a refreshed power explanation to the verifier", async (t) => {
  const sql = await memorySql(t);
  await migrate(sql);
  const created = await applyBatch(sql, human, "sample-create", edit(0, { name: "Sample wash", market: "LAS" }));
  assert.equal(created.results[0].derived_event_id, undefined);
  const old = "Legacy wording";
  const reason = derivePowerRating({ market: "LAS" }).reason;
  await sql.query("UPDATE sites SET power_rating_reason = $1 WHERE site_id = $2", [old, site]);

  const photo = edit(1, { photo_status: "Partial" });
  const result = await applyBatch(sql, indie, "sample-photo", photo);
  assert.equal(result.results.length, 1);
  const [row] = result.results;
  assert.equal(row.version, 2);
  assert.ok(row.derived_event_id);
  const replay = await applyBatch(sql, indie, "sample-photo", photo);
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.results, result.results);

  const events = await sql.query(
    "SELECT id, actor, entity_id, source, payload FROM events WHERE site_id = $1 AND run_id = $2 ORDER BY id",
    [site, result.run_id],
  );
  assert.equal(events.rows.length, 2);
  const [userEvent, systemEvent] = events.rows;
  assert.equal(userEvent.id, row.event_id);
  assert.equal(userEvent.actor, "indie");
  assert.equal(userEvent.entity_id, site);
  assert.equal(userEvent.payload.photo_status, "Partial");
  assert.equal("power_rating_reason" in userEvent.payload, false);
  assert.equal(systemEvent.id, row.derived_event_id);
  assert.equal(systemEvent.actor, "system");
  assert.equal(systemEvent.source, DERIVED_POWER_SOURCE);
  assert.notEqual(systemEvent.entity_id, site);
  assert.deepEqual(systemEvent.payload, {
    site_version: 2,
    trigger_event_id: row.event_id,
    changes: { power_rating_reason: { before: old, after: reason } },
  });
  const stored = await sql.query(
    "SELECT version, updated_by, power_rating, power_rating_reason FROM sites WHERE site_id = $1", [site],
  );
  assert.deepEqual(stored.rows[0], {
    version: 2, updated_by: "indie", power_rating: "Unknown", power_rating_reason: reason,
  });

  // Source text supplied by a user cannot route a normal event as a system change.
  const repeat = await applyBatch(sql, indie, "photo-again", edit(2, { photo_status: "Partial" }, DERIVED_POWER_SOURCE));
  assert.equal(repeat.results[0].derived_event_id, undefined);
  await syncEventFeed(sql);
  const feed = await sql.query(
    "SELECT actor, body FROM agent_inbox WHERE run_id IN ($1, $2) ORDER BY created_at, idempotency_key",
    [result.run_id, repeat.run_id],
  );
  assert.deepEqual(feed.rows, [
    { actor: "indie", body: "Photo updated." },
    { actor: "system", body: "Power rating recalculated." },
    { actor: "indie", body: "Site updated." },
  ]);

  const power = await applyBatch(sql, human, "sample-hosting", edit(3, {
    facts: { cap_b_frontage: "2.1", cap_b_source: "utility hosting map", cap_b_confidence: "Estimated" },
    sources: { cap_b_frontage: "sample hosting map" },
  }));
  const audit = await sql.query("SELECT payload FROM events WHERE id = $1", [power.results[0].derived_event_id]);
  const delta = audit.rows[0].payload.changes;
  assert.deepEqual(delta.power_rating, { before: "Unknown", after: "Strong" });
  assert.ok(delta.power_rating_inputs.after.length > 0);
  const unchanged = await applyBatch(sql, indie, "sample-photo-later", edit(4, { photo_status: "Partial" }));
  assert.equal(unchanged.results[0].derived_event_id, undefined);
});
