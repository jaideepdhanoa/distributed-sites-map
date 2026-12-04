import { withSql } from "@/lib/actions/db";
import { jsonError, jsonOk } from "@/lib/actions/http";
import { InputError } from "@/lib/actions/text";
import { isSession } from "@/lib/guard";
import { cookieWriteAllowed } from "@/lib/changes/csrf";
import { assertEventsWritable, ProductionWriteRefused } from "@/lib/changes/guard";
import { previewDatabaseWriteResponse } from "@/lib/preview/block";
import { requireAcquisitionUser, canReviewAcquisition, canReadPrivateAcquisitionSources } from "@/lib/acquisition/serverAccess";
import { withAcquisitionReceipt } from "@/lib/acquisition/serverStore";
import { caseCommand, caseSiteId } from "@/lib/acquisition/caseReview";
import { parkingPolicyForMarket } from "@/lib/acquisition/employeeParking";
import { acquisitionCases, applyCaseCommand } from "@/lib/acquisition/caseStore";

function caseError(err: unknown) {
  if (err instanceof InputError) return jsonError(err.message, err.status);
  if (err instanceof ProductionWriteRefused) return jsonError("The database is unavailable for this change.", 403);
  return jsonError("Case reviews are unavailable. Check the workspace connection and migrations.", 503);
}

export async function GET(request: Request) {
  const user = await requireAcquisitionUser();
  if (!isSession(user)) return user;
  if (!canReviewAcquisition(user) || !canReadPrivateAcquisitionSources(user)) return jsonError("Reviewer access is required.", 403);
  const id = caseSiteId.safeParse(new URL(request.url).searchParams.get("siteId"));
  if (!id.success) return jsonError("Choose a site.", 400);
  try {
    return jsonOk(await withSql(async sql => {
      const cases = await acquisitionCases(sql,id.data);
      if (!cases.some(c => c.use === "Employee parking")) return { cases, parkingPolicy: null };
      const { rows } = await sql.query<{market: string}>(`SELECT DISTINCT o.payload->>'market' AS market
        FROM acq_sources s JOIN acq_observations o ON o.source_system=s.source_system
        AND o.source_key=s.source_key AND o.revision=s.current_revision WHERE s.site_id=$1 AND o.payload->>'market' IS NOT NULL`,[id.data]);
      return { cases, parkingPolicy: parkingPolicyForMarket(process.env.ACQUISITION_PARKING_CRITERIA, rows.map(r=>r.market)) };
    }));
  } catch (err) { return caseError(err); }
}

export async function POST(request: Request) {
  const blocked = previewDatabaseWriteResponse();
  if (blocked) return blocked;
  if (!cookieWriteAllowed(request)) return jsonError("Same-origin review required.", 403);
  const user = await requireAcquisitionUser();
  if (!isSession(user)) return user;
  if (!canReviewAcquisition(user) || !canReadPrivateAcquisitionSources(user)) return jsonError("Reviewer access is required.", 403);
  const data = caseCommand.safeParse(await request.json().catch(() => null));
  if (!data.success) return jsonError(data.error.issues[0].message, 400);
  const key = request.headers.get("idempotency-key") ?? "";
  try {
    assertEventsWritable();
    const result = await withSql(sql => withAcquisitionReceipt(sql, user.u, "case", key, data.data,
      tx => applyCaseCommand(tx, user.u, data.data)));
    return jsonOk(result);
  } catch (err) { return caseError(err); }
}
