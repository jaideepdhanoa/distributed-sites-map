import { platformReviewers, type ReviewScope } from "./platformReviewers";
import { trackerAccounts } from "./tracker/accounts";
import alertDefaults from "../config/alerts.json";

export type AuthUser = {
  trackerEditor?: true;
  platformReview?: ReviewScope;
  u: string;
  h: string;
  role: "admin" | "user";
  roleLabel: string;
  actionRole: "viewer" | "contributor" | "reviewer" | null;
  displayName: string;
  email: string;
};

const ACTION = new Set(["viewer", "contributor", "reviewer"]);
const PROMOTED_ADMINS = new Set(
  (Array.isArray(alertDefaults.adminUsernames) ? alertDefaults.adminUsernames : [])
    .map((name) => String(name).trim().toLowerCase())
    .filter(Boolean),
);

function previewAdmin(username: string): boolean {
  if (process.env.VERCEL_ENV !== "preview") return false;
  const names = Array.isArray(alertDefaults.previewAdmins) ? alertDefaults.previewAdmins : [];
  return names.some((name) => String(name).trim().toLowerCase() === username);
}

function primaryUsers(): AuthUser[] {
  const raw = process.env.AUTH_USERS;
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const users: AuthUser[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const u = String(row.u ?? row.username ?? "").trim().toLowerCase();
    const h = String(row.h ?? row.hash ?? row.passwordHash ?? "");
    const roleLabel = String(row.role ?? "user").trim().toLowerCase() || "user";
    const role = roleLabel === "admin" ? "admin" : "user";
    const explicit = String(row.actionRole ?? "").trim().toLowerCase();
    const actionRole = ACTION.has(explicit) ? (explicit as AuthUser["actionRole"]) : ACTION.has(roleLabel) ? (roleLabel as AuthUser["actionRole"]) : null;
    const named = String(row.name ?? row.displayName ?? "").trim();
    const displayName = named || u;
    const emailRaw = String(row.email ?? "").trim().toLowerCase();
    const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailRaw) ? emailRaw : "";
    const promoted = PROMOTED_ADMINS.has(u) || previewAdmin(u);
    const accountRole = promoted ? "admin" : role;
    const accountAction = promoted ? "reviewer" : actionRole;
    if (u && h.startsWith("$2")) users.push({ u, h, role: accountRole, roleLabel, actionRole: accountAction, displayName, email });
  }
  return users;
}

export function getUsers(): AuthUser[] {
  const primary = primaryUsers();
  const users = primary.length && process.env.TRACKER_EDITOR_ACCOUNTS
    ? [...primary, ...trackerAccounts(primary).editors] : primary;
  return process.env.PLATFORM_REVIEWERS ? platformReviewers(users).users : users;
}

/** Every signed-in account can open Distributed Sites records. */
export { getUsers as getDistributedUsers };
