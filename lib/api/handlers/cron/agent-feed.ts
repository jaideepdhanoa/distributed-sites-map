import { NextResponse } from "next/server";
import { withSql } from "@/lib/actions/db";
import { projectProspectiveFeed } from "@/lib/agent/prospectiveFeed";
import { privateHeaders } from "@/lib/guard";
import { productionJobResponse } from "@/lib/preview/block";
import { bearerMatchesSecret } from "@/lib/snapshot/auth";

export async function GET(request: Request) {
  if (!bearerMatchesSecret(request.headers.get("authorization") || "", process.env.CRON_SECRET?.trim() || "")) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: privateHeaders });
  }
  const blocked = productionJobResponse();
  if (blocked) return blocked;
  try {
    const result = await withSql(sql => projectProspectiveFeed(sql));
    // A quiet queue still needs a visible receipt that the scheduler ran.
    console.info(JSON.stringify(result.enabled
      ? { event: "agent_feed_tick", enabled: true, scanned: result.scanned, projected: result.projected,
          pending: result.backlog.count, oldestSeconds: result.backlog.oldestSeconds }
      : { event: "agent_feed_tick", enabled: false }));
    if (result.enabled && result.threshold) {
      console.warn(JSON.stringify({ event: "agent_feed_backlog", ...result.backlog }));
    }
    return NextResponse.json(result, { headers: privateHeaders });
  } catch {
    console.error(JSON.stringify({ event: "agent_feed_projection_failed" }));
    return NextResponse.json({ error: "The agent feed could not be projected." }, { status: 503, headers: privateHeaders });
  }
}
