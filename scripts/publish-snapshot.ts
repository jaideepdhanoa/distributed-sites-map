import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { withConnectionString } from "../lib/actions/db";
import { migrate } from "../lib/actions/migrate";
import { attachSnapshotPhotos, photoStoreEnabled } from "../lib/photos/store";
import { photoPlan, stagePhotos } from "./private-photo-plan";
import { readRevision } from "./snapshot-revision";
import { collectGenerated, generatedContentHash } from "../lib/snapshot/hash";
import { workbookModifiedAt } from "../lib/snapshot/pack";
import { publishSnapshot, snapshotWriteBlocked } from "../lib/snapshot/store";

function summary(text: string): void {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (!file) return;
  appendFileSync(file, text.endsWith("\n") ? text : `${text}\n`);
}

function publicError(error: unknown): string {
  const text = error instanceof Error ? `${error.name}: ${error.message}` : "publish failed";
  return text.replace(/postgres(?:ql)?:\/\/\S+/gi, "postgres://[redacted]").slice(0, 500);
}

async function main(): Promise<void> {
  const blocked = snapshotWriteBlocked();
  if (blocked) {
    console.error(blocked);
    process.exit(1);
  }
  const url = process.env.NEON_DATABASE_URL?.trim() || "";
  if (!url) {
    throw new Error("Private snapshot storage is unavailable.");
  }
  const files = collectGenerated(join(process.cwd(), "data", "generated"));
  const funnel = files.find((file) => file.name === "funnel.json")?.body;
  const published = await withConnectionString(url, async (sql) => {
    await migrate(sql, { connectionString: url, onProduction: "skip" });
    const ready = await sql.query<{ name: string | null }>(`SELECT to_regclass('public.snapshots') AS name`);
    if (!ready.rows[0]?.name) {
      throw new Error("The snapshots table is missing. Run the Production migrations workflow. This job does not migrate production.");
    }
    const enabled = await photoStoreEnabled(sql);
    const account = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
    if (enabled && !account) throw new Error("Private photo source is unavailable.");
    const prepared = process.env.PRIVATE_PHOTO_PLAN_PATH
      ? readRevision(process.env.PRIVATE_PHOTO_PLAN_PATH, generatedContentHash(files))
      : undefined;
    if (prepared && enabled !== (prepared.photos !== null)) {
      throw new Error("Private photo storage activation changed after the revision check.");
    }
    const plan = enabled && account ? (prepared?.photos ?? await photoPlan(files, account)) : null;
    const refs = plan && account ? await stagePhotos(sql, plan, account) : null;
    return publishSnapshot(sql, {
      sourceRunId: process.env.GITHUB_RUN_ID || "",
      workbookModifiedAt: workbookModifiedAt(funnel),
      gitSha: process.env.GITHUB_SHA || "",
      files,
    }, refs ? (db, id) => attachSnapshotPhotos(db, id, refs) : undefined);
  });
  const line = `Published snapshot ${published.id} at ${published.createdAt}. Files: ${published.rowCounts.files ?? files.length}.`;
  console.log(line);
  summary(`## Snapshot live\n\n${line}\n`);
  // The shadow import is a later step in workbook-sync.yml. It runs only
  // after this publish succeeds, and a hash match never reaches this script.
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `snapshot_id=${published.id}\n`);
  }
}

main().catch((error: unknown) => {
  console.error(publicError(error));
  summary("## Snapshot publish failed\n\nNo new snapshot went live. The previous live snapshot stays.\n");
  process.exit(1);
});
