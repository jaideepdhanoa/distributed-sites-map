import type { SessionUser } from "../session";

function listed(value: string | undefined, user: string) {
  return Boolean(value?.split(",").map(entry => entry.trim()).filter(Boolean).includes(user));
}

export function canViewAcquisition(session: Pick<SessionUser,"u">) {
  return listed(process.env.ACQUISITION_VIEWERS, session.u) || listed(process.env.ACQUISITION_REVIEWERS, session.u);
}

export function canReviewAcquisition(session: SessionUser) {
  return canReadPrivateAcquisitionSources(session) && session.actionRole === "reviewer" && listed(process.env.ACQUISITION_REVIEWERS, session.u);
}

export function canAddAcquisitionEvidence(session: SessionUser) {
  return canReadPrivateAcquisitionSources(session) && session.actionRole !== "viewer";
}

export function canReadPrivateAcquisitionSources(session: SessionUser) {
  return canViewAcquisition(session) && listed(process.env.ACQUISITION_PRIVATE_VIEWERS, session.u);
}

export function acquisitionOnly(session: Pick<SessionUser,"u"|"acquisitionOnly">) {
  return session.acquisitionOnly === true ||
    (canViewAcquisition(session) && !listed(process.env.ACQUISITION_SHARED_USERS, session.u));
}
