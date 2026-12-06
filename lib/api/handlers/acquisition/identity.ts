import { withSql } from "@/lib/actions/db";
import { jsonError, jsonOk } from "@/lib/actions/http";
import { InputError } from "@/lib/actions/text";
import { isSession } from "@/lib/guard";
import { cookieWriteAllowed } from "@/lib/changes/csrf";
import { assertEventsWritable, ProductionWriteRefused } from "@/lib/changes/guard";
import { previewDatabaseWriteResponse } from "@/lib/preview/block";
import { requireAcquisitionUser, canReviewAcquisition, canReadPrivateAcquisitionSources } from "@/lib/acquisition/serverAccess";
import { withAcquisitionReceipt } from "@/lib/acquisition/serverStore";
import { compareResearchReferrals } from "@/lib/acquisition/propertyLink";
import { identityCommand, identityHistory, identitySite, reviewIdentity } from "@/lib/acquisition/identityReview";

function identityError(error: unknown) {
  if (error instanceof InputError) return jsonError(error.message, error.status);
  if (error instanceof ProductionWriteRefused) return jsonError("The database is unavailable for this change.", 403);
  return jsonError("Property relationship reviews are unavailable.", 503);
}

async function authorizedReviewer() {
  const user = await requireAcquisitionUser();
  if (!isSession(user)) return user;
  return canReviewAcquisition(user) && canReadPrivateAcquisitionSources(user)
    ? user : jsonError("Private reviewer access is required.", 403);
}

export async function GET(request: Request) {
  const user = await authorizedReviewer();
  if (!isSession(user)) return user;
  const params=new URL(request.url).searchParams;
  const parsed=identitySite.safeParse(params.get("siteId"));
  const other=identitySite.optional().safeParse(params.get("otherId") ?? undefined);
  if (!other.success) return jsonError("Choose a second property.",400);
  if (!parsed.success) return jsonError("Choose a property.", 400);
  try {
    return jsonOk(await withSql(async sql=>({history:await identityHistory(sql,parsed.data),
      comparison:other.data ? await compareResearchReferrals(sql,parsed.data,other.data) : []})));
  } catch (error) { return identityError(error); }
}

export async function POST(request: Request) {
  const blocked = previewDatabaseWriteResponse();
  if (blocked) return blocked;
  if (!cookieWriteAllowed(request)) return jsonError("A same-origin review is required.", 403);
  const user = await authorizedReviewer();
  if (!isSession(user)) return user;
  const parsed = identityCommand.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return jsonError("Choose two properties, their relationship and a reason.", 400);
  try {
    assertEventsWritable();
    return jsonOk(await withSql(sql => withAcquisitionReceipt(sql, user.u, "identity-review",
      request.headers.get("idempotency-key"), parsed.data, tx => reviewIdentity(tx, user.u, parsed.data))));
  } catch (error) { return identityError(error); }
}
