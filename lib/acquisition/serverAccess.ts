import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { isSession, privateHeaders, requireUser } from "@/lib/guard";
import { canViewAcquisition } from "./serverMembership";
export { canViewAcquisition, canReviewAcquisition, canAddAcquisitionEvidence, canReadPrivateAcquisitionSources } from "./serverMembership";

export async function requireAcquisitionUser() {
  const session = await requireUser();
  if (!isSession(session) || canViewAcquisition(session)) return session;
  return NextResponse.json({ error: "This account does not have acquisition workspace access." }, { status: 403, headers: privateHeaders });
}

export function acquisitionImportAuthorized(request: Request) {
  const configured = process.env.ACQUISITION_IMPORT_TOKEN;
  const supplied = request.headers.get("authorization")?.match(/^Bearer (\S+)$/i)?.[1];
  if (!configured || !supplied) return false;
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(supplied), digest(configured));
}
