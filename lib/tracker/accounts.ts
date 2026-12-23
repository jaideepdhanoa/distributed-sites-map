import { resolveActionRole } from "../actions/roles";
import type { AuthUser } from "../users";
import { alertEmailMap, configuredEmail, effectiveEmail } from "../alerts/mailboxes";
import alerts from "../../config/alerts.json";
import comms from "../../config/comms.json";

type Entry = Record<string, unknown>;
const normalize = (text: unknown) => typeof text === "string" ? text.trim().toLowerCase() : "";

function reservedIdentities() {
  const privateLists = [process.env.ACQUISITION_PRIVATE_VIEWERS, process.env.ACQUISITION_REVIEWERS,
    process.env.GMAIL_LINK_VIEWERS].flatMap(value => value?.split(",") ?? []);
  return new Set([...alerts.adminUsernames, ...alerts.previewAdmins, ...comms.gmailLinkViewers,
    ...privateLists].map(normalize));
}

function readConfig(): { editors: Entry[]; existing: Entry[] } | null {
  try {
    const config = JSON.parse(process.env.TRACKER_EDITOR_ACCOUNTS || "");
    const valid = (rows: unknown) => Array.isArray(rows) && rows.every(row => row && typeof row === "object" && !Array.isArray(row));
    if (valid(config.editors) && valid(config.existing ?? [])) return { editors: config.editors, existing: config.existing ?? [] };
  } catch { /* The primary directory is independent of optional enrollment. */ }
  return null;
}

// Only new, opaque IDs are valid here. Never import role fields or replace a primary login.
// Existing entries are checks for the operator only, and cannot confer access.
export function trackerAccounts(primary: AuthUser[]) {
  const config = readConfig();
  const editors: AuthUser[] = [];
  if (!config || !primary.length) return { editors, ready: false, existing: 0, existingEditors: 0 };
  const reserved = reservedIdentities();
  const overrides = alertEmailMap();
  const taken = new Set(primary.flatMap(user => [user.u, user.email, effectiveEmail(user), normalize(user.displayName)]));
  const ids = config.editors.map(row => normalize(row.u));
  const emails = config.editors.map(row => normalize(row.email));
  for (const [i, row] of config.editors.entries()) {
    const u = ids[i], email = emails[i];
    const name = typeof row.name === "string" ? row.name.trim() : "";
    const h = row.h;
    if (!/^tracker-[a-f0-9]{16}$/.test(u) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !name ||
        typeof h !== "string" || !/^\$2[ab]\$12\$[./A-Za-z0-9]{53}$/.test(h)) continue;
    if (ids.indexOf(u) !== ids.lastIndexOf(u) || emails.indexOf(email) !== emails.lastIndexOf(email)) continue;
    // Older accounts can have a first-name username and no email on file.
    const local = email.split("@")[0];
    const aliases = [u, email, local, local.split(".")[0], normalize(name), normalize(name).split(/\s/)[0]];
    if (aliases.some(alias => taken.has(alias)) || reserved.has(u) || reserved.has(email) || overrides[u] || configuredEmail(u)) continue;
    editors.push({u, email, h, displayName: name, role: "user", roleLabel: "user", actionRole: "viewer", trackerEditor: true});
  }
  let existingEditors = 0;
  const existing = config.existing.filter(row => {
    const matches = primary.filter(user => user.u === normalize(row.u));
    if (matches.length !== 1) return false;
    const address = effectiveEmail(matches[0]);
    if (address && address !== normalize(row.email)) return false;
    if (matches[0].role === "admin" || resolveActionRole(matches[0]) !== "viewer") existingEditors++;
    return true;
  }).length;
  return { editors, existing, existingEditors, ready: editors.length === config.editors.length && existing === config.existing.length };
}
