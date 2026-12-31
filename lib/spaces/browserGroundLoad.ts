import { inspectionAreas } from "./inspectionAreas";
import { createHash } from "node:crypto";
import { readGeneratedOptional } from "../snapshot/read";
import { browserGroundFile, browserGroundForLocation, browserGroundSummary,
  type BrowserGroundReview, type BrowserGroundSummary } from "./browserGround";
import { photoReviewDeferred } from "./groundLocation";
import type { SpaceSite } from "./spacePortfolio";

const fileName="browser-ground-reviews.json";
let cached:{source:unknown;sites:Record<string,BrowserGroundReview>}|undefined;

function browserGroundRecords() {
  const source=readGeneratedOptional(fileName);
  if (cached && cached.source===source) return cached.sites;
  const file=browserGroundFile.safeParse(source);
  cached={source,sites:file.success ? file.data.sites : {}};
  return cached.sites;
}

/** The caller must resolve the site from the permitted inventory before reading a review. */
export function readBrowserGroundReview(id:string,site:SpaceSite|undefined):BrowserGroundReview|null {
  if (!site || id!==site.id || photoReviewDeferred(site)) return null;
  const record=browserGroundRecords()[id];
  return record ? browserGroundForLocation(record,site) : null;
}

/** Use the same inventory and location checks as the source receipt. */
export function readInspectionAreas(id:string,review:BrowserGroundReview|null) {
  if (!review || review.status!=="inspected") return [];
  const file=readGeneratedOptional("space-layouts.json") as {version?:number;inspectionAreas?:Record<string,unknown>}|undefined;
  return inspectionAreas(file?.version===1 ? file.inspectionAreas?.[id] : undefined,review);
}

export function readBrowserQueueAttempt(site:SpaceSite) {
  const raw=photoReviewDeferred(site) ? undefined : browserGroundRecords()[site.id];
  if (!raw) return {review:null,locationChanged:false};
  const review=browserGroundForLocation(raw,site);
  return {review,locationChanged:review!==raw || raw.locationChanged===true};
}

export async function readBrowserGroundSummaries(sites:SpaceSite[]) {
  const result=new Map<string,BrowserGroundSummary>();
  const records=browserGroundRecords();
  for (const site of sites) {
    const record=photoReviewDeferred(site) ? undefined : records[site.id];
    if (!record) continue;
    const row=browserGroundSummary(browserGroundForLocation(record,site));
    if (row) result.set(site.id,row);
  }
  return result;
}

/** The release verifies every visible outcome and its detail without fetching the entire inventory once per site. */
export function browserGroundReadback(sites:SpaceSite[]) {
  const records=browserGroundRecords();
  return sites.flatMap(site=>{
    const record=photoReviewDeferred(site) ? undefined : records[site.id];
    if (!record) return [];
    const effective=browserGroundForLocation(record,site);
    return [{id:site.id,streetAddress:site.streetAddress,geometry:site.geometry,coordStatus:site.coordStatus,
      areaSha256:createHash("sha256").update(JSON.stringify(readInspectionAreas(site.id,effective))).digest("hex"),
      sourceSha256:createHash("sha256").update(JSON.stringify(record)).digest("hex"),
      sha256:createHash("sha256").update(JSON.stringify(effective)).digest("hex")}];
  });
}
