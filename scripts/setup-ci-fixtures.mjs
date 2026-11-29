// Local browser and Node tests only. Never replace an operator's data.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { snapshotFiles } from "../tests/fixtures/site-fixture.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const target = resolve(root, "data");
const marker = ".synthetic-ci";
if (existsSync(target)) {
  if (existsSync(join(target, marker)) && readFileSync(join(target, marker), "utf8") === "node-fixtures-v1\n") {
    console.log("Synthetic Node fixtures are already installed.");
    process.exit(0);
  }
  throw new Error("The data directory already exists. Run fixture setup in a clean test checkout.");
}
const staged = mkdtempSync(join(root, ".synthetic-ci-"));
try {
  for (const [name, document] of Object.entries(snapshotFiles())) {
    const path = join(staged, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(document) + "\n", { flag: "wx" });
  }
  writeFileSync(join(staged, marker), "node-fixtures-v1\n");
  renameSync(staged, target);
} finally {
  rmSync(staged, { recursive: true, force: true });
}
console.log("Installed synthetic fixtures for local tests.");
