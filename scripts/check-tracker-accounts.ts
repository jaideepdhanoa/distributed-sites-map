import { getUsers } from "../lib/users";
import { trackerAccounts } from "../lib/tracker/accounts";

// Aggregate counts only. An invalid optional roster must never take down primary sign-in.
if (process.env.TRACKER_EDITOR_ACCOUNTS) {
  const users = getUsers();
  const check = trackerAccounts(users.filter(user => !user.trackerEditor));
  const added = users.filter(user => user.trackerEditor).length;
  console.log(`Tracker enrollment: editors=${added} existing=${check.existing} existingEditors=${check.existingEditors} complete=${check.ready && added === check.editors.length}`);
}
