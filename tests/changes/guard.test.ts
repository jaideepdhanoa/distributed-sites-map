import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { migrate } from "../../lib/actions/migrate";
import { assertPreviewTarget, assertProductionDiff, assertWorkbookImportAllowed } from "../../lib/changes/guard";
import { memorySql } from "../helpers/sql";

const KEYS = [
  "VERCEL_ENV",
  "GITHUB_ACTIONS",
  "CI",
  "ALLOW_PRODUCTION_MIGRATE",
  "GITHUB_EVENT_NAME",
  "NEON_DATABASE_URL",
  "NEON_PRODUCTION_HOST",
  "NEON_BRANCH",
  "GITHUB_REF",
  "GITHUB_WORKFLOW",
] as const;

test("migrations and the shadow job refuse production from CI and preview", async () => {
  const saved = new Map<string, string | undefined>(KEYS.map((key) => [key, process.env[key]]));
  const prod = "postgres://role:secret-value@prod.example.test/neondb";
  const preview = "postgres://role:secret-value@preview.example.test/neondb";
  const restore = () => {
    for (const key of KEYS) {
      const value = saved.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  try {
    for (const key of KEYS) delete process.env[key];
    process.env.GITHUB_ACTIONS = "true";
    process.env.NEON_DATABASE_URL = prod;

    const refused = await memorySql();
    await assert.rejects(() => migrate(refused, { connectionString: prod }), (error: unknown) => {
      const message = error instanceof Error ? error.message : "";
      assert.match(message, /Refusing to migrate the production database/);
      assert.equal(message.includes("secret-value"), false);
      return true;
    });
    const untouched = await refused.query<{ name: string | null }>("SELECT to_regclass('public.events') AS name");
    assert.equal(untouched.rows[0]?.name, null);

    const previewFromCi = await memorySql();
    const appliedPreview = await migrate(previewFromCi, { connectionString: preview });
    assert.ok(appliedPreview.includes("009_events.sql"));

    const skipped = await memorySql();
    assert.deepEqual(await migrate(skipped, { connectionString: prod, onProduction: "skip" }), []);
    const stillMissing = await skipped.query<{ name: string | null }>("SELECT to_regclass('public.events') AS name");
    assert.equal(stillMissing.rows[0]?.name, null);

    delete process.env.GITHUB_ACTIONS;
    process.env.VERCEL_ENV = "production";
    const runtime = await memorySql();
    assert.deepEqual(await migrate(runtime, { connectionString: preview }), []);

    delete process.env.VERCEL_ENV;
    process.env.VERCEL_ENV = "preview";
    await assert.rejects(async () => migrate(await memorySql(), { connectionString: prod }), /Refusing to migrate the production database/);
    const previewRequest = await memorySql();
    assert.deepEqual(await migrate(previewRequest, { connectionString: prod, onPreview: "skip" }), []);
    const previewUntouched = await previewRequest.query<{ name: string | null }>("SELECT to_regclass('public.events') AS name");
    assert.equal(previewUntouched.rows[0]?.name, null);

    delete process.env.VERCEL_ENV;
    assert.throws(() => assertPreviewTarget(preview, "backfill"), /NEON_BRANCH is preview/);
    process.env.NEON_BRANCH = "preview";
    assert.throws(() => assertPreviewTarget(preview, "diff"), /NEON_PRODUCTION_HOST is not set/);
    process.env.NEON_PRODUCTION_HOST = "prod.example.test";
    assert.doesNotThrow(() => assertPreviewTarget(preview, "diff"));
    assert.throws(() => assertPreviewTarget(prod, "backfill"), (error: unknown) => {
      const message = error instanceof Error ? error.message : "";
      assert.match(message, /Refusing to backfill the production database/);
      assert.equal(message.includes("secret-value"), false);
      return true;
    });
    process.env.VERCEL_ENV = "preview";
    assert.throws(() => assertPreviewTarget(preview, "backfill"), /Refusing to backfill from Vercel/);

    delete process.env.VERCEL_ENV;
    delete process.env.GITHUB_ACTIONS;
    process.env.ALLOW_PRODUCTION_MIGRATE = "1";
    process.env.GITHUB_EVENT_NAME = "workflow_dispatch";
    const manual = await memorySql();
    const applied = await migrate(manual, { connectionString: prod });
    assert.ok(applied.includes("009_events.sql"));

    delete process.env.ALLOW_PRODUCTION_MIGRATE;
    delete process.env.GITHUB_EVENT_NAME;
    delete process.env.VERCEL_ENV;
    assert.throws(() => assertWorkbookImportAllowed(prod), /Workbook sync job on main/);
    process.env.GITHUB_REF = "refs/heads/main";
    process.env.GITHUB_WORKFLOW = "Workbook sync";
    assert.doesNotThrow(() => assertWorkbookImportAllowed(prod));
    process.env.GITHUB_WORKFLOW = "Shadow import";
    assert.doesNotThrow(() => assertWorkbookImportAllowed(prod));
    process.env.GITHUB_WORKFLOW = "Workbook sync";
    process.env.VERCEL_ENV = "preview";
    assert.throws(() => assertWorkbookImportAllowed(prod), /from Vercel/);
    delete process.env.VERCEL_ENV;
    assert.throws(() => assertProductionDiff(preview), /not production/);
    assert.doesNotThrow(() => assertProductionDiff(prod));
  } finally {
    restore();
  }
});

test("retrying the charging tables migration preserves a selected revision", async () => {
  const db = await memorySql();
  const schema = readFileSync("db/migrations/036_charging_cases.sql", "utf8");
  await db.exec(schema);
  const caseId = "00000000-0000-4000-8000-000000000001";
  const requestId = "00000000-0000-4000-8000-000000000002";
  await db.query(
    `INSERT INTO charging_case_revisions
       (site_id, case_id, revision, request_id, name, author, model_version, source_revision, selection_intent, inputs, result)
     VALUES ('sample', $1, 1, $2, 'Example', 'fixture', '1', '1', true, '{}', '{}')`,
    [caseId, requestId],
  );
  await db.query("INSERT INTO charging_site_case VALUES ('sample', $1, 1)", [caseId]);
  await db.exec(schema);
  const selected = await db.query<{ name: string }>(
    "SELECT name FROM charging_site_case JOIN charging_case_revisions USING (site_id, case_id, revision)",
  );
  assert.deepEqual(selected.rows, [{ name: "Example" }]);
});
