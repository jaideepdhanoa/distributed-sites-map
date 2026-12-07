import { eligibleInspectionSite } from "@/lib/spaces/inspectionScope";
import { refreshPhotoMatches } from "@/lib/spaces/photoAnchors";
import { NextResponse } from "next/server";
import { refreshGroundScreens } from "@/lib/spaces/automatedGround";
import { privateHeaders } from "@/lib/guard";
import { productionJobResponse } from "@/lib/preview/block";
import { isolatedKey } from "@/lib/preview/safety";
import { redisCommand } from "@/lib/redisCommand";
import { bearerMatchesSecret } from "@/lib/snapshot/auth";
import { primeSnapshot } from "@/lib/snapshot/read";
import { draftModelReady, generateOptions } from "@/lib/spaces/generateOptions";
import { nextGroundJobs, priorityWash, spaceCoverage } from "@/lib/spaces/groundQueue";
import { readSpaceInventory, prepareSpaceSource, readSpaceDrafts, resolveSpaceAssessments } from "@/lib/spaces/portfolioLoad";

export async function GET(request: Request) {
  const json = (value:unknown,status=200) => NextResponse.json(value,{status,headers:privateHeaders});
  if (!bearerMatchesSecret(request.headers.get("authorization") || "",process.env.CRON_SECRET?.trim() || "")) {
    return json({error:"Unauthorized"},401);
  }
  const blocked = productionJobResponse();
  if (blocked) return blocked;
  try {
    const runSignal=AbortSignal.any([request.signal,AbortSignal.timeout(230000)]);
    await primeSnapshot();
    const inventory = await readSpaceInventory();
    const sites = inventory.filter(eligibleInspectionSite);
    const siteIds = new Set(sites.map(site=>site.id));
    const automatic = await refreshGroundScreens(sites,runSignal);
    const areaMatches = !runSignal.aborted ? await resolveSpaceAssessments(undefined,siteIds,inventory).then(result=>refreshPhotoMatches(result.photoWork,runSignal)).catch(()=>({unavailable:true})) : {deferred:true};
    const jobs = sites.flatMap(site => {
      const {generation} = prepareSpaceSource(site);
      return generation ? [{...site, ground:generation.ground.length > 0, source:generation}] : [];
    });
    // Model calls retain the established daily quota, per-source lock and content-addressed private cache.
    const cache = await readSpaceDrafts(jobs.map(job => job.source));
    if (!cache.available) return json({error:"Private review storage unavailable."},503);
    const pending = jobs.filter(job => !cache.results.has(job.source.key));
    const pendingIds = new Set(pending.map(job => job.id));
    const eligibleIds = new Set(jobs.map(job => job.id));
    const result = { attempted:0, completed:0, failed:0 };
    function report() {
      const current = jobs.filter(job => !pendingIds.has(job.id));
      const remaining = pending.filter(job => pendingIds.has(job.id));
      return { ...result, automatic, areaMatches, sites:sites.length, eligible:jobs.length, withoutEligibleSource:sites.length-jobs.length,
        current:current.length, pending:remaining.length, coverage:{
          inventory:spaceCoverage(sites), eligible:spaceCoverage(jobs), current:spaceCoverage(current),
          pending:spaceCoverage(remaining), withoutEligibleSource:spaceCoverage(sites.filter(site => !eligibleIds.has(site.id))),
          priorityEligible:spaceCoverage(jobs.filter(priorityWash)), priorityPending:spaceCoverage(remaining.filter(priorityWash)),
        } };
    }
    if (!pending.length) return json(report());
    const readyJobs=pending.filter(job=>draftModelReady(job.source));
    if (!readyJobs.length) return json({...report(),error:"Review model unavailable."},503);
    const cursorKey = isolatedKey("space-ground-review:cursor:v1");
    const cursor = await redisCommand(["GET",cursorKey]);
    for (const next of nextGroundJobs(readyJobs, typeof cursor === "string" ? cursor : null, 2)) {
      if (runSignal.aborted) break;
      result.attempted++;
      try {
        await generateOptions(next.job.source,"space-ground-review",runSignal);
        result.completed++;
        pendingIds.delete(next.job.id);
      } catch { result.failed++; }
      // Failed jobs stay pending and the next tick can work another record.
      if (await redisCommand(["SET",cursorKey,next.cursor]) !== "OK") return json({...report(),error:"Review cursor unavailable."},503);
    }
    return json(report(),result.failed ? 503 : 200);
  } catch { return json({error:"Private ground review could not run."},503); }
}
