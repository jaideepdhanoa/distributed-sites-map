import { canReadFinancials } from "@/lib/agent/access";
import { isResponse, jsonError, jsonOk, openActions, runWrite } from "@/lib/actions/http";
import { readNativeVisits, saveNativeVisit } from "@/lib/actions/nativeVisits";
import { nativeVisitAccess, nativeVisitCommand, nativeVisitSiteId } from "@/lib/selection/nativeVisit";
import { isActiveChargingVisit } from "@/lib/selection/visitShortlist";
import { loadSelectionReview } from "../data/selection-review";

export async function GET(request:Request) {
  const session = await openActions("viewer");
  if (isResponse(session)) return session;
  if (!canReadFinancials(session.actionRole)) return jsonError("Financial access required.",403);
  const sites = new URL(request.url).searchParams.getAll("site");
  if (sites.length > 1 || (sites.length === 1 && !nativeVisitSiteId.safeParse(sites[0]).success)) {
    return jsonError("Choose a valid pipeline site.",400);
  }
  const [siteId] = sites;
  const visits = await runWrite(session,{action:"field.visit.read",targetId:siteId},sql => readNativeVisits(sql));
  if (isResponse(visits)) return visits;
  const register = {visits:siteId ? (visits[siteId] ? {[siteId]:visits[siteId]} : {}) : visits,...nativeVisitAccess(session.actionRole)};
  if (!siteId) return jsonOk(register);
  // Market rank needs the same portfolio comparison as the list. Return only the requested site's record.
  const portfolio = await loadSelectionReview(session.actionRole,visits);
  return jsonOk({...register,
    row:portfolio.rows.find(row => row.id === siteId) ?? null,
    recommendation:portfolio.visitRecommendations?.find(item => item.siteId === siteId) ?? null,
  });
}

export async function POST(request:Request) {
  const session = await openActions("contributor");
  if (isResponse(session)) return session;
  if (!canReadFinancials(session.actionRole)) return jsonError("Financial access required.",403);
  const parsed = nativeVisitCommand.safeParse(await request.json().catch(() => null));
  if (!parsed.success || !request.headers.get("Idempotency-Key")) return jsonError("Review the visit fields, date and save reference.",400);
  const command = parsed.data;
  if (!("choice" in command) && !nativeVisitAccess(session.actionRole).canCoordinate) {
    return jsonError("A reviewer records screening evidence and booking clearance.",403);
  }
  // Resolve eligibility before borrowing the transaction connection from the shared pool.
  const portfolio = await loadSelectionReview(session.actionRole);
  const candidate = portfolio.visitRecommendations?.find(item => item.siteId === command.siteId);
  const row = portfolio.rows.find(item => item.id === command.siteId);
  const active = isActiveChargingVisit(row);
  const scopeKeys = active ? candidate?.alternatives.flatMap(a => a.screen ? [a.screen.scopeKey] : []) ?? [] : [];
  const clearedScopeKey = active && candidate?.status === "recommended" && candidate.screen?.state === "clear"
    ? candidate.screen.scopeKey : undefined;
  const hold = candidate && (candidate.status === "hold" || candidate.status === "evidence-needed") ? candidate.nextCheck : undefined;
  const visit = await runWrite(session,{action:"field.visit",targetKind:"deal",targetId:command.siteId},
    sql => saveNativeVisit(sql,request,session.u,session.actionRole,command,{
      eligible:Boolean(candidate) && (!("evidence" in command) || active),hold,
      scopeKeys,clearedScopeKey,evidenceVersion:row?.visitEvidence?.version,
    }));
  return isResponse(visit) ? visit : jsonOk({visit});
}
