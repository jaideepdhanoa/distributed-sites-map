import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { importRag, verifyRag } from "../../lib/acquisition/ragIngest";
import { readRagHistory } from "../../lib/acquisition/ragHistory";
import { memorySql } from "../helpers/sql";

const fields = {
  "Changed At (PT)": "2024-11-03 01:20", Site: "Synthetic site", Column: "Fixture field",
  "Old Value": null as string | null, "New Value": "Example change",
};
function change(n: number, replacements: Partial<typeof fields> = {}) {
  const f = {...fields, ...replacements};
  return {eventType:"reported-field-change",
    sourceUrl:"https://docs.google.com/spreadsheets/d/fixture-sheet/edit#gid=7&range=A" + n,
    revision:createHash("sha256").update(JSON.stringify(Object.values(f))).digest("hex"), fields:f};
}

test("preserves distinct source rows and original minutes, rejects conflicts atomically, and pages unmapped history", async t => {
  const sql = await memorySql(t);
  for (const migration of ["040_acquisition_workspace", "046_acquisition_rag_history"])
    await sql.exec(await readFile("db/migrations/" + migration + ".sql", "utf8"));
  const a = change(2), b = change(3), c = change(4, {"Old Value":"  Café  "});
  assert.deepEqual(await verifyRag(sql, [a,b]), {verified:0});
  assert.deepEqual(await importRag(sql, "a-b", [a,b]), {processed:2,replayed:false});
  assert.deepEqual(await importRag(sql, "a-b", [a,b]), {processed:2,replayed:true});
  assert.equal((await importRag(sql, "repeat", [b])).processed, 1);
  await assert.rejects(importRag(sql, "same", [c,c]), /Repeated source row/);
  const conflict = change(2, {"New Value":"Different evidence"});
  await assert.rejects(importRag(sql, "a-b", [conflict]), /different request/);
  await assert.rejects(importRag(sql, "conflict", [c,conflict]), /different historical evidence/);
  assert.deepEqual(await verifyRag(sql, [c,conflict]), {verified:0});
  await importRag(sql, "c", [c]);
  assert.deepEqual(await verifyRag(sql, [a,b,c]), {verified:3});
  const first = await readRagHistory(sql, new URLSearchParams("pageSize=2"));
  assert.deepEqual(first.changes.map(r => r.sourceRow), [4,3]);
  assert.deepEqual(first.changes[0].fields, c.fields);
  assert.equal(first.nextCursor, 3);
  const last = await readRagHistory(sql, new URLSearchParams("pageSize=2&cursor=3"));
  assert.deepEqual(last, {changes:[{sourceRow:2,sourceUrl:a.sourceUrl,fields:a.fields}], nextCursor:null});
  for (const bad of ["pageSize=0","pageSize=51","pageSize=2.1","cursor=1","cursor=2147483648","cursor=3.3"])
    await assert.rejects(readRagHistory(sql, new URLSearchParams(bad)));
  for (const table of ["acq_sites", "acq_sources", "acq_observations", "acq_decisions"])
    assert.deepEqual((await sql.query("SELECT count(*)::int AS n FROM " + table)).rows, [{n:0}]);
});

test("rejects altered revisions, unsupported sources, malformed row locators and dates, and linking directives", async t => {
  const sql = await memorySql(t);
  const r = change(2);
  const invalid = [
    {...r, fields:{...r.fields, "New Value":"Replaced"}}, {...r, siteId:"supplied"}, {...r, eventType:"decision"},
    {...r, sourceUrl:r.sourceUrl.replace("docs.google.com","docs.google.com.example.test")},
    {...r, sourceUrl:r.sourceUrl.replace("&range=A2","&range=A2:B5")},
    {...r, sourceUrl:r.sourceUrl.replace("A2","A02")}, change(1), change(2147483648),
    change(2, {"Changed At (PT)":"2025-02-29 10:00"}), change(2, {"Changed At (PT)":"2025-03-10 26:00"}),
  ];
  for (const row of invalid) await assert.rejects(verifyRag(sql, [row]), /historical|invalid/i);
});
