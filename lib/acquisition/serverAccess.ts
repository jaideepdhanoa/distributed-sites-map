import { machineImportRole } from "./continuousIntake";
export { requireUser as requireAcquisitionUser } from "@/lib/guard";
export { canManageAcquisitionSources, canReviewAcquisition, canAddAcquisitionEvidence, canReadPrivateAcquisitionSources } from "./serverMembership";

export function acquisitionImportAuthorized(request: Request) {
  return machineImportRole(request) === "baseline";
}
