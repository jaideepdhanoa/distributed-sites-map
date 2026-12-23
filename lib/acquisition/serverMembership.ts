import type { SessionUser } from "../session";

function listed(value: string | undefined, user: string) {
  return Boolean(value?.split(",").map(entry => entry.trim()).filter(Boolean).includes(user));
}

function namedAcquisitionReviewer(session: SessionUser) {
  return session.role === "user" && session.actionRole === "reviewer" && session.platformReview === "acquisition";
}

// Managing publication and source enrollment stays with the original custodians.
export function canManageAcquisitionSources(session: SessionUser) {
  return !session.platformReview && session.actionRole === "reviewer" && listed(process.env.ACQUISITION_PRIVATE_VIEWERS, session.u)
    && listed(process.env.ACQUISITION_REVIEWERS, session.u);
}

export function canReviewAcquisition(session: SessionUser) {
  return namedAcquisitionReviewer(session) || canManageAcquisitionSources(session);
}

export function canAddAcquisitionEvidence(session: SessionUser) {
  return canReadPrivateAcquisitionSources(session) && session.actionRole !== "viewer";
}

export function canReadPrivateAcquisitionSources(session: SessionUser) {
  return namedAcquisitionReviewer(session) || listed(process.env.ACQUISITION_PRIVATE_VIEWERS, session.u);
}
