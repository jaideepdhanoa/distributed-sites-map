import { withConnectionString } from "../lib/actions/db";
import { attachSnapshotPhotos } from "../lib/photos/store";
import { unpackFile } from "../lib/snapshot/pack";
import { selectLiveBundle } from "../lib/snapshot/store";
import { photoPlan, stagePhotos, summarizePlan } from "./private-photo-plan";

async function main(): Promise<void> {
  const url = process.env.NEON_DATABASE_URL;
  const account = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!url || !account) throw new Error("Private source credentials are unavailable.");
  const apply = process.argv.includes("--apply");
  if (apply && (process.env.VERCEL_ENV || process.env.GITHUB_EVENT_NAME !== "workflow_dispatch" || process.env.GITHUB_REF !== "refs/heads/main" || process.env.CONFIRM !== "copy-active-photos" || !/^[a-f0-9]{64}$/.test(process.env.APPROVED_PLAN || ""))) throw new Error("Private photo transfer is not approved.");
  await withConnectionString(url, async sql => {
    const bundle = await selectLiveBundle(sql);
    if (!bundle) throw new Error("Private snapshot is unavailable.");
    const files = Object.entries(bundle.files).map(([name, body]) => ({ name, body: unpackFile(body) }));
    const plan = await photoPlan(files, account);
    const details = summarizePlan(plan);
    const size = await sql.query<{ bytes: string }>("SELECT pg_database_size(current_database())::text AS bytes");
    console.log(JSON.stringify({ ...details, currentDatabaseBytes: Number(size.rows[0].bytes) }));
    if (!apply) return;
    if (process.env.APPROVED_PLAN !== details.planDigest) throw new Error("Private photo plan changed. Run a new dry run.");
    const refs = await stagePhotos(sql, plan, account);
    await sql.exec("BEGIN");
    try {
      const live = await sql.query("SELECT id FROM snapshots WHERE status='live' AND id=$1 FOR UPDATE", [bundle.id]);
      if (!live.rows.length) throw new Error("Private snapshot changed during transfer.");
      await attachSnapshotPhotos(sql, bundle.id, refs);
      await sql.exec("COMMIT");
    } catch (err) {
      await sql.exec("ROLLBACK");
      throw err;
    }
    console.log("Private photo references activated: " + refs.length);
  });
}

main().catch(error => {
  const message = error instanceof Error ? error.message : "";
  console.error(/^Private (?:photo|image|source|snapshot) [A-Za-z0-9 .,:-]{1,140}[.]$/.test(message) ? message : "Private photo storage operation failed.");
  process.exitCode = 1;
});
