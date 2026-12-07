export type EnrollmentManifest = { version: 2; worksheets: unknown[]; references: unknown[] };

export type EnrollmentReceipt = {
  status: "ready" | "previewed" | "completed";
  release: string;
  digest: string;
  counts: { worksheets: number; ordinaryLinks: number; nativeLinks: number };
  receipt?: { actor: string; when: string; appliedRelease?: string };
  batch?: { current: number; held: number; superseded: number; statuses?: Record<string, number>; reasons?: {status:string; reason:string|null; count:number}[] };
  workspace?: { status: string; counts: { eligibleReferrals: number; referralsWithReferences: number; referralsWithMatchedPages: number } };
};

const invalidManifest = "Choose a supported enrollment manifest in JSON format.";

export async function readEnrollmentManifest(file: Blob): Promise<EnrollmentManifest> {
  if (file.size > 4 * 1024 * 1024) throw new Error("Choose a manifest smaller than 4 MB.");
  let value;
  try { value = JSON.parse(await file.text()); }
  catch { throw new Error(invalidManifest); }
  // Preserve exact material for validation by the server. Reject extra envelope
  // keys instead of dropping them and inadvertently accepting a changed request.
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const keys = Object.keys(value).sort().join(",");
    if (keys === "references,version,worksheets" && value.version === 2 &&
        Array.isArray(value.worksheets) && value.worksheets.length &&
        Array.isArray(value.references) && value.references.length) return value;
  }
  throw new Error(invalidManifest);
}

export async function requestEnrollment(action?: "preview" | "apply", manifest?: EnrollmentManifest, release?: string): Promise<EnrollmentReceipt> {
  const response = await fetch("/api/acquisition/depot-document-enrollment", {
    credentials: "same-origin", cache: "no-store", redirect: "error",
    ...(action ? { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...manifest, action, release }) } : {})
  });
  if (!response.ok) {
    if (response.status === 401) throw new Error("Your session expired. Sign in and reopen document enrollment.");
    if (response.status === 403) throw new Error("Document enrollment is unavailable for this account or deployment.");
    if (response.status === 409) throw new Error("The enrollment is on hold or has changed. Refresh its status before previewing again.");
    if (response.status === 400 || response.status === 422) throw new Error("The manifest was declined. Check that you have the approved file.");
    throw new Error("The enrollment service could not complete the request.");
  }
  let value;
  try { value = await response.json(); }
  catch { throw new Error("The service returned an unreadable enrollment receipt."); }
  const counts = value?.counts;
  const totals = [counts?.worksheets, counts?.ordinaryLinks, counts?.nativeLinks];
  if (value?.batch) {
    totals.push(value.batch.current, value.batch.held, value.batch.superseded);
    if (value.batch.reasons !== undefined) {
      if (!Array.isArray(value.batch.reasons) || !value.batch.reasons.every((row: {status?:unknown;reason?:unknown;count?:unknown}) =>
        row && typeof row.status === "string" && (row.reason === null || typeof row.reason === "string") && Number.isSafeInteger(row.count) && Number(row.count)>0))
        throw new Error("The service returned an incomplete enrollment receipt.");
    }
    if (value.batch.statuses) totals.push(...Object.values(value.batch.statuses));
  }
  if (value?.workspace) totals.push(value.workspace.counts?.eligibleReferrals, value.workspace.counts?.referralsWithReferences,
    value.workspace.counts?.referralsWithMatchedPages);
  if (!["ready", "previewed", "completed"].includes(value?.status) || typeof value.release !== "string" || !value.release ||
      typeof value.digest !== "string" || !value.digest || !counts ||
      !totals.every(n => Number.isSafeInteger(n) && n >= 0) ||
      (value.receipt !== undefined && (typeof value.receipt?.actor !== "string" || typeof value.receipt?.when !== "string")) ||
      (value.receipt?.appliedRelease !== undefined && typeof value.receipt.appliedRelease !== "string") ||
      (value.status === "completed" && !value.receipt)) {
    throw new Error("The service returned an incomplete enrollment receipt.");
  }
  return value;
}
