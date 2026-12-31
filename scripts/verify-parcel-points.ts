import { setTimeout as pause } from "node:timers/promises";
import { sheetsAccessToken } from "../lib/changes/sheetsAuth";
import { approved, expires } from "../lib/changes/parcelPoints";
import { browserGroundFile, browserGroundForLocation, parcelFindingsReviewed } from "../lib/spaces/browserGround";

let stage = "configuration";
async function run() {
  const folder = process.env.MAP_SYNC_INPUTS_FOLDER_ID || "";
  const cron = process.env.CRON_SECRET?.trim();
  if (process.env.GITHUB_REF !== "refs/heads/main" || !/^[a-zA-Z0-9_-]+$/.test(folder) ||
      !cron || Date.now() >= expires) throw Error();
  stage = "private source";
  const token = await sheetsAccessToken(process.env.GOOGLE_SERVICE_ACCOUNT_JSON || "", "https://www.googleapis.com/auth/drive.readonly");
  const headers = { Authorization: "Bearer " + token };
  async function read(name: string, document: boolean) {
    const url = new URL("https://www.googleapis.com/drive/v3/files");
    url.searchParams.set("q", "'" + folder + "' in parents and name='" + name + "' and trashed=false");
    url.searchParams.set("fields", "files(id,mimeType)");
    const listing = await (await fetch(url, { headers, redirect: "error" })).json();
    if (listing.files?.length !== 1 || (document && listing.files[0].mimeType !== "application/vnd.google-apps.document")) throw Error();
    const suffix = document ? "/export?mimeType=text%2Fplain" : "?alt=media";
    const response = await fetch("https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(listing.files[0].id) + suffix,
      { headers, redirect: "error" });
    if (!response.ok) throw Error();
    return JSON.parse((await response.text()).trim());
  }
  const body = JSON.stringify(await read("Parcel point verification 2026-12-30", true));
  const cases = approved(body);
  stage = "camera evidence";
  const reviews = browserGroundFile.parse(await read("browser-ground-reviews.json", false));
  for (const c of cases) {
    const review = reviews.sites[c.id];
    const location = { streetAddress: c.address, coordStatus: "geocoded",
      geometry: { type: "Point", coordinates: [c.point.lng, c.point.lat] } };
    if (!review?.sitePoint || Math.abs(review.sitePoint[0] - c.point.lng) > 1e-7 ||
        Math.abs(review.sitePoint[1] - c.point.lat) > 1e-7 || review.decisionViewSetKey !== c.views ||
        !parcelFindingsReviewed(browserGroundForLocation(review, location))) throw Error();
  }
  stage = "production release";
  for (let i = 0; i < 36 && Date.now() < expires; i++) {
    const response = await fetch("https://distributedsites.com/api/cron/workbook-sync", {
      method: "POST", redirect: "error", headers: { Authorization: "Bearer " + cron, "Content-Type": "application/json" }, body,
    });
    // A release in flight can still point to a deployment with no POST route.
    if (response.status === 405 || response.status === 404) { await pause(10000); continue; }
    const result = await response.json();
    if (!response.ok || result.step !== "verified") {
      const steps = ["identity", "manifest", "agent", "preconditions", "changes", "readback", "conflicts", "closed"];
      stage = "HTTP " + response.status + " " + (steps.includes(result.step) ? result.step : "receipt");
      throw Error();
    }
    console.log("Verified both parcel points, source citations, reserved fields and prior-value conflicts.");
    return;
  }
  throw Error();
}
run().catch(() => { console.error("Stopped at " + stage + ". No private output."); process.exitCode = 1; });
