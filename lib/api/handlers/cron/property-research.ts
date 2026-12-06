import { withSql } from "@/lib/actions/db";
import { jsonError, jsonOk } from "@/lib/actions/http";
import { loadPropertyLinkCatalog } from "@/lib/acquisition/propertyLinkCatalog";
import { propertyResearchInstalled } from "@/lib/acquisition/researchReadiness";
import { runPropertyResearchJobs } from "@/lib/acquisition/propertyResearchStore";
import { assertEventsWritable } from "@/lib/changes/guard";
import { productionJobResponse } from "@/lib/preview/block";
import { bearerMatchesSecret } from "@/lib/snapshot/auth";

export async function GET(request:Request) {
  if (!bearerMatchesSecret(request.headers.get("authorization")||"",process.env.CRON_SECRET?.trim()||"")) return jsonError("Unauthorized",401);
  const blocked=productionJobResponse();
  if (blocked) return blocked;
  const release=request.headers.get("X-Acquisition-Release");
  if (release!==null && (!/^[a-f0-9]{40}$/.test(release) || release!==process.env.VERCEL_GIT_COMMIT_SHA))
    return jsonError("The deployed acquisition release changed.",409);
  try {
    if (!await withSql(propertyResearchInstalled)) return jsonOk({state:"migration-pending"});
    assertEventsWritable();
    const catalog=await loadPropertyLinkCatalog();
    const counts=await withSql(sql=>runPropertyResearchJobs(sql,catalog));
    return jsonOk({state:"active",...counts},counts.retried ? 503 : 200);
  } catch {return jsonError("Property research could not run.",503);}
}
