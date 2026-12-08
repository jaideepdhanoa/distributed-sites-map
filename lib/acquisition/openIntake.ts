import type { AcquisitionSite } from "./serverTypes";

export function openIntakeCandidate(site: Pick<AcquisitionSite,"recordKind"|"decision"|"sourceLifecycle">) {
  if (site.recordKind==="unresolved") return true;
  return site.recordKind==="lead" && (site.decision==="pursue" || site.decision==="hold" ||
    (!site.decision && site.sourceLifecycle!=="closed" && site.sourceLifecycle!=="advanced"));
}

export function additionalDepotPursuit(site: Pick<AcquisitionSite,"recordKind"|"decision"|"sourceStatus">) {
  return site.recordKind==="lead" && site.decision!=="pass" &&
    ["loi","in loi","loi pursuit","lease pursuit"].includes(site.sourceStatus?.trim().toLowerCase() ?? "");
}

/**
 * Sites being pursued: a Pursue decision, or, with no decision yet, a source status of
 * Shortlist Pursuit, Pursuing, LOI Pursuit or Lease Pursuit. Contracted stays out.
 */
export function pursuitCandidate(site: Pick<AcquisitionSite,"recordKind"|"decision"|"sourceStatus">) {
  if (site.recordKind!=="lead" || site.decision==="pass" || site.decision==="hold") return false;
  if (site.decision==="pursue") return true;
  return !site.decision && ["shortlist pursuit","pursuing","loi pursuit","lease pursuit"].includes(site.sourceStatus?.trim().toLowerCase() ?? "");
}
