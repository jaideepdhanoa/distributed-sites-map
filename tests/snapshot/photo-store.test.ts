import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import type { QueryResultRow } from "pg";
import type { Sql } from "../../lib/actions/db";
import { migrate } from "../../lib/actions/migrate";
import { attachSnapshotPhotos, photoStoreEnabled, storedPhotoStream, storePhoto } from "../../lib/photos/store";
import { generatedContentHash } from "../../lib/snapshot/hash";
import { compareLiveRevision, prepareRevision } from "../../scripts/snapshot-revision";
import { publishSnapshot, selectLive } from "../../lib/snapshot/store";
import { collectLivePhotoEvidence } from "../../scripts/live-photo-evidence";
import { driveMetadataResponse, referencedSources, stagePhotos, summarizePlan } from "../../scripts/private-photo-plan";
import { memorySql } from "../helpers/sql";

async function readStoredPhoto(sql: Sql, id: string, key: string): Promise<Buffer | null> {
  const stream = await storedPhotoStream(fn => fn(sql), id, key);
  return stream ? Buffer.from(await new Response(stream).arrayBuffer()) : null;
}

const body = Buffer.from([255,216,255,224,0,16,74,70,73,70,0,1,255,217]);
const name = "00000000000000000000.jpg";
const md5 = createHash("md5").update(body).digest("hex");
const sha256 = createHash("sha256").update(body).digest("hex");
const input = { sourceRunId: "fixture", workbookModifiedAt: null, gitSha: "fixture", files: [{ name: "funnel.json", body: "{}" }] };

test("exact bytes, deduplication, atomic activation and one prior revision", async t => {
  const sql = await memorySql(t);
  assert.equal(await photoStoreEnabled(sql), false);
  await migrate(sql);
  assert.equal(await photoStoreEnabled(sql), false);
  const meta = { bytes: body.length, sha256, md5 };
  await assert.rejects(() => storePhoto(sql, body, { ...meta, sha256: "0".repeat(64) }), /checksum/);
  assert.equal(await storePhoto(sql, body, meta), sha256);
  assert.equal(await storePhoto(sql, body, meta), sha256);
  assert.equal((await sql.query("SELECT COUNT(*)::int AS n FROM snapshot_photo_blobs")).rows[0].n, 1);
  const publish = () => publishSnapshot(sql, input, (db, id) => attachSnapshotPhotos(db, id, [{ name, sha256 }]));
  const first = await publish();
  const second = await publish();
  assert.equal(await photoStoreEnabled(sql), true);
  assert.deepEqual(await readStoredPhoto(sql, first.id, name), body);
  await assert.rejects(() => publishSnapshot(sql, input, (db, id) => attachSnapshotPhotos(db, id, [{ name, sha256: "a".repeat(64) }])));
  assert.equal((await selectLive(sql))?.id, second.id);
  assert.deepEqual(await readStoredPhoto(sql, second.id, name), body);
  const third = await publish();
  assert.deepEqual(await readStoredPhoto(sql, third.id, name), body);
  assert.deepEqual(await readStoredPhoto(sql, second.id, name), body);
  assert.equal(await readStoredPhoto(sql, first.id, name), null);
  assert.equal(await readStoredPhoto(sql, third.id, "outside.jpg"), null);
});

test("approved scope changes with referenced source bytes and deduplicates aliases", () => {
  const image = { name, fileId: "synthetic-drive-id", bytes: body.length, md5, sha256 };
  const out = summarizePlan([image, { ...image, name: "10000000000000000000.jpg" }]);
  assert.equal(out.references, 2);
  assert.equal(out.sourceBytes, body.length * 2);
  assert.equal(out.maximumUniqueBytes, body.length);
  assert.notEqual(out.planDigest, summarizePlan([{ ...image, bytes: body.length + 1 }]).planDigest);
});

test("partial staging remains invisible and retries reuse the committed bytes", async t => {
  const sql = await memorySql(t);
  await migrate(sql);
  const active = await publishSnapshot(sql, input);
  await storePhoto(sql, body, { bytes: body.length, sha256, md5 });
  assert.equal(await readStoredPhoto(sql, active.id, name), null);
  assert.equal(await photoStoreEnabled(sql), false);
  await assert.rejects(() => storePhoto(sql, body, { bytes: body.length + 1, sha256, md5 }));
  await sql.exec("BEGIN");
  await attachSnapshotPhotos(sql, active.id, [{ name, sha256 }]);
  await sql.exec("COMMIT");
  assert.deepEqual(await readStoredPhoto(sql, active.id, name), body);
});


test("only currently published references are admitted from the private photo index", () => {
  const id = "synthetic-active-fixture";
  const oldId = "synthetic-archived-fixture";
  const key = (v: string) => createHash("sha256").update(v).digest("hex").slice(0, 20) + ".jpg";
  const source = { name: "photo-sources.json", body: JSON.stringify({ [key(id)]: id, [key(oldId)]: oldId }) };
  const active = { name: "sites.geojson", body: JSON.stringify({ image: "/api/data/photos/" + key(id) }) };
  const previous = { name: "workbook-build-state.json", body: JSON.stringify({ archive: "/api/data/photos/" + key(oldId) }) };
  assert.deepEqual(referencedSources([source, active, previous]), [{ name: key(id), fileId: id }]);
  assert.throws(() => referencedSources([{ ...source, body: "{}" }, active]), /cover all referenced images/);
});


test("a large private image streams exact bytes with bounded database reads and backpressure", async t => {
  const sql = await memorySql(t);
  await migrate(sql);
  const image = Buffer.alloc(8_019_808, 0x5a);
  body.copy(image);
  const digest = createHash("sha256").update(image).digest("hex");
  await storePhoto(sql, image, { bytes: image.length, md5: createHash("md5").update(image).digest("hex"), sha256: digest });
  const active = await publishSnapshot(sql, input, (db, id) => attachSnapshotPhotos(db, id, [{ name, sha256: digest }]));
  let reads = 0;
  let largest = 0;
  const monitored: Sql = {
    async query<T extends QueryResultRow>(text: string, values?: unknown[]) {
      const result = await sql.query<T>(text, values);
      for (const row of result.rows) if (row.chunk) {
        reads++;
        largest = Math.max(largest, row.chunk.length);
      }
      return result;
    },
    exec: sql.exec,
  };
  const stream = await storedPhotoStream(fn => fn(monitored), active.id, name);
  assert.ok(stream);
  assert.equal(reads, 1);
  const response = new Response(stream);
  assert.equal(response.headers.has("content-length"), false);
  const reader = response.body!.getReader();
  const streamed = createHash("sha256");
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    assert.ok(value.length <= 256 * 1024);
    size += value.length;
    streamed.update(value);
  }
  assert.equal(largest, 256 * 1024);
  assert.equal(reads, Math.ceil(image.length / largest));
  assert.equal(size, image.length);
  assert.equal(streamed.digest("hex"), digest);
  const readsBeforeCancel = reads;
  const abandoned = (await storedPhotoStream(fn => fn(monitored), active.id, name))!.getReader();
  await abandoned.read();
  await abandoned.cancel();
  assert.equal(reads, readsBeforeCancel + 1);
});


test("a signed-in overlay can reference an eligible workbook source or a visibility-approved private source", () => {
  const key = (v: string) => createHash("sha256").update(v).digest("hex").slice(0, 20) + ".jpg";
  const fromBook = "synthetic-workbook-overlay";
  const fromOverlay = "synthetic-overlay-only";
  const path = (id: string) => "/api/data/photos/" + key(id);
  const views = [{ photos: [{ view_url: path(fromBook) }, { view_url: path(fromOverlay), file_id: fromOverlay, visibility: "map" }] }];
  const live = collectLivePhotoEvidence(views);
  const files = [{ name: "photo-sources.json", body: JSON.stringify({ [key(fromBook)]: fromBook }) }];
  assert.deepEqual(new Set(referencedSources(files, live).map(s => s.fileId)), new Set([fromBook, fromOverlay]));
  const privateOnly = collectLivePhotoEvidence([{ view_url: path(fromOverlay), file_id: fromOverlay, visibility: "drive_only" }]);
  assert.throws(() => referencedSources(files, privateOnly), /Missing: 1/);
});

test("unchanged text follows the live photo revision across edits, interrupted staging, and rollback", async t => {
  const sql = await memorySql(t);
  await migrate(sql);
  const textHash = generatedContentHash(input.files);
  const source = { name, fileId: "example-image", bytes: body.length, md5, sha256 };

  let reads = 0;
  const inactive = await prepareRevision(sql, textHash, async () => { reads++; return [source]; });
  assert.deepEqual(inactive, { textHash, photos: null });
  assert.equal(reads, 0);
  const first = await publishSnapshot(sql, input);
  assert.deepEqual(await compareLiveRevision(sql, inactive, first.id), { unchanged: true, textMatches: true });

  await storePhoto(sql, body, source);
  await attachSnapshotPhotos(sql, first.id, [{ name, sha256 }]);
  await assert.rejects(compareLiveRevision(sql, inactive), /activation changed/);
  const checked = await prepareRevision(sql, textHash, async () => { reads++; return [source]; });
  assert.equal(reads, 1);
  assert.deepEqual(await compareLiveRevision(sql, checked), { unchanged: true, textMatches: true });
  assert.deepEqual(await stagePhotos(sql, [source, { ...source, name: "10000000000000000000.jpg", sha256: undefined }], ""), [
    { name, sha256 }, { name: "10000000000000000000.jpg", sha256 },
  ]);

  const changed = Buffer.from(body);
  changed[11] ^= 1;
  const next = {
    ...source, sha256: createHash("sha256").update(changed).digest("hex"),
    md5: createHash("md5").update(changed).digest("hex"),
  };
  const nextRevision = { textHash, photos: [next] };
  assert.deepEqual(await compareLiveRevision(sql, nextRevision), { unchanged: false, textMatches: true });
  assert.deepEqual(await compareLiveRevision(sql, { textHash, photos: [{ ...next, sha256: undefined }] }), { unchanged: false, textMatches: true });
  await storePhoto(sql, changed, next);
  assert.deepEqual(await compareLiveRevision(sql, nextRevision), { unchanged: false, textMatches: true });
  const staged = await stagePhotos(sql, [next], "");
  const second = await publishSnapshot(sql, input, (db, id) => attachSnapshotPhotos(db, id, staged));
  assert.deepEqual(await compareLiveRevision(sql, nextRevision, second.id), { unchanged: true, textMatches: true });
  assert.deepEqual(await compareLiveRevision(sql, nextRevision, first.id), { unchanged: false, textMatches: true });
  assert.deepEqual(await readStoredPhoto(sql, first.id, name), body);
  assert.deepEqual(await readStoredPhoto(sql, second.id, name), changed);

  await sql.exec("BEGIN");
  await sql.query("UPDATE snapshots SET status='archived' WHERE id=$1", [second.id]);
  await sql.query("UPDATE snapshots SET status='live' WHERE id=$1", [first.id]);
  await sql.exec("COMMIT");
  assert.deepEqual(await compareLiveRevision(sql, nextRevision), { unchanged: false, textMatches: true });
  assert.deepEqual(await compareLiveRevision(sql, checked), { unchanged: true, textMatches: true });
  assert.deepEqual(await compareLiveRevision(sql, { ...checked, textHash: "0".repeat(64) }), { unchanged: false, textMatches: false });

  // A rollback to a revision with no approved copy leaves only archived photo refs.
  const noPhotos = await publishSnapshot(sql, input);
  const archivedOnly = await prepareRevision(sql, textHash, async () => assert.fail("Inactive storage read Drive."));
  assert.deepEqual(archivedOnly, inactive);
  assert.deepEqual(await compareLiveRevision(sql, archivedOnly, noPhotos.id), { unchanged: true, textMatches: true });
});

test("Drive metadata retries transient failures within bounds and returns permanent failures immediately", async () => {
  const waits: number[] = [];
  let calls = 0;
  const request = async () => {
    calls++;
    if (calls === 1) return new Response(null, { status: 429, headers: { "retry-after": "30" } });
    if (calls === 2) throw new Error("temporary outage");
    return new Response(null, { status: 200 });
  };
  assert.equal((await driveMetadataResponse(request, async ms => { waits.push(ms); })).status, 200);
  assert.equal(calls, 3);
  assert.deepEqual(waits, [5000, 500]);
  calls = 0;
  const denied = await driveMetadataResponse(async () => {
    calls++;
    return new Response(null, { status: 403 });
  }, async () => assert.fail("Permission errors must not retry."));
  assert.equal(denied.status, 403);
  assert.equal(calls, 1);
  calls = 0;
  const unavailable = await driveMetadataResponse(async () => {
    calls++;
    return new Response(null, { status: 503 });
  }, async () => {});
  assert.equal(unavailable.status, 503);
  assert.equal(calls, 3);
});
