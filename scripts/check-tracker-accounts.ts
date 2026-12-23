import { sessionUser } from "../lib/session";
import { canManageAcquisitionSources, canReviewAcquisition } from "../lib/acquisition/serverMembership";
import { platformReviewers } from "../lib/platformReviewers";
import { getUsers } from "../lib/users";
import { trackerAccounts } from "../lib/tracker/accounts";

// Aggregate counts only. An invalid optional roster must never take down primary sign-in.
if (process.env.TRACKER_EDITOR_ACCOUNTS) {
  const users = getUsers();
  const check = trackerAccounts(users.filter(user => !user.trackerEditor));
  const added = users.filter(user => user.trackerEditor).length;
  console.log(`Tracker enrollment: editors=${added} existing=${check.existing} existingEditors=${check.existingEditors} complete=${check.ready && added === check.editors.length}`);
}

if (process.env.PLATFORM_REVIEWERS) {
  const users = getUsers();
  const check = platformReviewers(users);
  const named = users.filter(user => user.platformReview).map(sessionUser);
  const reviewers = named.filter(user => user.role === "user" && user.actionRole === "reviewer").length;
  const privateReview = named.filter(canReviewAcquisition).length;
  const elevated = named.filter(user => user.role === "admin" || canManageAcquisitionSources(user)).length;
  const ready = check.complete && reviewers === named.length && elevated === 0;
  console.log(`Platform review: reviewers=${reviewers} acquisition=${privateReview} elevated=${elevated} complete=${ready}`);
}
