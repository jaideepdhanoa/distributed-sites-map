import areaModule from "../lib/spaces/inspectionAreas.ts";
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import browserGround from "../lib/spaces/browserGround.ts";
import { signedInReleaseReader } from "./signed-in-release-reader.mjs";

/** Reconcile classified source observations with what actually reached the shared assessment. */
export function decisionProjectionMatches(review, portfolioRow) {
  const checks=(portfolioRow?.photoChecks ?? []).filter(check=>check.browserViewKey);
  const findings=review?.decisionFindings ?? [];
  const views=new Map((review?.views ?? []).map(v=>[browserGround.browserViewKey(v),v]));
  const matches=(check,f)=>check.browserViewKey===f.viewKey && check.effect===f.effect &&
    check.observation===f.observation && check.nextCheck===f.nextCheck;
  for (const check of checks) {
    const view=views.get(check.browserViewKey);
    if (!view || check.sourceUrl!==view.sourceUrl || check.date!==(view.captureDate ?? "") || check.attribution!=="Google Street View") return false;
    const finding=findings.find(f=>matches(check,f) && (!check.anchored || f.binding));
    if (!finding || check.anchored && (view.visibility!=="clear" || !view.captureDate || check.referenceOnly)) return false;
  }
  // A later field measurement may supersede a bound check. An unlocated lead must still be visible.
  return findings.filter(f=>!f.binding).every(f=>checks.some(c=>matches(c,f) && !c.anchored && c.area===f.area));
}

/** Compare the exact detail bytes for every site, including any change of parcel since inspection. */
export async function compareBrowserGround(read,records,areas) {
  const [coverage,portfolio]=await Promise.all([
    read("/api/data/space-options?view=browser-ground-coverage"),
    read("/api/data/space-options?view=portfolio&verifyReviewCoverage=1"),
  ]);
  if (!coverage.ok || !portfolio.ok) return false;
  const locations=(await coverage.json()).rows;
  const visible=(await portfolio.json()).rows;
  if (!Array.isArray(locations) || locations.length!==records.length || !Array.isArray(visible)) return false;
  const byId=new Map(locations.map(row=>[row.id,row]));
  const portfolioById=new Map(visible.map(row=>[row.id,row]));
  const examples=new Map();
  for (const [site,source] of records) {
    const location=byId.get(site);
    if (!location) return false;
    const expected=browserGround.browserGroundForLocation(source,location);
    if (areas) {
      const resolved=areaModule.inspectionAreas(areas[site],expected);
      const digest=createHash("sha256").update(JSON.stringify(resolved)).digest("hex");
      if (location.areaSha256!==digest || (areas[site]?.length && expected.status==="inspected" && !resolved.length)) return false;
    }
    const sha=createHash("sha256").update(JSON.stringify(expected)).digest("hex");
    const sourceSha=createHash("sha256").update(JSON.stringify(source)).digest("hex");
    const row=portfolioById.get(site);
    if (location.sourceSha256!==sourceSha || location.sha256!==sha ||
        !isDeepStrictEqual(row?.browserGroundReview,browserGround.browserGroundSummary(expected)) ||
        !decisionProjectionMatches(expected,row)) return false;
    if (!examples.has(expected.status)) examples.set(expected.status,[site,expected]);
  }
  const checked=await Promise.all(Array.from(examples.values(),async ([site,expected])=>{
    const response=await read("/api/data/space-options?"+new URLSearchParams({site,view:"browser-ground"}));
    return response.ok && isDeepStrictEqual((await response.json()).browserGroundReview,expected);
  }));
  return checked.every(Boolean);
}

/** Serialize fixed labels and validated integers only. The signed-in response also carries private site data. */
export function browserQueueTotals(response,scope="all") {
  const states=["ready","revisit","waiting","current","held"];
  const valid=count=>Number.isSafeInteger(count) && count>=0;
  const kinds=["pipeline","universe"],markets=["PHX","LAS","MIA","SNA"];
  if (!valid(response?.totalRecords)) return null;
  const groups=[kinds.map(key=>response.countsByKind?.[key]),markets.map(key=>response.countsByMarket?.[key])];
  for (const buckets of groups) {
    if (!buckets.every(b=>b && valid(b.first) && valid(b.ready) && b.first<=b.ready)) return null;
    for (const state of states) {
      if (!valid(response.counts?.[state]) || !buckets.every(b=>valid(b[state])) ||
          buckets.reduce((sum,b)=>sum+b[state],0)!==response.counts[state]) return null;
    }
  }
  const [byKind,byMarket]=groups;
  const first=buckets=>buckets.reduce((sum,b)=>sum+b.first,0);
  const total=counts=>states.reduce((sum,state)=>sum+counts[state],0);
  if (total(response.counts)!==response.totalRecords || first(byKind)!==first(byMarket)) return null;
  if(scope==="due" && (total(byKind[1])!==0 || !Array.isArray(response.rows) ||
      response.rows.some(row=>row.kind!=="pipeline" || row.cohort!=="active" || !["ready","revisit"].includes(row.state)))) return null;
  if(scope==="due" && Boolean(response.counts.ready || response.counts.revisit)!==Boolean(response.rows.length)) return null;
  const rows=scope==="due" ? [["Active acquisition Pipeline",byKind[0]]] :
    [["Pipeline",byKind[0]],["Universe",byKind[1]],["All",{...response.counts,first:first(byKind)}]];
  rows.push(...markets.map((market,i)=>[market,byMarket[i]]));
  const title=scope==="due" ? "Scheduled inspections" : "Historical inspection inventory";
  return ["### "+title,"",
    "| Scope | Registered | Eligible | Awaiting first attempt | Eligible previously attempted | Ready after earlier attempt | Revisit due | Waiting | Current | Held |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ...rows.map(([label,b])=>{
      const eligible=total(b)-b.held;
      return "| "+[label,total(b),eligible,b.first,eligible-b.first,b.ready-b.first,b.revisit,b.waiting,b.current,b.held].join(" | ")+" |";
    }),
    ""].join("\n");
}

const path="data/generated/browser-ground-reviews.json";
let file;
try { file=await readFile(path,"utf8"); } catch (error) { if (error.code!=="ENOENT") throw error; }
if (file!==undefined) {
  const rows=Object.entries(browserGround.browserGroundFile.parse(JSON.parse(file)).sites);
  if (process.argv.includes("--queue-totals")) {
    const read=await signedInReleaseReader("https://distributedsites.com",
      {username:process.env.E2E_USERNAME,password:process.env.E2E_PASSWORD});
    let summary=null;
    for(let attempt=0;attempt<4 && !summary;attempt++) {
      if(attempt) await pause(15000*attempt);
      const totals=await Promise.all(["due","all"].map(async scope=>{
        const response=await read("/api/data/space-options?view=browser-queue&scope="+scope+"&limit=1");
        return response.ok ? browserQueueTotals(await response.json(),scope) : null;
      }));
      if(totals.every(Boolean)) summary=totals.join("\n");
    }
    if(!summary) throw Error("Signed-in browser queue counts did not reconcile.");
    await writeFile(".browser-queue-totals.md",summary,{mode:0o600});
  }
  if (process.argv.includes("--live")) {
    const read=await signedInReleaseReader("https://distributedsites.com",
      {username:process.env.E2E_USERNAME,password:process.env.E2E_PASSWORD},25000,90000);
    const layouts=JSON.parse(await readFile("data/generated/space-layouts.json","utf8"));
    let verified=false;
    for (let attempt=0;attempt<4 && !verified;attempt++) {
      if (attempt) await pause(15000*attempt);
      verified=await compareBrowserGround(read,rows,layouts.inspectionAreas);
    }
    if (!verified) throw Error("Signed-in Street View review readback is incomplete.");
    await writeFile(".browser-ground-readback","verified\n");
  }
}
