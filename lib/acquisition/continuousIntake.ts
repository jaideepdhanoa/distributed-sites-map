import { createHash, timingSafeEqual } from "node:crypto";
import { InputError } from "@/lib/actions/text";
import { importBody, validateInput, type SourceInput } from "./serverInput";

type ImportRole = "baseline" | "queue" | "gmail";
type IntakeScope = { sheets: string[]; asanaWorkspace: string; asanaProject: string; mailbox: string };
const digest = (text: string) => createHash("sha256").update(text).digest();

export function machineImportRole(request: Request): ImportRole | null {
  const bearer = request.headers.get("authorization")?.match(/^Bearer (\S+)$/i)?.[1];
  if (!bearer || bearer.length > 1024) return null;
  const raw = process.env.ACQUISITION_IMPORT_TOKEN;
  const configured: Record<ImportRole,string | undefined> = {
    baseline: process.env.ACQUISITION_IMPORT_TOKEN_SHA256 ?? (raw ? digest(raw).toString("hex") : undefined),
    queue: process.env.ACQUISITION_QUEUE_TOKEN_SHA256,
    gmail: process.env.ACQUISITION_GMAIL_TOKEN_SHA256,
  };
  const actual = digest(bearer);
  const roles = (Object.keys(configured) as ImportRole[]).filter(role => {
    const value = configured[role];
    return value && /^[a-f0-9]{64}$/i.test(value) && timingSafeEqual(actual, Buffer.from(value,"hex"));
  });
  return roles.length === 1 ? roles[0] : null;
}

function allowedSource(row: SourceInput, scope: IntakeScope, role: "queue" | "gmail") {
  if (row.identityKey || row.visibility !== "restricted" || !row.sourceUrl || !row.sourceUpdatedAt) return false;
  const url = new URL(row.sourceUrl);
  if (url.search || url.username || url.password) return false;
  if (role === "queue" && row.sourceSystem === "asana") {
    const parts = /^\/1\/(\d+)\/project\/(\d+)\/task\/(\d+)\/?$/.exec(url.pathname);
    return url.origin === "https://app.asana.com" && !url.hash && parts &&
      parts[1] === scope.asanaWorkspace && parts[2] === scope.asanaProject && parts[3] === row.sourceKey;
  }
  if (role === "queue" && row.sourceSystem === "sheets") {
    const book = /^\/spreadsheets\/d\/([a-zA-Z0-9_-]+)\/edit$/.exec(url.pathname)?.[1];
    const tab = /^#gid=(\d+)$/.exec(url.hash)?.[1];
    if (url.origin !== "https://docs.google.com" || !book || !tab || !Array.isArray(scope.sheets)) return false;
    const prefix = book + ":" + tab;
    return scope.sheets.includes(prefix) && row.sourceKey.startsWith(prefix + ":") &&
      /^(?:id:.+|address:[a-f0-9]{64})$/.test(row.sourceKey.slice(prefix.length + 1));
  }
  if (role !== "gmail" || row.sourceSystem !== "gmail" || !scope.mailbox) return false;
  const mailboxPath = "/mail/u/" + encodeURIComponent(scope.mailbox.toLowerCase()) + "/";
  if (url.origin !== "https://mail.google.com" || url.pathname !== mailboxPath || !/^#all\/[a-zA-Z0-9_-]+$/.test(url.hash) ||
    !/^[0-9a-f]{64}\/option\/[0-9a-f]{24}$/.test(row.sourceKey) || row.recordKind === "example" ||
    row.uses.length || row.sourceUpdatedAt !== row.observedAt) return false;
  const facts = row.facts, parcel = facts["Property reference"];
  if (Object.keys(facts).some(key => !["Property reference", "Submission date", "Intake channel"].includes(key)) ||
    (facts["Submission date"] && Date.parse(facts["Submission date"]) !== Date.parse(row.observedAt)) ||
    (facts["Intake channel"] && facts["Intake channel"] !== "Forwarded acquisition submission")) return false;
  const identifiers = [row.address, parcel].filter((s): s is string => Boolean(s));
  return (row.recordKind === "unresolved" || identifiers.length > 0) && row.sourceText.trim().length > 0 &&
    identifiers.every(id => row.sourceText.toLowerCase().includes(id.toLowerCase())) &&
    [...identifiers, "Forwarded property", "Forwarded property for review"].includes(row.siteName);
}

export function scopedObservations(role: "queue" | "gmail", input: unknown, policy = process.env.ACQUISITION_INTAKE_SCOPE) {
  const body = validateInput(importBody, input);
  let candidate: Partial<IntakeScope> | null = null;
  try { candidate = JSON.parse(policy || "null"); } catch { /* A malformed policy authorizes no sources. */ }
  const scope = candidate && Array.isArray(candidate.sheets) &&
    candidate.sheets.every(id => typeof id === "string" && /^[a-zA-Z0-9_-]+:[0-9]+$/.test(id)) &&
    typeof candidate.asanaWorkspace === "string" && /^[0-9]+$/.test(candidate.asanaWorkspace) &&
    typeof candidate.asanaProject === "string" && /^[0-9]+$/.test(candidate.asanaProject) &&
    typeof candidate.mailbox === "string" && /^[^\s/@]+@[^\s/@]+\.[^\s/@]+$/.test(candidate.mailbox)
    ? candidate as IntakeScope : null;
  if (!scope || body.records.length > 25 || !body.records.every(row => allowedSource(row, scope, role)))
    throw new InputError("This credential cannot submit this source or action.", 403);
  return body;
}
