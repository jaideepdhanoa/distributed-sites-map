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
