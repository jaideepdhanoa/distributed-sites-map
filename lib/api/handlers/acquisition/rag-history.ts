import { actionsEnabled, withSql } from "@/lib/actions/db";
import { jsonError, jsonOk } from "@/lib/actions/http";
import { InputError } from "@/lib/actions/text";
import { canReviewAcquisition, requireAcquisitionUser } from "@/lib/acquisition/serverAccess";
import { readRagHistory } from "@/lib/acquisition/ragHistory";
import { isSession } from "@/lib/guard";

export async function GET(request: Request) {
  const session = await requireAcquisitionUser();
  if (!isSession(session)) return session;
  if (!canReviewAcquisition(session)) return jsonError("Full acquisition reviewer access is required.", 403);
  if (!actionsEnabled()) return jsonError("The acquisition database is unavailable.", 503);
  try {
    return jsonOk(await withSql(sql => readRagHistory(sql, new URL(request.url).searchParams)));
  } catch (error) {
    if (error instanceof InputError) return jsonError(error.message, error.status);
    return jsonError("The historical RAG register is unavailable.", 503);
  }
}
