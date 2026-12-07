import { createHash, randomUUID } from "node:crypto";
import type { Sql } from "../actions/db";
import { InputError } from "../actions/text";
import { decisionBody, importBody, manualBody, validateInput, type SourceInput } from "./serverInput";
import { projectSourceSummary } from "./serverSummary";

import { authorizeProjectDecision, projectKey, type ProjectReview } from "./serverProjectReview";

export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(stableJson).join(",") + "]";
  if (value !== null && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    return "{" + Object.keys(obj).filter(key => obj[key] !== undefined).sort().map(key => JSON.stringify(key) + ":" + stableJson(obj[key])).join(",") + "}";
  }
  return JSON.stringify(value);
}
const hash = (value: unknown) => createHash("sha256").update(stableJson(value)).digest("hex");

export async function withAcquisitionReceipt<T extends object>(sql: Sql, actor: string, operation: string,
  key: string | null, payload: unknown, work: (tx: Sql) => Promise<T>, authorize?: (tx: Sql) => Promise<void>): Promise<T & { replayed: boolean }> {
  if (!key || !/^[A-Za-z0-9._:-]{1,200}$/.test(key)) throw new InputError("Provide a valid Idempotency-Key.");
  const requestHash = hash(payload);
  const scope = [actor, operation, key];
  await sql.exec("BEGIN");
  try {
    await sql.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["acq-receipt:" + JSON.stringify(scope)]);
    if (authorize) await authorize(sql);
    const receipt = (await sql.query<{ request_hash: string; result: T }>(
      "SELECT request_hash,result FROM acq_receipts WHERE actor=$1 AND operation=$2 AND request_key=$3", scope)).rows[0];
    if (receipt && receipt.request_hash !== requestHash) throw new InputError("This save reference belongs to a different request.", 409);
    const result = receipt ? receipt.result : await work(sql);
    if (!receipt) await sql.query(
      "INSERT INTO acq_receipts(actor,operation,request_key,request_hash,result) VALUES($1,$2,$3,$4,$5::jsonb)",
      [...scope, requestHash, JSON.stringify(result)]);
    await sql.exec("COMMIT");
    return { ...result, replayed: Boolean(receipt) };
  } catch (error) {
    await sql.exec("ROLLBACK");
    throw error;
  }
}

async function requireVersion(sql: Sql, siteId: string, expected: number) {
  const { rows } = await sql.query<{ version: number }>("SELECT version FROM acq_sites WHERE id=$1 FOR UPDATE", [siteId]);
  if (!rows.length) throw new InputError("Acquisition property was not found.", 404);
  if (rows[0].version !== expected) throw new InputError("Evidence or a decision changed. Refresh this property before saving.", 409);
}

// Short imports share a transaction lock. This serializes identity binding, including batches
// that mention overlapping properties in different orders; reviewers only lock their own site.
async function lockImport(sql: Sql) {
  await sql.query("SELECT pg_advisory_xact_lock(hashtext('acquisition-source-bindings'))");
}

type ObservationRunner = "queue" | "gmail";

async function appendObservation(sql: Sql, actor: string, record: SourceInput, target?: string, runner?: ObservationRunner) {
  const { sourceSystem, sourceKey, revision, identityKey, ...fields } = record;
  const native = [sourceSystem, sourceKey];
  const existing = (await sql.query<{site_id: string; identity_key: string; current_revision: string | null; current_source_at: Date | null}>(
    `SELECT s.site_id,p.identity_key,s.current_revision,s.current_source_at FROM acq_sources s JOIN acq_sites p ON p.id=s.site_id
     WHERE s.source_system=$1 AND s.source_key=$2`, native)).rows[0];
  const identity = identityKey ? "verified:" + identityKey : "native:" + JSON.stringify(native);
  if (existing && ((target && target !== existing.site_id) || (identityKey && existing.identity_key !== identity))) {
    throw new InputError("The source is already linked to a different identity. Review the source mapping.", 409);
  }
  let siteId = existing?.site_id ?? target;
  if (!siteId) {
    await sql.query("INSERT INTO acq_sites(id,identity_key) VALUES ($1,$2) ON CONFLICT (identity_key) DO NOTHING", [randomUUID(), identity]);
    siteId = (await sql.query<{id:string}>("SELECT id FROM acq_sites WHERE identity_key=$1", [identity])).rows[0].id;
  }
  if (!existing) await sql.query(
    "INSERT INTO acq_sources(source_system,source_key,site_id) VALUES($1,$2,$3)", [...native,siteId]);

  const { observedAt, sourceUpdatedAt, ...content } = fields;
  const contentHash = hash(content);
  const prior = (await sql.query<{content_hash:string}>(
    "SELECT content_hash FROM acq_observations WHERE source_system=$1 AND source_key=$2 AND revision=$3", [...native,revision])).rows[0];
  if (prior) {
    if (prior.content_hash !== contentHash) throw new InputError("A source revision was reused for different evidence.", 409);
    // Sheets revisions identify row content. A later edit can restore content already in history.
    if (runner === "queue" && sourceSystem === "sheets" && existing && sourceUpdatedAt &&
        (!existing.current_source_at || Date.parse(sourceUpdatedAt) > new Date(existing.current_source_at).getTime())) {
      await sql.query("UPDATE acq_sources SET current_revision=$3,current_source_at=$4 WHERE source_system=$1 AND source_key=$2",
        [...native, revision, sourceUpdatedAt]);
      if (existing.current_revision !== revision) {
        await sql.query("UPDATE acq_sites SET version=version+1,updated_at=now() WHERE id=$1", [siteId]);
        return { siteId, changed:true };
      }
    }
    return { siteId, changed:false };
  }
  const sourceTime = sourceUpdatedAt ?? observedAt;
  const updated = await sql.query<{version:number}>(
    "UPDATE acq_sites SET version=version+1,updated_at=now() WHERE id=$1 RETURNING version", [siteId]);
  await sql.query(
    "INSERT INTO acq_observations(source_system,source_key,revision,payload,content_hash,actor,site_version) VALUES($1,$2,$3,$4::jsonb,$5,$6,$7)",
    [...native,revision,JSON.stringify(fields),contentHash,actor,updated.rows[0].version]);
  if (!existing?.current_source_at || new Date(sourceTime).getTime() >= new Date(existing.current_source_at).getTime()) {
    await sql.query("UPDATE acq_sources SET current_revision=$3,current_source_at=$4 WHERE source_system=$1 AND source_key=$2",
      [...native,revision,sourceTime]);
    if (!runner) {
      await projectSourceSummary(sql, siteId, record);
    } else if (runner === "queue" && !existing && sourceSystem === "asana" && record.recordKind === "lead") {
      // The trusted project inbox may announce a new task. Every field visible
      // in this stub comes from the platform itself, never from the submitted text.
      await projectSourceSummary(sql,siteId,{
        sourceSystem,sourceKey,visibility:"workspace",siteName:"Referral " + siteId.slice(0,8).toUpperCase(),
        market:"Pending review",uses:[],facts:{},recordKind:"lead",
      });
    }
    // Observation-only refreshes leave prior grants and explicit withdrawals intact.
  }
  return { siteId, changed:true };
}

export function importAcquisitionRecords(sql: Sql, actor: string, key: string | null, input: unknown, runner?: ObservationRunner) {
  const body = validateInput(importBody, input);
  return withAcquisitionReceipt(sql, actor, "import", key, body, async tx => {
    await lockImport(tx);
    const sites = new Set<string>();
    let imported = 0;
    for (const row of body.records) {
      const result = await appendObservation(tx, actor, row, undefined, runner);
      sites.add(result.siteId);
      if (result.changed) imported++;
    }
    return { imported, unchanged:body.records.length-imported, sites:[...sites] };
  });
}

export function addAcquisitionEvidence(sql: Sql, actor: string, key: string | null, input: unknown) {
  const body = validateInput(manualBody, input);
  return withAcquisitionReceipt(sql, actor, "manual-evidence", key, body, async tx => {
    await lockImport(tx);
    if (body.siteId && body.expectedVersion !== undefined) await requireVersion(tx, body.siteId, body.expectedVersion);
    const { siteId } = await appendObservation(tx, actor, body.record, body.siteId);
    const { rows } = await tx.query<{version:number}>("SELECT version FROM acq_sites WHERE id=$1", [siteId]);
    return { siteId, version:rows[0].version };
  });
}

export function decideAcquisition(sql: Sql, actor: string, key: string | null, input: unknown, project?: ProjectReview | null) {
  const body = validateInput(decisionBody, input);
  return withAcquisitionReceipt(sql, actor, "decision", key, body, async tx => {
    await requireVersion(tx, body.siteId, body.expectedVersion);
    const version = body.expectedVersion + 1;
    const columns = project ? ",project_review_scope" : "";
    const placeholder = project ? ",$9" : "";
    await tx.query(`INSERT INTO acq_decisions(site_id,version,decision,reason,owner,next_step,due_date,actor${columns})
      VALUES($1,$2,$3,$4,$5,$6,$7,$8${placeholder})`, [body.siteId,version,body.decision,body.reason,body.owner??null,body.nextStep??null,body.dueDate??null,actor, ...(project ? [projectKey(project)] : [])]);
    await tx.query("UPDATE acq_sites SET version=$2,updated_at=now() WHERE id=$1", [body.siteId,version]);
    return { siteId:body.siteId, version };
  }, project ? tx => authorizeProjectDecision(tx,body.siteId,project) : undefined);
}

export { listAcquisitionSites } from "./serverRead";
