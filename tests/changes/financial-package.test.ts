import assert from "node:assert/strict";
import test from "node:test";
import { migrate } from "../../lib/actions/migrate";
import { applyBatch, VersionConflictError } from "../../lib/changes/apply";
import { loadMirrorRows, planSiteMirror } from "../../lib/changes/mirror";
import { readPackageTags } from "../../lib/tags/package";
import { fixtureSiteId } from "../fixtures/sample-terms.mjs";
import { memorySql } from "../helpers/sql";

test("the latest explicit package filing drives the site mirror independently of the site version", async t => {
  const sql = await memorySql(t);
  await migrate(sql);
  const actor = { kind: "agent", id: "muse" } as const;
  const subject = { site_id: fixtureSiteId, source: "Sample disclosure" };
  const filing = (code: string, expected_version: number, source_ref = "financial_package") => ({
    changes: [{ ...subject, entity_type: "tag", expected_version, payload: {
      family: "package", code, source_ref, since: "2026-01-02T10:00:00-07:00",
    } }],
  });
  await assert.rejects(() => applyBatch(sql, actor, "unknown-target", filing("received", 0)), /existing Pipeline/);
  await applyBatch(sql, { kind: "human", id: "editor", role: "contributor" }, "sample-target", {
    changes: [{ ...subject, entity_type: "site", expected_version: 0, payload: { name: "Sample shop", market: "PHX" } }],
  });
  await applyBatch(sql, actor, "old-chip", filing("none", 0, "package_status"));
  const table = { title: "Pipeline", headerRow: 4, headers: ["Site ID", "Package status"],
    rows: [{ row: 5, cells: [fixtureSiteId, "Requested"] }] };
  const planned = async () => planSiteMirror([table], (await loadMirrorRows(sql)).sites).changes.map(c => c.after);
  assert.deepEqual(await planned(), []);
  await applyBatch(sql, actor, "gate", filing("seller_gated", 1));
  assert.deepEqual(await planned(), ["Gated by seller"]);
  await assert.rejects(() => applyBatch(sql, actor, "stale", filing("received", 1)), VersionConflictError);
  await assert.rejects(() => applyBatch(sql, actor, "downgrade", filing("none", 2, "package_status")), /filed package/);
  await applyBatch(sql, actor, "receipt", filing("received", 2));
  assert.equal((await applyBatch(sql, actor, "receipt", filing("received", 2))).replayed, true);
  assert.equal((await readPackageTags(sql, fixtureSiteId)).get(fixtureSiteId)?.version, 3);
  assert.deepEqual(await planned(), ["Received"]);
});
