import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { memorySql } from "../helpers/sql";
import { createWithReceipt } from "../../lib/actions/createReceipt";
import { createNote, deleteNote, editNote } from "../../lib/actions/notes";
import { migrate } from "../../lib/actions/migrate";
import type { Sql } from "../../lib/actions/db";
import { groundObservationBody, groundObservationTarget, readGroundObservation, validateGroundObservationNote, type GroundObservation } from "../../lib/spaces/groundObservationNote";
import { reviewBody } from "../../lib/spaces/optionReview";
import { checkObservationId, loadGroundObservations } from "../../lib/spaces/groundObservationStore";

const site = "WB-PHX-9876";
const observation: GroundObservation = {
  id: "dff6c862-faf4-491e-a59c-3a48ea669568",
  area: "North apron", revision: "unassessed",
  source: { kind: "operator", date: "2025-01-04", reference: "Synthetic site walk", permission: "permitted" },
  finding: "candidate", detail: "Measure usable apron depth when the service queue forms.",
};

test("new areas round-trip without a drawing; invalid or wrong-target notes cannot enter the evidence overlay", () => {
  const body = groundObservationBody(observation);
  assert.deepEqual(readGroundObservation(body), observation);
  assert.deepEqual(groundObservationTarget(site), { targetKind: "site", targetId: site });
  assert.equal(groundObservationTarget("PIPE-LAS-9876")?.targetKind, "deal");
  assert.equal(groundObservationTarget("LAS-U9876")?.targetKind, "site");
  assert.equal(groundObservationTarget("LAND-LAS-9876"), null);
  assert.throws(() => validateGroundObservationNote(body, "deal", site));
  assert.throws(() => validateGroundObservationNote(body, "site", site, "parent"));
  assert.throws(() => validateGroundObservationNote("Ground observation v1\n{}", "site", site));
  assert.doesNotThrow(() => validateGroundObservationNote(body, "site", site));
  assert.equal(readGroundObservation("ordinary note"), null);
});

test("the private loader preserves independent observations, author and timestamps, and skips invalid rows", async () => {
  const body = groundObservationBody(observation);
  const base = { target_id: site, target_kind: "site", id: "example-note", body, author_id: "reviewer",
    created_at: new Date("2025-01-05T01:00:00Z"), updated_at: null };
  const revised = { ...observation, id: "dff6c862-faf4-491e-a59c-3a48ea669569", detail: "Check exit clearance on the other approach." };
  const db = { query: async (query: string, values: unknown[]) => {
    assert.match(query, /deleted_at IS NULL/);
    assert.match(query, /parent_id IS NULL/);
    assert.deepEqual(values[0], [site]);
    return { rows: [base, { ...base, id: "example-2", body: groundObservationBody(revised) },
      { ...base, body: "Ground observation v1\n{}" }, { ...base, target_kind: "deal" }] };
  } } as unknown as Sql;
  const rows = (await loadGroundObservations(db, [site, site, "unknown"])).get(site) || [];
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0].audit, { noteId: "example-note", author: "reviewer", siteId: site, recordedAt: "2025-01-05T01:00:00.000+00:00" });
  assert.equal(rows[1].detail, revised.detail);
});

test("reusing another capture's observation ID cannot replace its evidence", async () => {
  const body = groundObservationBody(observation);
  const db = { query: async (sql: string) => ({ rows: sql.includes("FROM notes") ? [{ author_id: "first", body }] : [] }) } as unknown as Sql;
  await checkObservationId(db, site, body, "first");
  await assert.rejects(checkObservationId(db, site, body, "second"), /already in use/);
  await assert.rejects(checkObservationId(db, site, groundObservationBody({ ...observation, detail: "Changed claim" }), "first"), /already in use/);
});

test("an authenticated-record write replays its receipt, loads from Neon notes, and honors corrections and deletion", async t => {
  const sql = await memorySql(t);
  await migrate(sql);
  const target = { targetKind: "site" as const, targetId: site, authorId: "example-contributor" };
  const lookup = (kind: string, id: string) => kind === "site" && id === site ? { site_id: site } : null;
  const body = groundObservationBody(observation);
  const request = new Request("https://example.test/api/actions/notes", { headers: { "Idempotency-Key": randomUUID() } });
  const save = () => createWithReceipt(sql, request, target.authorId, { body }, tx => createNote(tx, { ...target, body }, lookup));
  const note = await save();
  assert.equal((await save()).id, note.id);
  const rows = () => loadGroundObservations(sql, [site]).then(map => map.get(site) || []);
  assert.equal((await rows()).length, 1);
  assert.equal((await rows())[0].audit.author, target.authorId);
  const corrected = groundObservationBody({ ...observation, detail: "Measure the angled approach before counting the apron." });
  await editNote(sql, { id: note.id, actorId: target.authorId, body: corrected });
  assert.ok((await rows())[0].audit.editedAt);
  assert.match((await rows())[0].detail, /angled approach/);
  await deleteNote(sql, { id: note.id, actorId: target.authorId });
  assert.deepEqual(await rows(), []);
  const legacy = await createNote(sql, { ...target, body: reviewBody({
    disposition: "Keep for diligence", option: "retain", area: "North apron", revision: "abcdef012345",
    frame: "0123456789abcdef", reason: "An earlier team measurement is on file.",
    measured: { source: "Synthetic field notes", stalls: 3 },
  }) }, lookup);
  const leads = await rows();
  assert.equal(leads.length, 1);
  assert.equal(leads[0].audit.noteId, legacy.id);
  assert.equal(leads[0].revision, "abcdef012345");
  assert.equal(leads[0].source.permission, "reference-only");
  assert.equal(leads[0].stalls, undefined);
});
