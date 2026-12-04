import { machineImportRole } from "./continuousIntake";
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
  return machineImportRole(request) === "baseline";
}
