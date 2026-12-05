import { jsonError } from "../actions/http";
import { isSession } from "../guard";
import type { SessionUser } from "../session";
import { requireAcquisitionUser } from "./serverAccess";
import { acquisitionOnly, canReadPrivateAcquisitionSources, canReviewAcquisition } from "./serverMembership";

export function canAccessPropertyLinks(user: SessionUser, write = false) {
  return !acquisitionOnly(user) && canReadPrivateAcquisitionSources(user) && (!write || canReviewAcquisition(user));
}

export async function requirePropertyLinkAccess(write = false) {
  const user = await requireAcquisitionUser();
  if (!isSession(user) || canAccessPropertyLinks(user,write)) return user;
  return jsonError("Shared property research access is required.", 403);
}
