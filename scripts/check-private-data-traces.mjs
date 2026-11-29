import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

const root = process.cwd();
const build = join(root, ".next");
const data = join(root, "data") + sep;
const photoTrace = join(build, "server/app/api/data/photos/[id]/route.js.nft.json");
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
        if (!source.startsWith(data)) continue;
        const name = relative(data, source).split(sep).join("/");
        if (file !== photoTrace || !/^generated\/photos\/[a-f0-9]{20}\.(?:jpe?g|png|webp|gif)$/.test(name)) unexpected++;
      }
    }
  }
}

checkManifests(build);
if (!checked || unexpected) {
  throw new Error(`Private deployment trace check failed. Manifests: ${checked}. Unexpected data entries: ${unexpected}.`);
}
console.log(`Verified ${checked} deployment traces against the private data boundary.`);
