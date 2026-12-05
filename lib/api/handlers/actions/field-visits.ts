import { canReadFinancials } from "@/lib/agent/access";
import { isResponse, jsonError, jsonOk, openActions, runWrite } from "@/lib/actions/http";
import { readNativeVisits, saveNativeVisit } from "@/lib/actions/nativeVisits";
import { nativeVisitAccess, nativeVisitCommand } from "@/lib/selection/nativeVisit";
import { loadSelectionReview } from "../data/selection-review";

export async function GET() {
  const session = await openActions("viewer");
  if (isResponse(session)) return session;
  if (!canReadFinancials(session.actionRole)) return jsonError("Financial access required.",403);
  const visits = await runWrite(session,{action:"field.visit.read"},sql => readNativeVisits(sql));
  return isResponse(visits) ? visits : jsonOk({visits,...nativeVisitAccess(session.actionRole)});
}

export async function POST(request:Request) {
  const session = await openActions("contributor");
  if (isResponse(session)) return session;
  if (!canReadFinancials(session.actionRole)) return jsonError("Financial access required.",403);
  const parsed = nativeVisitCommand.safeParse(await request.json().catch(() => null));
  if (!parsed.success || !request.headers.get("Idempotency-Key")) return jsonError("Review the visit fields, date and save reference.",400);
  const command = parsed.data;
  if ("booking" in command && !nativeVisitAccess(session.actionRole).canCoordinate) {
    return jsonError("A reviewer records booking clearance.",403);
  }
  // Resolve eligibility before borrowing the transaction connection from the shared pool.
  const portfolio = await loadSelectionReview(session.actionRole);
  const candidate = portfolio.visitRecommendations?.find(item => item.siteId === command.siteId);
  const hold = candidate && (candidate.status === "hold" || candidate.status === "evidence-needed") ? candidate.nextCheck : undefined;
  const visit = await runWrite(session,{action:"field.visit",targetKind:"deal",targetId:command.siteId},
    sql => saveNativeVisit(sql,request,session.u,session.actionRole,command,{eligible:Boolean(candidate),hold}));
  return isResponse(visit) ? visit : jsonOk({visit});
}
