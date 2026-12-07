import type { Sql } from "../actions/db";
import { InputError } from "../actions/text";
import { enrollmentCounts, operatorDigest, semanticEnrollmentDigest, type EnrollmentCommand } from "./depotEnrollmentManifest";
import { observeDocumentLinks, setWorksheetPolicy, worksheetCell } from "./depotDocumentJobs";
import { depotDocumentStatus } from "./depotDocumentRead";

const preview = "depot-native-enrollment-preview";
export const completedEnrollment = "depot-native-enrollment-complete";
const held = () => new InputError("An existing document or worksheet permission is withdrawn, held, or incompatible with enrollment.", 409);
const stale = () => new InputError("A source revision or archive cell no longer matches its approved referral.", 409);

type Receipt = {
  actor: string; at: Date | string; operation: string; request_hash: string;
  result: {release: string; inputHash: string; counts: typeof enrollmentCounts; ids?: string[]};
};

async function findReceipt(sql: Sql, actor: string, release: string) {
  const {rows: [receipt]} = await sql.query<Receipt>(
    `SELECT actor,created_at AS at,operation,request_hash,result FROM acq_receipts
     WHERE (operation=$1 AND request_key=$3) OR (operation=$2 AND request_key=$4 AND actor=$5)
     ORDER BY (operation=$1) DESC,created_at DESC LIMIT 1`,
    [completedEnrollment, preview, semanticEnrollmentDigest, release, actor]);
  return receipt;
}

async function batchProgress(sql: Sql, ids: string[]) {
  const {rows} = await sql.query<{status:string; reason:string|null; n:number; held:number}>(
    `SELECT CASE WHEN d.id IS NULL THEN 'superseded'
       WHEN d.status='extracted' AND d.due_at<=now() THEN 'queued' ELSE d.status END AS status,d.reason,
       count(*)::int AS n,count(*) FILTER (WHERE d.status<>'revoked' AND
         (d.blocked_sha256 IS NOT NULL OR d.rights_basis IS NULL))::int AS held
     FROM unnest($1::uuid[]) AS saved(id) LEFT JOIN acq_current_depot_documents d USING(id)
     GROUP BY 1,2 ORDER BY 1,2`, [ids]);
  const statuses: Record<string,number> = {};
  let current = 0, held = 0, superseded = 0;
  for (const row of rows) {
    if (row.status === "superseded") superseded += row.n;
    else {
      statuses[row.status] = (statuses[row.status] ?? 0) + row.n;
      current += row.n;
      held += row.held;
    }
  }
  return {current, held, superseded, statuses, reasons: rows.map(row=>({status:row.status, reason:row.reason, count:row.n}))};
}

export async function enrollmentStatus(sql: Sql, actor: string, release: string) {
  const receipt = await findReceipt(sql, actor, release);
  const status = !receipt ? "ready" : receipt.operation === completedEnrollment ? "completed" : "previewed";
  const result = {status, release, digest: receipt?.request_hash ?? semanticEnrollmentDigest, counts: receipt?.result.counts ?? enrollmentCounts,
    ...(receipt ? {receipt: {actor: receipt.actor, when: new Date(receipt.at).toISOString(),
      ...(status === "completed" ? {appliedRelease: receipt.result.release} : {})}} : {})};
  if (status !== "completed") return result;
  return {...result, batch: await batchProgress(sql, receipt.result.ids!), workspace: await depotDocumentStatus(sql)};
}

type Observe = Extract<EnrollmentCommand,{action:"observeLinks"}>;
type Link = Observe["records"][number];
function sameRow(observedUrl: string, approvedUrl: string, allowSheetOnly = false) {
  const observed = worksheetCell(observedUrl);
  const approved = worksheetCell(approvedUrl);
  return !!approved?.row && !!observed && observed.sheet === approved.sheet &&
    (observed.row === approved.row || (allowSheetOnly && !observed.row));
}

async function validateBindings(sql: Sql, links: Link[]) {
  // The semantic commitment fixes literal current/archive cells. The live revision and
  // evidence ID in the operator file must independently resolve to those same source rows.
  const {rows} = await sql.query<{idx:number; current_url:string; history_url:string}>(
    `SELECT w.idx,o.payload->>'sourceUrl' AS current_url,h.source_url AS history_url
     FROM jsonb_to_recordset($1::jsonb) w(idx int,key text,rev text,evidence text)
     JOIN acq_sources s ON s.source_system='sheets' AND (s.source_key,s.current_revision)=(w.key,w.rev)
     JOIN acq_observations o ON (o.source_system,o.source_key,o.revision)=(s.source_system,s.source_key,s.current_revision)
     JOIN acq_sheet_history h ON h.evidence_id=w.evidence
     JOIN acq_sheet_history_links l ON (l.evidence_id,l.source_system,l.source_key)=(h.evidence_id,s.source_system,s.source_key)
     WHERE o.payload->>'recordKind' IN ('lead','unresolved') AND EXISTS
       (SELECT 1 FROM acq_depot_archive_members m WHERE (m.evidence_id,m.source_system,m.source_key)=(h.evidence_id,s.source_system,s.source_key))
     FOR SHARE OF s,h,l`,
    [JSON.stringify(links.map((r,idx) => ({idx,key:r.sourceKey,rev:r.revision,evidence:r.archiveEvidenceId})))]);
  if (rows.length !== links.length || rows.some(row => {
    const ref = links[row.idx];
    return !ref.archiveCell || !sameRow(row.current_url, ref.sourceCell, true) || !sameRow(row.history_url, ref.archiveCell) ||
      worksheetCell(ref.sourceCell)?.sheet !== ref.sourceKey.split(":").slice(0,2).join(":");
  })) throw stale();
}

async function verifyAndStage(sql: Sql, commands: EnrollmentCommand[]) {
  const observations = commands.filter((cmd): cmd is Observe => cmd.action === "observeLinks");
  await validateBindings(sql, observations.flatMap(cmd => cmd.records));
  const counts = {worksheets:0, ordinaryLinks:0, nativeLinks:0};
  const checks: Array<{id:string; key:string; revision:string; locator:string; cell:string; archive?:string;
    evidence?:string; origin:string; worksheet:string|null}> = [];
  for (const cmd of commands) {
    if (cmd.action === "setWorksheetPolicy") {
      if ((await setWorksheetPolicy(sql, cmd)).held) throw held();
      counts.worksheets++;
      continue;
    }
    const result = await observeDocumentLinks(sql, cmd);
    if (result.held || result.observed !== cmd.records.length) throw held();
    for (const [index, ref] of cmd.records.entries()) {
      checks.push({id: result.ids[index]!, key: ref.sourceKey, revision: ref.revision, locator: ref.locator,
        cell: ref.sourceCell, archive: ref.archiveCell, evidence: ref.archiveEvidenceId,
        origin: ref.origin ?? (ref.archiveCell ? "archive" : "source"), worksheet: ref.nativeWorksheet ?? null});
    }
    if (cmd.nativePolicy) counts.nativeLinks += result.observed;
    else counts.ordinaryLinks += result.observed;
  }
  // A preexisting native grant retains its standing basis. Explicit document grants,
  // sharing rights, written consent and holds are never converted by this enrollment.
  const {rows:[verified]} = await sql.query<{n:number}>(`SELECT count(DISTINCT doc.id)::int AS n FROM
    jsonb_to_recordset($1::jsonb) AS w(id uuid,key text,revision text,locator text,cell text,archive text,evidence text,origin text,worksheet text)
    JOIN acq_current_depot_documents doc ON doc.id=w.id AND doc.source_system='sheets'
      AND (doc.source_key,doc.source_revision,doc.locator,doc.source_cell,doc.origin)=(w.key,w.revision,w.locator,w.cell,w.origin)
      AND (doc.archive_cell,doc.archive_evidence_id,doc.native_worksheet) IS NOT DISTINCT FROM (w.archive,w.evidence,w.worksheet)
    LEFT JOIN acq_depot_worksheet_policies p ON p.worksheet=w.worksheet
    WHERE doc.registered AND doc.status<>'revoked' AND doc.blocked_sha256 IS NULL AND doc.written_consent_sha256 IS NULL
      AND NOT (doc.allow_page_images OR doc.allow_project OR doc.allow_shared_property)
      AND (w.worksheet IS NULL AND NOT doc.native_policy AND doc.access_mode='public-source' AND doc.rights_basis='Public source screening only'
        OR w.worksheet IS NOT NULL AND p.active AND doc.native_policy AND doc.access_mode='registered' AND doc.rights_basis=p.rights_basis)`,
    [JSON.stringify(checks)]);
  if (verified?.n !== checks.length) throw held();
  return {counts, ids: checks.map(row => row.id)};
}

export async function runEnrollment(sql: Sql, actor: string, plan: {
  action: "preview" | "apply"; release: string; digest: string; commands: EnrollmentCommand[];
}) {
  await sql.exec("BEGIN");
  try {
    await sql.query("SELECT pg_advisory_xact_lock(hashtext($1))", [completedEnrollment]);
    const before = await findReceipt(sql, actor, plan.release);
    if (before?.operation === completedEnrollment) {
      await sql.exec("COMMIT");
      return {...await enrollmentStatus(sql, actor, plan.release), replayed:true};
    }
    const inputHash = operatorDigest(plan.commands);
    if (plan.action === "apply" && (before?.operation !== preview || before.request_hash !== plan.digest || before.result.inputHash !== inputHash))
      throw new InputError("Preview this file on the current release before applying it.", 409);
    await sql.query("SELECT pg_advisory_xact_lock(hashtext('acquisition-source-bindings'))");
    if (plan.action === "preview") await sql.exec("SAVEPOINT enrollment_preview");
    const {counts, ids} = await verifyAndStage(sql, plan.commands);
    if (plan.action === "preview") await sql.exec("ROLLBACK TO SAVEPOINT enrollment_preview");
    const isPreview = plan.action === "preview";
    const result = {release:plan.release, inputHash, counts, ...(isPreview ? {} : {ids})};
    await sql.query(`INSERT INTO acq_receipts(actor,operation,request_key,request_hash,result) VALUES($1,$2,$3,$4,$5::jsonb)
      ON CONFLICT(actor,operation,request_key) DO UPDATE SET request_hash=excluded.request_hash,result=excluded.result,created_at=now()`,
      [actor,isPreview ? preview : completedEnrollment,isPreview ? plan.release : semanticEnrollmentDigest,plan.digest,JSON.stringify(result)]);
    await sql.exec("COMMIT");
  } catch (error) {
    await sql.exec("ROLLBACK");
    throw error;
  }
  return {...await enrollmentStatus(sql, actor, plan.release), replayed:false};
}
