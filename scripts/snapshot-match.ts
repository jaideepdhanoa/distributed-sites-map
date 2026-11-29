import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { withConnectionString } from "../lib/actions/db";
import { collectGenerated, generatedContentHash } from "../lib/snapshot/hash";
import { liveContentHash } from "../lib/snapshot/store";
import { photoPlan } from "./private-photo-plan";
import { compareLiveRevision, prepareRevision, readRevision, saveRevision } from "./snapshot-revision";

function output(unchanged: boolean, textMatches: boolean): void {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `unchanged=${unchanged}\ntext_unchanged=${textMatches}\n`);
  console.log(unchanged ? "The live revision matches." : "The live revision differs.");
}

async function main(): Promise<void> {
  const [mode, path] = process.argv.slice(2);
  const url = process.env.NEON_DATABASE_URL?.trim();
  if (!url) {
    if (!mode) return output(false, false);
    throw new Error("Private snapshot storage is unavailable.");
  }
  const files = collectGenerated(join(process.cwd(), "data", "generated"));
  const hash = generatedContentHash(files);
  if (mode === "--prepare" && path) {
    const previous = JSON.parse(readFileSync(join(process.cwd(), "data/source/previous/live-revision.json"), "utf8"));
    if (previous.photosActive === false && /^[a-f0-9]{64}$/.test(previous.textHash)) {
      // The protected baseline already read the actual live hash in this serialized run.
      saveRevision(path, { textHash: hash, photos: null });
      output(previous.textHash === hash, previous.textHash === hash);
      return;
    }
  }
  const { unchanged, textMatches } = await withConnectionString(url, async sql => {
    if (!mode) {
      const textMatches = await liveContentHash(sql) === hash;
      return { unchanged: textMatches, textMatches };
    }
    if (!path || !["--prepare", "--verify"].includes(mode)) throw new Error("Invalid private snapshot check.");
    if (mode === "--verify") {
      const id = process.env.SNAPSHOT_ID;
      if (!id) throw new Error("The published snapshot ID is missing.");
      return compareLiveRevision(sql, readRevision(path, hash), id);
    }
    const revision = await prepareRevision(sql, hash, async () => {
      const account = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
      if (!account) throw new Error("Private photo source is unavailable.");
      return photoPlan(files, account);
    });
    saveRevision(path, revision);
    return compareLiveRevision(sql, revision);
  });
  output(unchanged, textMatches);
}

main().catch(() => {
  console.error("The private snapshot comparison could not complete.");
  process.exitCode = 1;
});
