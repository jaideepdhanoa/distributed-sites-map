import { appendFile, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import browser from "../lib/spaces/browserGround.ts";
import groundLocation from "../lib/spaces/groundLocation.ts";
import protectedSites from "../lib/protectedSite.ts";

const name="browser-ground-reviews.json";
const {isProtectedId,omitProtectedSites}=protectedSites;

/** A raw workbook feature can disappear from the normal card inventory because it is protected. */
export function withheldBrowserSites(deals,sites,selection) {
  const held=groundLocation.deferredPhotoSiteIds(deals,sites);
  const visible=new Set(omitProtectedSites(sites));
  for (const feature of sites) {
    const p=feature.properties;
    if (!visible.has(feature) || p.land_only || p.quarantine) held.add(p.site_id);
  }
  for (const {properties:p} of deals) {
    if (p.land_only || p.quarantine || isProtectedId(p.deal_id) || p.kind==="land") held.add(p.deal_id);
    if (isProtectedId(p.deal_id) && p.universe_id) held.add(p.universe_id);
  }
  for (const [id,input] of Object.entries(selection)) if (input.land) held.add(id);
  return held;
}

export function projectBrowserGround(source,inventory,withheld) {
  if (!source?.sites || typeof source.sites!=="object" || Array.isArray(source.sites)) throw Error("Invalid browser-ground source.");
  const keys=Object.keys(source.sites);
  const eligible=new Map(inventory.map(site=>[site.id,site]));
  const blocked=new Set(withheld);
  for (const site of inventory) if (groundLocation.photoReviewDeferred(site)) blocked.add(site.id);
  const published={};
  const counts={input:keys.length,published:0,withheld:0,unknown:0,locationChanged:0};
  const rows=Object.entries(source.sites).filter(([id])=>{
    if (!blocked.has(id) && !isProtectedId(id)) return true;
    counts.withheld++;return false;
  });
  // Invalid provenance or malformed unknown IDs still fail the build.
  const parsed=browser.browserGroundFile.parse({...source,sites:Object.fromEntries(rows)});
  for (const [id,record] of Object.entries(parsed.sites)) {
    const site=eligible.get(id);
    if (!site) { counts.unknown++; continue; }
    const effective=browser.browserGroundForLocation(record,site);
    published[id]=effective;
    counts.published++;
    if (effective!==record) counts.locationChanged++;
  }
  return {file:{version:1,sites:published},counts};
}

async function main() {
  const source=JSON.parse(await readFile("data/source/"+name,"utf8"));
  const read=async filename=>JSON.parse(await readFile("data/generated/"+filename,"utf8"));
  const [deals,sites,selection]=await Promise.all([read("deals.geojson"),read("sites.geojson"),read("selection-inputs.json")]);
  if (!Array.isArray(deals?.features) || !Array.isArray(sites?.features) || !selection || Array.isArray(selection))
    throw Error("Incomplete protected site inventory.");
  const [loadedPortfolio,loadedDb]=await Promise.all([import("../lib/spaces/portfolioLoad.ts"),import("../lib/actions/db.ts")]);
  const portfolio=loadedPortfolio.default ?? loadedPortfolio, db=loadedDb.default ?? loadedDb;
  try {
    const inventory=await portfolio.readSpaceInventory();
    if (!inventory.length && Object.keys(source.sites).length) throw Error("Empty canonical inventory for nonempty evidence.");
    const {file,counts}=projectBrowserGround(source,inventory,withheldBrowserSites(deals.features,sites.features,selection));
    await writeFile("data/generated/"+name,JSON.stringify(file)+"\n",{mode:0o600});
    if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT,
      Object.entries(counts).map(([key,value])=>key+"="+value+"\n").join(""));
  } finally { await db.closePool(); }
}

if (process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) await main();
