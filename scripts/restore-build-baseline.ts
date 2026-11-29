import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withConnectionString } from "../lib/actions/db";
import { photoStoreEnabled } from "../lib/photos/store";
import { hashFileDigests } from "../lib/snapshot/hash";
import { unpackFile } from "../lib/snapshot/pack";
import { selectLiveBundle } from "../lib/snapshot/store";

// These files supply the previous revision for change comparisons or are
// maintained by separate publishers. Never copy optional current evidence forward.
const required = [
  "sites.geojson", "deals.geojson", "pricing.json", "queue_changes.json",
  "suggested_drops.json", "grid.geojson", "unscreened.geojson",
];

async function restoreBaseline(): Promise<void> {
  const url = process.env.NEON_DATABASE_URL;
  if (!url) throw new Error("Private snapshot storage is unavailable.");
  const { bundle, photosActive } = await withConnectionString(url, async sql => {
    await sql.exec("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    try {
      const bundle = await selectLiveBundle(sql);
      const photosActive = await photoStoreEnabled(sql);
      await sql.exec("COMMIT");
      return { bundle, photosActive };
    } catch (error) {
      await sql.exec("ROLLBACK");
      throw error;
    }
  });
  if (!bundle || required.some(name => !bundle.files[name])) {
    throw new Error("The private build baseline is incomplete.");
  }
  const dir = join(process.cwd(), "data", "generated");
  mkdirSync(dir, { recursive: true });
  for (const name of [...required, "photo-sources.json"]) {
    const file = bundle.files[name];
    if (file) writeFileSync(join(dir, name), unpackFile(file), { mode: 0o600 });
  }
  // Use a separate path because the build overwrites its working copies.
  const previous = join(process.cwd(), "data", "source", "previous");
  mkdirSync(previous, { recursive: true });
  const textHash = hashFileDigests(Object.entries(bundle.files).map(([name, file]) => ({ name, sha256: file.sha256 })));
  writeFileSync(join(previous, "live-revision.json"), JSON.stringify({ textHash, photosActive }), { mode: 0o600 });
  const buildState = bundle.files["workbook-build-state.json"];
  if (buildState) writeFileSync(join(previous, "workbook-build-state.json"), unpackFile(buildState), { mode: 0o600 });
  for (const name of ["sites.geojson", "deals.geojson"]) {
    writeFileSync(join(previous, name), unpackFile(bundle.files[name]), { mode: 0o600 });
  }
}

restoreBaseline().catch(() => {
  console.error("The private build baseline could not be restored.");
  process.exitCode = 1;
});
