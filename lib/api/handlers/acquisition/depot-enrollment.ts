import { withSql, actionsEnabled } from "@/lib/actions/db";
import { jsonError, jsonOk } from "@/lib/actions/http";
import { InputError } from "@/lib/actions/text";
import { enrollmentStatus, runEnrollment } from "@/lib/acquisition/depotEnrollment";
import { enrollmentPlan } from "@/lib/acquisition/depotEnrollmentManifest";
import { canManageAcquisitionSources, requireAcquisitionUser } from "@/lib/acquisition/serverAccess";
import { cookieWriteAllowed } from "@/lib/changes/csrf";
import { assertEventsWritable, ProductionWriteRefused } from "@/lib/changes/guard";
import { isSession } from "@/lib/guard";
import { previewDatabaseWriteResponse } from "@/lib/preview/block";
import { readBody } from "./workspace";

async function enrollment(request: Request, write: boolean) {
  const user = await requireAcquisitionUser();
  if (!isSession(user)) return user;
  if (!canManageAcquisitionSources(user)) return jsonError("A source custodian is required.", 403);
  const release = process.env.VERCEL_GIT_COMMIT_SHA ?? "";
  if (process.env.VERCEL_ENV !== "production" || !/^[a-f0-9]{40}$/.test(release))
    return jsonError("Worksheet enrollment is available on the production release.", 403);
  if (!actionsEnabled()) return jsonError("The workspace database is unavailable.", 503);
  try {
    if (!write) return jsonOk(await withSql(sql => enrollmentStatus(sql,user.u,release)));
    if (!cookieWriteAllowed(request)) return jsonError("A same-origin request is required.", 403);
    const blocked = previewDatabaseWriteResponse();
    if (blocked) return blocked;
    assertEventsWritable();
    const plan = enrollmentPlan(await readBody(request));
    if (plan.release !== release) return jsonError("The deployed release changed. Reload and preview the file.", 409);
    return jsonOk(await withSql(sql => runEnrollment(sql,user.u,plan)));
  } catch (error) {
    if (error instanceof InputError) return jsonError(error.message,error.status);
    if (error instanceof ProductionWriteRefused) return jsonError("Production enrollment is unavailable.",403);
    return jsonError("The worksheet enrollment could not be verified.",503);
  }
}
export const GET = (request: Request) => enrollment(request,false);
export const POST = (request: Request) => enrollment(request,true);
