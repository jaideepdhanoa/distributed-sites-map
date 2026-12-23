import { getDistributedUsers } from "@/lib/users";
import { effectiveEmail } from "./mailboxes";

export { alertEmailMap } from "./mailboxes";

/** Mailbox for an app account. ALERT_EMAILS overrides the account, then the config map. */
export function accountEmail(username: string): string | null {
  const id = username.trim().toLowerCase();
  const user = getDistributedUsers().find((account) => account.u === id);
  return user ? effectiveEmail(user) : null;
}

export function deliveryRecipients(actorId: string, userIds: string[]): { userId: string; email: string }[] {
  const actor = actorId.trim().toLowerCase();
  const seen = new Set<string>();
  const out: { userId: string; email: string }[] = [];
  for (const raw of userIds) {
    const userId = raw.trim().toLowerCase();
    if (!userId || userId === actor || seen.has(userId)) continue;
    seen.add(userId);
    const email = accountEmail(userId);
    if (!email) continue;
    out.push({ userId, email });
  }
  return out;
}
