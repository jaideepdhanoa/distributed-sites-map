import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { displayNote } from "../../lib/changes/site";
import { loadCommsSnapshot } from "../../lib/commsLoad";
import { loadNdaSnapshot } from "../../lib/ndaLoad";
import { loadOpenLoops } from "../../lib/openLoopsLoad";
import { sourcePhoto } from "../../lib/photos/source";
import {
  installSnapshotForTests, readGeneratedOptional, readGeneratedText, resetSnapshotForTests,
  snapshotStatus, SnapshotUnavailable,
} from "../../lib/snapshot/read";
import { loadTagBackfill } from "../../lib/tags/backfill";

test("production and preview only serve private snapshot text and stored photos", async (t) => {
  const cwd = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "synthetic-hosted-data-"));
  const env = new Map(["SNAPSHOT_READ", "VERCEL_ENV", "GOOGLE_SERVICE_ACCOUNT_JSON"].map(name => [name, process.env[name]]));
  t.after(() => {
    resetSnapshotForTests();
    process.chdir(cwd);
    for (const [name, value] of env) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(root, { recursive: true, force: true });
  });
  process.chdir(root);
  process.env.SNAPSHOT_READ = "off";
  delete process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  const disk = JSON.stringify({ source: "synthetic-disk" });
  const photo = "0123456789abcdefabcd.png";
  mkdirSync("data/generated/photos", { recursive: true });
  mkdirSync("data/fixtures", { recursive: true });
  for (const part of ["comms", "nda", "open-loops"]) {
    writeFileSync(`data/fixtures/${part}.json`, disk);
  }
  writeFileSync("data/generated/funnel.json", disk);
  writeFileSync("data/generated/sites.geojson", disk);
  writeFileSync("data/note_rewrites.json", JSON.stringify({ notes: {}, deals: { "raw sample": "disk-only rule" } }));
  writeFileSync(join("data/generated/photos", photo), Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 0]));

  delete process.env.VERCEL_ENV;
  assert.equal((await sourcePhoto(photo))?.source, "local");
  assert.equal(await sourcePhoto(photo, true), null);

  for (const environment of ["production", "preview"]) {
    process.env.VERCEL_ENV = environment;
    resetSnapshotForTests();
    assert.throws(() => readGeneratedText("funnel.json"), SnapshotUnavailable);
    assert.equal(readGeneratedOptional("funnel.json"), undefined);
    for (const load of [loadCommsSnapshot, loadNdaSnapshot, loadOpenLoops]) assert.throws(load, SnapshotUnavailable);
    assert.equal(snapshotStatus().snapshot_source, "unavailable");
    assert.equal(displayNote("raw sample", "Previously filtered sample"), "Previously filtered sample");

    installSnapshotForTests({ id: "sample-old", createdAt: "2026-01-01", files: { "funnel.json": "{}" } });
    assert.equal(readGeneratedText("funnel.json"), "{}");
    assert.equal(snapshotStatus().snapshot_source, "database");
    await assert.rejects(loadTagBackfill(null), SnapshotUnavailable);
    const body = JSON.stringify({ source: "sample-snapshot" });
    installSnapshotForTests({
      id: "sample-live", createdAt: "2026-01-02", files: {
        "deals.geojson": '{"features":[]}',
        "sites.geojson": '{"features":[]}',
        "nda.json": body,
        "open-loops.json": body,
        "comms.json": body,
        "note-rewrites.json": JSON.stringify({ notes: {}, deals: { "raw sample": "Private-source test result" } }),
      },
    });
    await loadTagBackfill(null);
    assert.equal(loadNdaSnapshot().source, "sample-snapshot");
    assert.equal(loadCommsSnapshot().source, "sample-snapshot");
    assert.equal(loadOpenLoops().source, "sample-snapshot");
    assert.equal(displayNote("raw sample"), "Private-source test result");
    assert.throws(() => readGeneratedText("note-rewrites.json"), /not a public snapshot file/);
    assert.equal(await sourcePhoto(photo), null);
    assert.equal(await sourcePhoto(photo, true), null);
  }
});
