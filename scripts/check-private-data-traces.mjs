import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

const root = process.cwd();
const build = join(root, ".next");
const data = join(root, "data") + sep;
let checked = 0;
let unexpected = 0;

function checkManifests(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name);
    if (entry.isDirectory()) {
      checkManifests(file);
    } else if (entry.isFile() && entry.name.endsWith(".nft.json")) {
      checked++;
      const trace = JSON.parse(readFileSync(file, "utf8"));
      for (const item of trace.files) {
        const source = resolve(dirname(file), item);
        if (source.startsWith(data)) unexpected++;
      }
    }
  }
}

checkManifests(build);
if (!checked || unexpected) {
  throw new Error(`Private deployment trace check failed. Manifests: ${checked}. Unexpected data entries: ${unexpected}.`);
}
console.log(`Verified ${checked} deployment traces against the private data boundary.`);
