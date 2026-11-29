import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { migrate } from "../../lib/actions/migrate";
import { contentSha256 } from "../../lib/snapshot/pack";
import { generatedContentHash, hashFileDigests } from "../../lib/snapshot/hash";
import { liveContentHash, publishSnapshot } from "../../lib/snapshot/store";
import { memorySql } from "../helpers/sql";

const files = [
  { name: "b.json", body: "{}\n" },
  { name: "a.json", body: "[]" },
];

test("the content hash is the ordered file digests", () => {
  const forward = generatedContentHash(files);
  const backward = generatedContentHash([...files].reverse());
  assert.equal(forward, backward);
  assert.equal(
    forward,
    hashFileDigests(files.map((file) => ({ name: file.name, sha256: contentSha256(file.body) }))),
  );
  assert.notEqual(forward, generatedContentHash([{ name: "a.json", body: "[]" }]));
  assert.equal(forward.length, 64);
});

test("the python hash matches the snapshot hash and skips other files", () => {
  const dir = mkdtempSync(join(tmpdir(), "snapshot-hash-"));
  try {
    writeFileSync(join(dir, "b.json"), "{}\n");
    writeFileSync(join(dir, "a.json"), "[]");
    writeFileSync(join(dir, "notes.txt"), "skip");
    writeFileSync(join(dir, ".hidden.json"), "{}");
    const ran = spawnSync("python3", ["scripts/snapshot_hash.py", dir], { encoding: "utf8" });
    assert.equal(ran.status, 0, ran.stderr);
    assert.equal(ran.stdout.trim(), generatedContentHash(files));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the live snapshot hash matches the files that were published", async () => {
  const sql = await memorySql();
  await migrate(sql);
  assert.equal(await liveContentHash(sql), null);
  await publishSnapshot(sql, {
    sourceRunId: "run-1",
    workbookModifiedAt: null,
    gitSha: "abc",
    files,
  });
  assert.equal(await liveContentHash(sql), generatedContentHash(files));
  await publishSnapshot(sql, {
    sourceRunId: "run-2",
    workbookModifiedAt: null,
    gitSha: "def",
    files: [{ name: "a.json", body: "[1]" }],
  });
  assert.equal(
    await liveContentHash(sql),
    generatedContentHash([{ name: "a.json", body: "[1]" }]),
  );
});

test("an inactive photo store compares the actual restored live text offline, including a rolled-back digest", t => {
  const dir = mkdtempSync(join(tmpdir(), "snapshot-offline-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const previous = join(dir, "data/source/previous");
  const generated = join(dir, "data/generated");
  mkdirSync(previous, { recursive: true });
  mkdirSync(generated, { recursive: true });
  for (const item of files) writeFileSync(join(generated, item.name), item.body);
  const plan = join(dir, "protected-plan.json");
  const hash = generatedContentHash(files);
  for (const [digest, unchanged] of [[hash, true], ["0".repeat(64), false]] as const) {
    writeFileSync(join(previous, "live-revision.json"), JSON.stringify({ textHash: digest, photosActive: false }));
    const receipt = join(dir, "receipt");
    writeFileSync(receipt, "");
    const result = spawnSync(process.execPath, [
      "--import", require.resolve("tsx"), join(process.cwd(), "scripts/snapshot-match.ts"), "--prepare", plan,
    ], {
      cwd: dir, encoding: "utf8",
      env: { ...process.env, NEON_DATABASE_URL: "unused-no-connection", GOOGLE_SERVICE_ACCOUNT_JSON: "",
        TSX_TSCONFIG_PATH: join(process.cwd(), "tsconfig.json"), GITHUB_OUTPUT: receipt },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(receipt, "utf8"), `unchanged=${unchanged}\ntext_unchanged=${unchanged}\n`);
    assert.deepEqual(JSON.parse(readFileSync(plan, "utf8")), { textHash: hash, photos: null });
    assert.equal(statSync(plan).mode & 0o777, 0o600);
  }
});
