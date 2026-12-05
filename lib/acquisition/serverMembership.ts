import type { SessionUser } from "../session";

function listed(value: string | undefined, user: string) {
  return Boolean(value?.split(",").map(entry => entry.trim()).filter(Boolean).includes(user));
}

export function canReviewAcquisition(session: SessionUser) {
  return canReadPrivateAcquisitionSources(session) && session.actionRole === "reviewer" && listed(process.env.ACQUISITION_REVIEWERS, session.u);
}

export function canAddAcquisitionEvidence(session: SessionUser) {
  return canReadPrivateAcquisitionSources(session) && session.actionRole !== "viewer";
}

export function canReadPrivateAcquisitionSources(session: SessionUser) {
  return listed(process.env.ACQUISITION_PRIVATE_VIEWERS, session.u);
}
