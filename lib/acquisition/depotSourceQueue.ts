import type { Sql } from "../actions/db";
import { acquisitionOfferHeaders } from "./serverRead";
import { additionalDepotPursuit, openIntakeCandidate } from "./openIntake";
import { completedEnrollment } from "./depotEnrollment";
import { semanticEnrollmentDigest } from "./depotEnrollmentManifest";
import { depotDocumentsInstalled } from "./depotDocumentRead";
import type { DepotDocumentStatus } from "./depotDocuments";
import { depotOfferPrioritySql, depotSourceStageSql } from "./depotOfferPriority";
import { researchSourceUrl } from "./propertyResearch";
import { projectKey, projectSitePredicate, projectUrlPrefix, type ProjectReview } from "./serverProjectReview";

export type SourceStatus = Exclude<DepotDocumentStatus, "revoked"> | "missing";
export const sourceStates: Record<SourceStatus,string> = {
  missing: "No current reference", needs_review: "Needs review", unavailable: "Unavailable", unsupported: "Unsupported",
  queued: "Queued", processing: "Processing", extracted: "Pages matched",
};

type SourceRow = {
  site_id: string; name: string; market: string; stage: string | null; decision: string | null; priority: number;
  source_url: string | null; status: SourceStatus; reason: string | null; title: string | null;
  id: string | null; locator: string | null; viewer_request_at: string | null; owner: string | null; due_date: string | null; next_step: string | null;
};

export function nextSourceAction(status: SourceStatus, reason: string | null, viewerRequestAt?: string | null) {
  if (status === "missing") return "Check the referral and its attachments for a current flyer or plan for these premises.";
  if (status === "queued" || status === "processing") return "Check the result after the current source check finishes.";
  if (status === "extracted") return "Review the matched page against the proposed use in the property panel.";
  const text = reason ?? "";
  const needsPermission = /consent|permission|rights|grant|access basis|reader scope/i.test(text);
  if (viewerRequestAt && (status === "unavailable" || needsPermission))
    return "Check whether the registered reader can now open the original, then retry the source check.";
  if (/premises|suite|parcel match/i.test(text)) return "Compare the address, suite or parcel to the original and identify the matching pages.";
  if (/folder|specific file|file reference|attachment source|archived document reference/i.test(text)) return "Locate the property-specific file and record its original link.";
  if (needsPermission) return "Check the existing access and request the appropriate source permission or an authorized copy.";
  if (/host|redirect|locator|source-specific|portal/i.test(text)) return "Check the destination and locate the publisher’s original document for the same offer.";
  if (/size|format|parsing|supported|parser/i.test(text) || status === "unsupported") return "Check the file format and obtain a readable version of the original.";
  if (status === "unavailable") return "Check the original link and the reader’s access, then record an authorized current copy if needed.";
  return "Review the recorded reason and resolve the source against the offered premises.";
}

export async function depotSourceQueue(sql: Sql, scope: ProjectReview | null, enrolled = false) {
  await sql.exec("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  try {
    const result = await readCurrentQueue(sql, scope, enrolled);
    await sql.exec("COMMIT");
    return result;
  } catch (error) {
    await sql.exec("ROLLBACK");
    throw error;
  }
}

async function readCurrentQueue(sql: Sql, scope: ProjectReview | null, enrolled: boolean) {
  if (!await depotDocumentsInstalled(sql)) return null;
  // A queue row belongs to its native source. Shared property identity does not
  // grant access to a different offer's links, private history or decisions.
  const projectJoin = scope ? "CROSS JOIN (SELECT $1::text AS prefix,$2::text AS scope_key) grant_scope" : "";
  const projectFilter = scope ? "AND " + projectSitePredicate : "";
  if (scope && enrolled) throw new Error("Enrollment requires source custodian access.");
  const headers = enrolled ? [] : await acquisitionOfferHeaders(sql,scope);
  const cohort = new Map<string, typeof headers[number]>();
  for (const offer of headers) {
    if (!openIntakeCandidate(offer) && !additionalDepotPursuit(offer)) continue;
    cohort.set(offer.id,offer);
    if (offer.latestSurveyId) cohort.set(offer.latestSurveyId,offer);
  }
  const stage = enrolled ? depotSourceStageSql("o.payload") : "cohort.stage";
  const decision = enrolled ? "decision.decision" : "cohort.decision";
  const includeCohort = enrolled ? "" : `JOIN jsonb_to_recordset($${scope ? 3 : 1}::jsonb)
    AS cohort(site_id uuid,stage text,decision text) ON cohort.site_id=p.id`;
  const membership = enrolled ? `doc.id IN (SELECT jsonb_array_elements_text(result->'ids')::uuid FROM acq_receipts
    WHERE operation=$1 AND request_key=$2)` : "true";
  const requestDate = scope ? "NULL::text" : `(SELECT min(r.result->>'observedAt') FROM acq_receipts r
    WHERE r.actor='depot-source-custodian' AND r.operation='depot-drive-viewer-request'
      AND r.result->>'documentId'=doc.id::text AND doc.rights_basis IS NOT NULL AND doc.blocked_sha256 IS NULL)`;
  const {rows} = await sql.query<SourceRow>(`WITH offers AS (
    SELECT p.id AS site_id,s.source_system,s.source_key,o.payload->>'siteName' AS name,
      COALESCE(NULLIF(o.payload->>'market',''),'Unspecified') AS market,
      o.payload->>'sourceUrl' AS source_url,${stage} AS stage,${decision} AS decision,decision.owner,decision.due_date::text,decision.next_step
    FROM acq_sources s JOIN acq_sites p ON p.id=s.site_id JOIN acq_observations o
      ON (o.source_system,o.source_key,o.revision)=(s.source_system,s.source_key,s.current_revision)
    ${projectJoin}
    ${includeCohort}
    LEFT JOIN LATERAL (SELECT d.decision,d.owner,d.due_date,d.next_step FROM acq_decisions d WHERE d.site_id=p.id
      ORDER BY d.version DESC LIMIT 1) decision ON true
    WHERE o.payload->>'recordKind' IN ('lead','unresolved') ${projectFilter}
  ), ranked AS (SELECT offers.*, ${depotOfferPrioritySql("stage","decision")} AS priority FROM offers)
  SELECT ranked.site_id,ranked.name,ranked.market,ranked.stage,ranked.decision,ranked.priority,ranked.source_url,ranked.owner,ranked.due_date,ranked.next_step,
    doc.id,doc.title,doc.locator,doc.reason,${requestDate} AS viewer_request_at,CASE WHEN doc.id IS NULL THEN 'missing'
       WHEN doc.status='extracted' AND doc.due_at<=now() THEN 'queued' ELSE doc.status END AS status
  FROM ranked LEFT JOIN acq_current_depot_documents doc ON doc.site_id=ranked.site_id
    AND doc.source_system=ranked.source_system AND doc.source_key=ranked.source_key
    AND doc.status<>'revoked' ${scope ? "AND doc.source_system='asana' AND doc.allow_project" : ""}
    AND (doc.registered OR NOT EXISTS (SELECT 1 FROM acq_depot_documents b
      WHERE (b.site_id,b.source_system,b.source_key,b.source_epoch)=(doc.site_id,doc.source_system,doc.source_key,doc.source_epoch)
      AND b.registered AND (b.locator_hash=doc.locator_hash OR b.source_value=doc.locator)))
  WHERE ${membership}
  ORDER BY ranked.priority,ranked.market,ranked.name,ranked.site_id,ranked.source_system,ranked.source_key,doc.id`,
    enrolled ? [completedEnrollment,semanticEnrollmentDigest] : [...(scope ? [projectUrlPrefix(scope),projectKey(scope)] : []), JSON.stringify(Array.from(cohort,([site_id,offer])=>({site_id,stage:offer.sourceStatus,decision:offer.decision})))]);
  return rows.map(row=>{
    const offer = cohort.get(row.site_id);
    return {...row,referralId:offer?.id ?? row.site_id, inOpenIntake:offer ? openIntakeCandidate(offer) : false,
      name:offer?.name ?? row.name,market:offer?.market ?? row.market,stage:offer?.sourceStatus ?? row.stage,
      owner:offer ? offer.owner : row.owner,due_date:offer ? offer.dueDate : row.due_date,next_step:offer ? offer.nextStep : row.next_step,
      locator:researchSourceUrl(row.locator),source_url:researchSourceUrl(row.source_url)};
  });
}
