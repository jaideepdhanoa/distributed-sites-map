import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createWithReceipt } from "../../lib/actions/createReceipt";
import { createNote, editNote, listNotes } from "../../lib/actions/notes";
import { migrate } from "../../lib/actions/migrate";
import { operatingNoteBody, operatingNotePrefix, readOperatingNote } from "../../lib/selection/operatingReviewNote";
import { memorySql } from "../helpers/sql";

test("distributed shadow notes replay safe retries, append a scoped correction, and preserve existing records and role boundaries", async t => {
  const sql = await memorySql(t);
  await migrate(sql);
  const enabled = process.env.NEXT_PUBLIC_DISTRIBUTED_OPERATING_REVIEW;
  t.after(() => {
    if (enabled === undefined) delete process.env.NEXT_PUBLIC_DISTRIBUTED_OPERATING_REVIEW;
    else process.env.NEXT_PUBLIC_DISTRIBUTED_OPERATING_REVIEW = enabled;
  });
  const target = {targetKind: "deal" as const, targetId: "PIPE-PHX-9876", authorId: "fixture-reviewer"};
  const lookup = (kind: string, id: string) => kind === "deal" && id === target.targetId ?
    {kind: "pipeline", deal_id: target.targetId} : null;
  const finding = {criterion: "flood", status: "conditional", scope: {kind: "site"}, detail: "Determine whether the drainage plan protects the service entrance.",
    source: "Illustrative drainage plan", asOf: "2026-02-01"} as const;
  const body = operatingNoteBody(finding);
  delete process.env.NEXT_PUBLIC_DISTRIBUTED_OPERATING_REVIEW;
  await assert.rejects(createNote(sql, {...target, body}, lookup), /unavailable/);
  const ordinary = await createNote(sql, {...target, body: "Existing screening determination."}, lookup);
  process.env.NEXT_PUBLIC_DISTRIBUTED_OPERATING_REVIEW = "1";
  await assert.rejects(createNote(sql, {...target, body: operatingNotePrefix + "{}"}, lookup), /scope, source and date/);
  await assert.rejects(createNote(sql, {...target, body}, () => ({kind:"pipeline", deal_id:target.targetId, pipelineTrack:"service"})), /unavailable/);
  await assert.rejects(createNote(sql, {...target, body}, (kind) => kind === "deal" ?
    {kind:"pipeline", deal_id:target.targetId, universe_id:"PHX-U9300"} : {land_only:true}), /unavailable/);
  const request = new Request("https://example.test/api/actions/notes", {headers: {"Idempotency-Key": randomUUID()}});
  const save = () => createWithReceipt(sql, request, target.authorId, {body}, tx => createNote(tx, {...target, body}, lookup));
  const record = await save();
  assert.equal((await save()).id, record.id);
  const corrected = operatingNoteBody({...finding, status: "supported", source: "Reviewed entrance detail", asOf: "2026-03-01"});
  await assert.rejects(editNote(sql, {id: record.id, actorId: target.authorId, body: corrected}), /new operating review/);
  await assert.rejects(editNote(sql, {id: ordinary.id, actorId: target.authorId, body}), /new operating review/);
  await createNote(sql, {...target, body: corrected}, lookup);
  const notes = await listNotes(sql, target.targetKind, target.targetId);
  assert.deepEqual(notes.map(n => readOperatingNote(n.body)?.status), [undefined, "conditional", "supported"]);
  assert.equal(notes[0].body, ordinary.body);
  assert.equal(notes[1].authorId, target.authorId);
});
