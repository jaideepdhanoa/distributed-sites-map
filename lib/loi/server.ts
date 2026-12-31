import { createHash } from "node:crypto";
import { audit } from "../actions/audit";
import { createWithReceipt } from "../actions/createReceipt";
import type { Sql } from "../actions/db";
import { canDecide, type ActionRole } from "../actions/roles";
import { InputError } from "../actions/text";
import { canReadFinancials } from "../agent/access";
import { assertEventsWritable } from "../changes/guard";
import { modelVersion } from "../charging/model";
import { assertClean } from "../policy/banned";
import { isProtectedId } from "../protectedSite";
import type { DealProps } from "../types";
import { parseProposal, type Proposal } from "./proposal";
import type { LoiRevision, LoiSave, LoiWorkspace } from "./protocol";

export function loiAccess(role: ActionRole) {
  return canDecide(role) && canReadFinancials(role);
}

export function validLoiSite(site: unknown): site is string {
  return typeof site === "string" && /^PIPE-(LAS|MIA|PHX)-\d{4}$/.test(site) && !isProtectedId(site);
}

export function parseLoiSave(input: unknown): LoiSave {
  const invalid = () => new InputError("Check the proposal, site and revision before saving.");
  if (!input || typeof input !== "object" || Array.isArray(input)) throw invalid();
  const value = input as Record<string, unknown>;
  const { site, expectedRevision, sourceRevision } = value;
  if (!validLoiSite(site) || typeof expectedRevision !== "number" || !Number.isSafeInteger(expectedRevision)
      || expectedRevision < 0 || typeof sourceRevision !== "string" || !/^[a-f0-9]{24}$/.test(sourceRevision)
      || Object.keys(value).some(k => !["site","expectedRevision","sourceRevision","data"].includes(k))) throw invalid();
  let data: Proposal;
  try { data = parseProposal(value.data); } catch { throw invalid(); }
  if(data.options.some(o=>o.sent && (o.sent.revision??Infinity)>expectedRevision))throw invalid();
  // Only check actual text. A numeric value is not a contact number.
  const checkText = (item: unknown): void => {
    if (typeof item === "string") assertClean(item);
    else if (item && typeof item === "object") Object.values(item).forEach(checkText);
  };
  checkText(data);
  return {site, expectedRevision, sourceRevision, data};
}

function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0,24);
}

export type LoiSource = {
  site: string;
  linked: string | null;
  selectedCase: string | null;
  basis: string;
};

/** The server re-resolves the signed-in site. The client cannot choose the case or supply a source snapshot. */
export function loiSource(deal: DealProps): LoiSource {
  const c = deal.charging;
  if (!validLoiSite(deal.deal_id) || deal.kind !== "pipeline" || !c || deal.stage_group === "dropped") {
    throw new InputError("Site unavailable.",404);
  }
  return {
    site:deal.deal_id, linked:deal.universe_id || null, selectedCase:c.selected,
    basis:digest(["loi/1",deal.deal_id,modelVersion,c.sourceRevision,c.selected,c.stale,c.grid,c.utility,
      c.workingLayout,deal.opportunityReview?.primary,deal.opportunityReview?.visitPlan,deal.pendingDrop]),
  };
}

/** Only revision identifiers enter the digest. No activity, contact or financial line is copied to the draft. */
async function fingerprint(sql: Sql, source: LoiSource) {
  const { rows } = await sql.query<{selected: string|null; visit: string|null; evidence: string|null}>(`
    SELECT
    (SELECT case_id::text||':'||revision::text FROM charging_site_case WHERE site_id=$1) AS selected,
    (SELECT a.id::text FROM audit_log a WHERE action='field.visit' AND target_kind='deal' AND target_id=$1
      ORDER BY a.id DESC LIMIT 1) AS visit,
    (SELECT e.id::text FROM events e WHERE site_id IN ($1,$2)
      AND entity_type IN ('site','stage','site_space','pnl_line','data_conflict','nda')
      ORDER BY created_at DESC,e.id DESC LIMIT 1) AS evidence`,[source.site,source.linked]);
  if (rows[0].selected !== source.selectedCase) {
    throw new InputError("The selected charging case changed. Refresh the site and review the draft.",409);
  }
  return digest([source.basis, rows[0].visit, rows[0].evidence]);
}

type Stored = {revision:number; sourceRevision:string; selectedCase:string|null; data:Proposal};

function guard(role: ActionRole, source: LoiSource) {
  if (!loiAccess(role)) throw new InputError("Financial reviewer access required.",403);
  if (!validLoiSite(source.site)) throw new InputError("Site unavailable.",404);
}

/** Mirror the native visit history convention, with no site-stage, activity, agent feed or approval events. */
export async function readLoi(sql: Sql, role: ActionRole, source: LoiSource, revision?: number): Promise<LoiWorkspace> {
  guard(role,source);
  const sourceRevision = await fingerprint(sql,source);
  const {rows} = await sql.query<LoiRevision & {data:Proposal|null}>(`
    SELECT (after_json->>'revision')::integer AS revision, actor_id AS actor, at,
      after_json->>'sourceRevision' AS "sourceRevision", after_json->>'selectedCase' AS "selectedCase",
      CASE WHEN ($2::integer IS NULL AND row_number() OVER (ORDER BY id DESC)=1)
        OR (after_json->>'revision')::integer=$2 THEN after_json->'data' END AS data
    FROM audit_log WHERE target_kind='deal' AND target_id=$1 AND action='loi.draft'
    ORDER BY id DESC`,[source.site,revision ?? null]);
  const record = revision === undefined ? rows[0] : rows.find(row => row.revision === revision);
  if (revision !== undefined && !record) throw new InputError("Draft revision unavailable.",404);
  const history = rows.map(({revision,actor,at,sourceRevision,selectedCase})=>({
    revision,actor,at:new Date(at).toISOString().replace(/Z$/,"+00:00"),sourceRevision,selectedCase,
  }));
  return { site:source.site, canEdit:revision === undefined, sourceRevision, selectedCase:source.selectedCase,
    revision:record?.revision ?? 0, data:record?.data ?? null,
    stale:!!record && record.sourceRevision !== sourceRevision, history };
}

export async function saveLoi(sql: Sql, request: Request, actor: string, role: ActionRole, source: LoiSource, command: LoiSave) {
  guard(role,source);
  if (command.site !== source.site) throw new InputError("Site unavailable.",404);
  if (!request.headers.get("Idempotency-Key")) throw new InputError("A save reference is required.");
  assertEventsWritable();
  const {site,expectedRevision,sourceRevision,data} = command;
  // Persist only the revision number in the replay receipt, never a second copy of private offer terms.
  const saved = await createWithReceipt(sql,request,actor,command,async tx=>{
    // Serialize the first draft and coordinate with the charging and visit writers.
    for (const prefix of ["loi.draft/","charging-case:","field.visit/"]) {
      await tx.query("SELECT pg_advisory_xact_lock(hashtext($1))",[prefix+site]);
    }
    if (await fingerprint(tx,source) !== sourceRevision) {
      throw new InputError("Site evidence changed. Reload and review the assumptions before saving.",409);
    }
    const {rows} = await tx.query<{revision:number}>(`
      SELECT (after_json->>'revision')::integer AS revision FROM audit_log
      WHERE action='loi.draft' AND target_kind='deal' AND target_id=$1 ORDER BY id DESC LIMIT 1`,[site]);
    if ((rows[0]?.revision ?? 0) !== expectedRevision) {
      throw new InputError("A newer proposal was saved. Review it before saving.",409);
    }
    for(const option of data.options){
      if(!option.sent)continue;
      const prior=await readLoi(tx,role,source,option.sent.revision!);
      if(!prior.data?.options.some(old=>old.base.structure===option.base.structure)){
        throw new InputError("Select a saved revision with the matching structure.");
      }
    }
    const after: Stored = {revision:expectedRevision+1,sourceRevision,selectedCase:source.selectedCase,data};
    await audit(tx,{actorId:actor,action:"loi.draft",targetKind:"deal",targetId:site,after});
    return {revision:after.revision};
  });
  const current = await readLoi(sql,role,source);
  if (current.revision !== saved.revision) throw new InputError("A newer proposal is available. Reload it.",409);
  return current;
}
