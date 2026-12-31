import { createHash } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { sheetsAccessToken } from "../lib/changes/sheetsAuth";

let stage = "configuration";
async function run() {
  const folder = process.env.MAP_SYNC_INPUTS_FOLDER_ID || "";
  const cron = process.env.CRON_SECRET?.trim();
  if (process.env.GITHUB_REF !== "refs/heads/main" || !/^[a-zA-Z0-9_-]+$/.test(folder) ||
      !cron || Date.now() >= Date.parse("2026-12-31T10:00:00Z")) throw Error();
  stage = "private source";
  const token = await sheetsAccessToken(process.env.GOOGLE_SERVICE_ACCOUNT_JSON || "", "https://www.googleapis.com/auth/drive.readonly");
  const headers = { Authorization: "Bearer " + token };
  const url = new URL("https://www.googleapis.com/drive/v3/files");
  url.searchParams.set("q", `'${folder}' in parents and name='Parcel verification 2026-12-30' and trashed=false and mimeType='application/vnd.google-apps.document'`);
  url.searchParams.set("fields", "files(id)");
  const listing = await (await fetch(url, { headers, redirect: "error" })).json();
  if (listing.files?.length !== 1) throw Error();
  const doc = await fetch("https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(listing.files[0].id) +
    "/export?mimeType=text%2Fplain", { headers, redirect: "error" });
  if (!doc.ok) throw Error();
  stage = "verification";
  const body = JSON.stringify(JSON.parse((await doc.text()).trim()));
  if (createHash("sha256").update(body).digest("hex") !== "66053637e558b08e9bbb02df71b6043ecebbb12f7c48d8a42eebfe6c10ee31f0") throw Error();
  stage = "production release";
  for (let i = 0; i < 24; i++) {
    const response = await fetch("https://distributedsites.com/api/cron/workbook-sync", {
      method: "POST", redirect: "error", headers: { Authorization: "Bearer " + cron, "Content-Type": "application/json" }, body,
    });
    // The preceding deployment has no POST handler. Do not retry ambiguous writes.
    if (response.status === 405 || response.status === 404) { await pause(10000); continue; }
    const result = await response.json();
    if (!response.ok || result.step !== "verified") {
      stage = "HTTP " + response.status + " " + (["identity","manifest","agent","preconditions","changes","readback","conflicts","audit","closed"].includes(result.step) ? result.step : "receipt");
      throw Error();
    }
    console.log("Verified both site updates, reserved fields, both open conflicts and system attribution.");
    return;
  }
  throw Error();
}
run().catch(() => { console.error("Stopped at " + stage + ". No private output."); process.exitCode = 1; });
