import { getUsers } from "../users";
import { resolveActionRole } from "../actions/roles";
import { canReadPrivateAcquisitionSources, canReviewAcquisition } from "./serverMembership";

// Only counts leave the server. Never serialize account records or membership input.
export function acquisitionEnrollmentCounts() {
  const people=new Map(getUsers().map(u=>[u.u,{u:u.u,role:u.role,actionRole:resolveActionRole(u)}]));
  const sessions=[...people.values()];
  const requested=new Set([process.env.ACQUISITION_PRIVATE_VIEWERS,process.env.ACQUISITION_REVIEWERS]
    .flatMap(s=>s?.split(",")??[]).map(s=>s.trim()).filter(Boolean));
  return {workspace:sessions.length,privateSources:sessions.filter(canReadPrivateAcquisitionSources).length,
    reviewers:sessions.filter(canReviewAcquisition).length,unresolved:[...requested].filter(n=>!people.has(n)).length};
}
