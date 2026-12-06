import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import browserGround from "../lib/spaces/browserGround.ts";
import { signedInReleaseReader } from "./signed-in-release-reader.mjs";

/** Compare the exact detail bytes for every site, including any change of parcel since inspection. */
export async function compareBrowserGround(read,records) {
  const [coverage,portfolio]=await Promise.all([
    read("/api/data/space-options?view=browser-ground-coverage"),read("/api/data/space-options?view=portfolio"),
  ]);
  if (!coverage.ok || !portfolio.ok) return false;
  const locations=(await coverage.json()).rows;
  const visible=(await portfolio.json()).rows;
  if (!Array.isArray(locations) || locations.length!==records.length || !Array.isArray(visible)) return false;
  const byId=new Map(locations.map(row=>[row.id,row]));
  const summaries=new Map(visible.map(row=>[row.id,row.browserGroundReview]));
  const examples=new Map();
  for (const [site,source] of records) {
    const location=byId.get(site);
    if (!location) return false;
    const expected=browserGround.browserGroundForLocation(source,location);
    const sha=createHash("sha256").update(JSON.stringify(expected)).digest("hex");
    const sourceSha=createHash("sha256").update(JSON.stringify(source)).digest("hex");
    if (location.sourceSha256!==sourceSha || location.sha256!==sha ||
        !isDeepStrictEqual(summaries.get(site),browserGround.browserGroundSummary(expected))) return false;
    if (!examples.has(expected.status)) examples.set(expected.status,[site,expected]);
  }
  const checked=await Promise.all(Array.from(examples.values(),async ([site,expected])=>{
    const response=await read("/api/data/space-options?"+new URLSearchParams({site,view:"browser-ground"}));
    return response.ok && isDeepStrictEqual((await response.json()).browserGroundReview,expected);
  }));
  return checked.every(Boolean);
}

const path="data/generated/browser-ground-reviews.json";
let file;
try { file=await readFile(path,"utf8"); } catch (error) { if (error.code!=="ENOENT") throw error; }
if (file!==undefined) {
  const rows=Object.entries(browserGround.browserGroundFile.parse(JSON.parse(file)).sites);
  if (process.argv.includes("--live")) {
    const read=await signedInReleaseReader("https://distributedsites.com",
      {username:process.env.E2E_USERNAME,password:process.env.E2E_PASSWORD});
    let verified=false;
    for (let attempt=0;attempt<4 && !verified;attempt++) {
      if (attempt) await pause(15000*attempt);
      verified=await compareBrowserGround(read,rows);
    }
    if (!verified) throw Error("Signed-in Street View review readback is incomplete.");
    await writeFile(".browser-ground-readback","verified\n");
  }
}
