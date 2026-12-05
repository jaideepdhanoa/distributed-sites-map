import { randomUUID } from "node:crypto";
import type { Sql } from "../actions/db";
import { stamp } from "../actions/text";
import type { AcquisitionSite, AcquisitionSource } from "./serverTypes";
import type { SourceInput } from "./serverInput";
import type { SiteWindow } from "./serverRead";

type Lifecycle = AcquisitionSite["sourceLifecycle"];
const statusGroups: Record<string, Lifecycle> = {
  dropped:"closed", eliminated:"closed", rejected:"closed", withdrawn:"closed", dead:"closed",
  contracted:"advanced", "under contract":"advanced", "in loi":"advanced", loi:"advanced", "lease signed":"advanced",
  "loi pursuit":"advanced", "lease pursuit":"advanced",
  pursue:"active", pursuing:"active", backup:"active", "shortlist backup":"active", shortlisted:"active", active:"active",
  "shortlist pursuit":"active", sourced:"active", "pending clarification":"active",
};

export function reportedStatus(sources: Pick<AcquisitionSource,"facts">[]) {
  for (const row of sources) {
    const entry = Object.entries(row.facts).find(([key, value]) => key.trim().toLowerCase() === "status" && value.trim());
    if (entry) return entry[1].trim();
  }
  return null;
}

export function sourceLifecycle(status: string | null): Lifecycle {
  const key = status?.trim().toLowerCase() ?? "";
  return Object.hasOwn(statusGroups,key) ? statusGroups[key] : "unknown";
}

type SummaryPayload = Pick<AcquisitionSite,"name"|"market"|"address"|"uses"|"recordKind"|"sourceStatus">;

type SummaryInput = Pick<SourceInput,"sourceSystem" | "sourceKey" | "visibility" | "siteName" | "market" | "address" | "uses" | "facts" | "recordKind">;

export async function projectSourceSummary(sql: Sql, siteId: string, row: SummaryInput) {
  if (row.visibility === "workspace" && (row.sourceSystem === "sheets" || row.sourceSystem === "asana")) {
    const rawStatus = reportedStatus([row]);
    const status = rawStatus?.toLowerCase() ?? "";
    return storeApprovedSummary(sql,siteId,row.sourceSystem,row.sourceKey,{
      name:row.siteName, market:row.market, address:row.address ?? null, uses:row.uses, recordKind:row.recordKind,
      sourceStatus:Object.hasOwn(statusGroups,status) ? status : null,
    });

  }
  return storeApprovedSummary(sql,siteId,row.sourceSystem,row.sourceKey,null);
}

// Accept only an audience-safe projection. Callers must authorize the source and
// audience before using this primitive; it does not interpret raw observations.
export async function storeApprovedSummary(sql:Sql, siteId:string, sourceSystem:SourceInput["sourceSystem"], sourceKey:string, summary:SummaryPayload|null) {
  const native = [sourceSystem,sourceKey];
  let changed = false;
  if (summary) {
    const saved = await sql.query(`INSERT INTO acq_source_summaries(source_system,source_key,public_id,site_id,payload,summary_version)
      VALUES($1,$2,$3,$4,$5::jsonb,1) ON CONFLICT(source_system,source_key) DO UPDATE SET
      payload=EXCLUDED.payload, summary_version=acq_source_summaries.summary_version+1, published_at=now()
      WHERE acq_source_summaries.payload<>EXCLUDED.payload RETURNING public_id`, [...native,randomUUID(),siteId,JSON.stringify(summary)]);
    changed = saved.rows.length > 0;
  } else {
    const retracted = await sql.query("DELETE FROM acq_source_summaries WHERE source_system=$1 AND source_key=$2 RETURNING public_id", native);
    changed = retracted.rows.length > 0;
  }
  if (changed) await sql.query(`UPDATE acq_sites SET summary_version=summary_version+1,
    summary_created_at=COALESCE(summary_created_at,now()),summary_updated_at=now() WHERE id=$1`, [siteId]);
}

export async function listAcquisitionSummaries(sql: Sql, window?: SiteWindow): Promise<AcquisitionSite[]> {
  const records = await sql.query<{id:string;version:number;created_at:Date;updated_at:Date;payload:SummaryPayload}>(
    `WITH page AS (
       SELECT p.* FROM acq_sites p WHERE ($1::uuid IS NULL OR p.id>$1) AND ($3::uuid IS NULL OR p.id=$3) AND
         EXISTS (SELECT 1 FROM acq_source_summaries s WHERE s.site_id=p.id) ORDER BY p.id LIMIT $2
     )
     SELECT p.id,p.summary_version AS version,p.summary_created_at AS created_at,p.summary_updated_at AS updated_at,s.payload
     FROM page p JOIN acq_source_summaries s ON s.site_id=p.id
     ORDER BY p.id,s.published_at DESC,s.public_id`, [window?.after ?? null,window?.limit ?? null,window?.siteId ?? null]);
  const byId = new Map<string,AcquisitionSite>();
  for (const row of records.rows) {
    const existing = byId.get(row.id);
    if (existing) {
      existing.uses = [...new Set([...existing.uses,...row.payload.uses])];
      continue;
    }
    byId.set(row.id,{
      ...row.payload, id:row.id, version:row.version, sourceLifecycle:sourceLifecycle(row.payload.sourceStatus),
      createdAt:stamp(row.created_at),updatedAt:stamp(row.updated_at),
      decision:null,reason:null,owner:null,nextStep:null,dueDate:null,sources:[],history:[],
    });
  }
  return [...byId.values()];
}
