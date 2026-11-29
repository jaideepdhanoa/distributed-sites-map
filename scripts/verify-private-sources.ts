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
  const names = referencedPhotoNames(files);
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
  let failures = 0;
  for (let i = 0; i < names.length; i += 4) {
    const results = await Promise.allSettled(names.slice(i, i + 4).map(async name => {
      const response = await read("/api/data/photos/" + name, { "X-Verify-Private-Photo": "1" });
      if (!response.ok || response.headers.get("X-Photo-Source") !== "drive") return false;
      return looksLikeImage(Buffer.from(await response.arrayBuffer()));
    }));
    failures += results.filter(r => r.status !== "fulfilled" || !r.value).length;
  }
  console.log("Private photo readback: " + (names.length - failures) + " of " + names.length + " referenced images.");
  if (failures) throw new Error("Private photo readback is incomplete.");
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
