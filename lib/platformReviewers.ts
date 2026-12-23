import { effectiveEmail } from "./alerts/mailboxes";
import type { AuthUser } from "./users";

export type ReviewScope = "shared" | "acquisition";
type Grant = {u?:string; email:string; scope:ReviewScope};

function readGrants(): Grant[] | null {
  try {
    const rows: unknown = JSON.parse(process.env.PLATFORM_REVIEWERS || "[]");
    if (!Array.isArray(rows)) return null;
    const grants: Grant[] = [];
    for (const row of rows) {
      if (!row || typeof row !== "object" || !["shared","acquisition"].includes(row.scope) ||
          typeof row.email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row.email) ||
          (row.u !== undefined && (typeof row.u !== "string" || !row.u.trim()))) return null;
      grants.push({u:row.u?.trim().toLowerCase(), email:row.email.toLowerCase(), scope:row.scope});
    }
    return grants;
  } catch { return null; }
}

// This separate roster cannot create a login, change a password or grant admin.
// A primary username never falls through to an email-only supplemental login.
export function platformReviewers(users: AuthUser[]) {
  const grants = readGrants();
  const scoped = new Map<AuthUser, ReviewScope>();
  const unchanged = {users, complete:grants?.length === 0};
  if (!grants?.length) return unchanged;
  const people = users.map(user => ({user, address:effectiveEmail(user)}));
  const addresses = new Set<string>();
  for (const {u,email,scope} of grants) {
    const candidates = people.filter(({user,address}) =>
      u ? !user.trackerEditor && user.u === u : user.trackerEditor && address === email);
    if (candidates.length !== 1 || addresses.has(email)) return unchanged;
    const {user,address} = candidates[0];
    if (user.role !== "user" || scoped.has(user) || (address && address !== email) ||
        (user.email && user.email !== email) || people.some(p => p.user !== user &&
          (p.user.u === user.u || p.user.email === email || p.address === email))) return unchanged;
    addresses.add(email);
    scoped.set(user,scope);
  }
  return {users:users.map((user):AuthUser => {
    const platformReview = scoped.get(user);
    return platformReview ? {...user, actionRole:"reviewer", platformReview} : user;
  }), complete:true};
}
