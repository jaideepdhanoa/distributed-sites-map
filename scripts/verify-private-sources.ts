import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { withConnectionString } from "../lib/actions/db";
import { referencedPhotoNames, looksLikeImage } from "../lib/photos/bytes";
import { unpackFile } from "../lib/snapshot/pack";
import { selectLiveBundle } from "../lib/snapshot/store";
import { signedInReleaseReader } from "./verify-space-layouts.mjs";

async function verify(): Promise<void> {
  const url = process.env.NEON_DATABASE_URL;
  if (!url) throw new Error("Private snapshot storage is unavailable.");
  const bundle = await withConnectionString(url, selectLiveBundle);
  if (!bundle?.files["photo-sources.json"]) throw new Error("The current snapshot is missing its private photo index.");
  const files = Object.entries(bundle.files).map(([name, packed]) => ({ name, body: unpackFile(packed) }));
  const names = referencedPhotoNames(files.filter(file => file.name !== "workbook-build-state.json"));
  const index: Record<string, string> = JSON.parse(unpackFile(bundle.files["photo-sources.json"]));
  const missing = names.filter(name => !Object.hasOwn(index, name)).length;
  if (missing) throw new Error("Photo references missing from private storage: " + missing);
  if (!names.length) throw new Error("The released snapshot contains no photo references.");
  const read = await signedInReleaseReader("https://distributedsites.com", {
    username: process.env.E2E_USERNAME, password: process.env.E2E_PASSWORD,
  });
  const funnel = await read("/api/data/funnel");
  if (!funnel.ok || (await funnel.json()).meta?.snapshot_id !== bundle.id) {
    throw new Error("The signed-in application is not using the expected private snapshot.");
  }
  // Only tree metadata is needed to compare original file digests. The images
  // themselves are read through the authenticated private route.
  const tracked = execFileSync("git", ["ls-tree", "-r", "2972aeb27cec317a87d927cdcdb4357e07fbdb15", "--", "data/generated/photos/"], { encoding: "utf8" });
  const archived = new Map<string, string>();
  for (const line of tracked.split("\n")) {
    const match = /^\d+ blob ([0-9a-f]{40})\tdata\/generated\/photos\/([^/]+)$/.exec(line);
    if (match) archived.set(match[2], match[1]);
  }
  if (!archived.size) throw new Error("Private photo readback baseline is unavailable.");
  const refs = await withConnectionString(url, sql => sql.query<{ name: string; sha256: string; bytes: number }>(
    `SELECT r.name,r.sha256,b.bytes FROM snapshot_photo_refs r JOIN snapshot_photo_blobs b ON b.sha256=r.sha256
     WHERE r.snapshot_id=$1 ORDER BY b.bytes DESC,r.name`, [bundle.id],
  ));
  const expected = new Map(refs.rows.map(r => [r.name, r]));
  if (expected.size !== names.length || names.some(name => !expected.has(name))) {
    throw new Error("Private photo readback does not cover the exact active set.");
  }
  for (const path of ["/api/data/deals", "/api/data/photos/" + names[0]]) {
    const unauthenticated = await fetch("https://distributedsites.com" + path, { redirect: "manual", signal: AbortSignal.timeout(20000) });
    await unauthenticated.body?.cancel();
    if (unauthenticated.status !== 401) throw new Error("Private photo readback expected a signed-in session requirement.");
  }
  for (const layer of ["grid", "unscreened"]) {
    const file = files.find(f => f.name === layer + ".geojson");
    const response = await read("/api/data/" + layer);
    if (!file || !response.ok || JSON.stringify(await response.json()) !== JSON.stringify(JSON.parse(file.body))) {
      throw new Error("Private photo readback found an incomplete private map layer.");
    }
  }
  const inspect = refs.rows.map(row => row.name);
  const largestExpected = refs.rows[0].bytes;
  let verifiedActive = 0;
  let archivalMatches = 0;
  let largestVerified = 0;
  for (let i = 0; i < inspect.length; i += 4) {
    await Promise.allSettled(inspect.slice(i, i + 4).map(async name => {
      const response = await read("/api/data/photos/" + name, { "X-Verify-Private-Photo": "1" });
      if (!response.ok || response.headers.get("X-Photo-Source") !== "database") return;
      const body = Buffer.from(await response.arrayBuffer());
      const wanted = expected.get(name);
      if (!wanted || body.length !== wanted.bytes || !looksLikeImage(body) || createHash("sha256").update(body).digest("hex") !== wanted.sha256) return;
      verifiedActive++;
      largestVerified = Math.max(largestVerified, body.length);
      const sha = createHash("sha1").update("blob " + body.length + "\0").update(body).digest("hex");
      if (archived.get(name) === sha) archivalMatches++;
    }));
  }
  console.log("Private photo readback: " + verifiedActive + " of " + names.length + " referenced images, exact bytes from private database storage.");
  console.log("Largest authenticated private image verified: " + largestVerified + " bytes of " + largestExpected + " expected.");
  console.log("Historical photo bytes verified: " + archivalMatches + " of " + archived.size);
  console.log("Historical photos outside the current private index: " + [...archived.keys()].filter(name => !Object.hasOwn(index, name)).length);
  if (largestVerified !== largestExpected || verifiedActive !== names.length) throw new Error("Private photo readback is incomplete.");
}

verify().catch(error => {
  // Only messages generated here contain public diagnostics. Provider errors may include private URLs.
  if (error instanceof Error && /^(The current snapshot|Photo references missing|The released snapshot|The signed-in application|Private photo readback)/.test(error.message)) {
    console.error(error.message);
  } else {
    console.error("Private source verification could not finish.");
  }
  process.exitCode = 1;
});
