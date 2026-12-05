import { withSql } from "@/lib/actions/db";
import { jsonError, jsonOk } from "@/lib/actions/http";
import { requireAcquisitionUser, canReadPrivateAcquisitionSources, canReviewAcquisition } from "@/lib/acquisition/serverAccess";
import { readDecisionPeriod, reportQuery } from "@/lib/acquisition/decisionReportStore";
import { marketPackQuery, readMarketPack } from "@/lib/acquisition/marketPackStore";
import { isSession } from "@/lib/guard";

export async function GET(request: Request) {
  const user = await requireAcquisitionUser();
  if (!isSession(user)) return user;
  if (!canReadPrivateAcquisitionSources(user)) return jsonError("Private source access is required for review reports.", 403);
  const params = new URL(request.url).searchParams;
  if (params.get("view") === "market-pack") {
    if (!canReviewAcquisition(user)) return jsonError("Full acquisition reviewer access is required for market packs.",403);
    const query = marketPackQuery.safeParse({market:params.get("market"),start:params.get("start"),end:params.get("end")});
    if (!query.success) return jsonError("Choose a market and a valid reporting window through today.",400);
    try {
      return jsonOk(await withSql(sql=>readMarketPack(sql,query.data)));
    } catch { return jsonError("The market pack is unavailable.",503); }
  }
  const query = reportQuery.safeParse({ start:params.get("start"), end:params.get("end"), afterSite:params.get("afterSite"), afterVersion:params.get("afterVersion") });
  if (!query.success) return jsonError("Choose a valid report period.", 400);
  try {
    return jsonOk(await withSql(sql => readDecisionPeriod(sql,query.data)));
  } catch {
    return jsonError("The decision report is unavailable.",503);
  }
}
