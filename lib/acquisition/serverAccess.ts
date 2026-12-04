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
  if (!supplied || supplied.length > 1024) return false;
  const digest = (value: string) => createHash("sha256").update(value).digest();
  const configuredHash = process.env.ACQUISITION_IMPORT_TOKEN_SHA256;
  const actual = digest(supplied);
  if (configuredHash !== undefined) {
    return /^[0-9a-f]{64}$/i.test(configuredHash) && timingSafeEqual(actual, Buffer.from(configuredHash,"hex"));
  }
  return Boolean(configured && timingSafeEqual(actual,digest(configured)));
}
