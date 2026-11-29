import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import type { QueryResultRow } from "pg";
import type { Sql } from "../lib/actions/db";
import { migrate } from "../lib/actions/migrate";
import { attachSnapshotPhotos, photoValidators, readStoredPhoto, storePhoto } from "../lib/photos/store";
import { publishSnapshot } from "../lib/snapshot/store";
import { memorySql } from "./helpers/sql";

const hash = "a".repeat(64);
const name = "e".repeat(20) + ".jpg";

test("GET validators compare complete content tags and accept a weak tag or an existing resource wildcard", () => {
  assert.deepEqual(photoValidators(null), []);
  assert.deepEqual(photoValidators(`"other", W/"${hash}"`), [hash]);
  assert.deepEqual(photoValidators(" * "), ["*"]);
  assert.deepEqual(photoValidators(`prefix"${hash}", W/"${hash}x", "${hash}"suffix`), []);
});

test("a replacement and rollback each return current bytes while matching validators read no blob data", async t => {
  const sql = await memorySql(t);
  await migrate(sql);
  async function publish(version: number) {
    const body = Buffer.from([255,216,255,224,0,16,74,70,73,70,0,version,255,217]);
    const sha256 = await storePhoto(sql, body, { bytes: body.length, md5: createHash("md5").update(body).digest("hex") });
    const snapshot = await publishSnapshot(sql, {
      sourceRunId: "fixture-" + version, workbookModifiedAt: null, gitSha: "fixture",
      files: [{ name: "funnel.json", body: JSON.stringify({version}) }],
    }, (db, id) => attachSnapshotPhotos(db, id, [{ name, sha256 }]));
    return { id: snapshot.id, sha256, body };
  }
  const before = await publish(1);
  const after = await publish(2);
  let transferred = 0;
  const monitored: Sql = {
    async query<T extends QueryResultRow>(text: string, values?: unknown[]) {
      const result = await sql.query<T>(text, values);
      for (const row of result.rows) if (row.chunk) transferred += row.chunk.length;
      return result;
    },
    exec: sql.exec,
  };
  const read = (revision: string, validators: string[], key = name) =>
    readStoredPhoto(fn => fn(monitored), revision, key, validators);
  for (const match of [[after.sha256], ["*"]]) {
    const result = await read(after.id, match);
    assert.equal(result?.stream, null);
    assert.equal(result?.sha256, after.sha256);
  }
  assert.equal(await read(after.id, ["*"], "f".repeat(20) + ".jpg"), null);
  assert.equal(transferred, 0);
  for (const [active, cached] of [[after,before], [before,after]]) {
    const changed = await read(active.id, [cached.sha256]);
    assert.ok(changed?.stream);
    assert.equal(changed.sha256, active.sha256);
    assert.deepEqual(Buffer.from(await new Response(changed.stream).arrayBuffer()), active.body);
  }
  assert.equal(transferred, before.body.length + after.body.length);
});
