import { createHash } from "node:crypto";
import { z } from "zod";
import type { Sql } from "../actions/db";
import { InputError } from "../actions/text";
import { validateInput, type SourceInput } from "./serverInput";
import { withAcquisitionReceipt } from "./serverStore";
import { projectSourceSummary, reportedStatus } from "./serverSummary";

const text = (max: number) => z.string().min(1).max(max).refine(s=>!s.includes("\0"));
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const sourceRef = {sourceSystem:z.enum(["sheets","asana","gmail"]),sourceKey:text(500),revision:text(500)};
const sheetLink=z.string().max(2000).regex(/^https:\/\/docs\.google\.com\/spreadsheets\/d\/[a-zA-Z0-9_-]+\/edit#gid=\d+&range=[A-Z]+\d+$/);
const archive = z.strictObject({
  evidenceId:hash,revision:hash,sourceKey:text(500),kind:z.enum(["regional-archive","regional-supplement"]),
  sourceUrl:sheetLink,observedAt:z.iso.datetime({offset:true}),state:z.enum(["unique-address-match","multiple-address-matches","unmatched"]),
  addressMatches:z.array(text(500)).max(32),fields:z.record(text(160),z.string().max(8000).refine(s=>!s.includes("\0")))
    .refine(v=>Object.keys(v).length<=100),
}).superRefine((row,ctx)=>{
  const parts=row.sourceKey.split(":"), url=new URL(row.sourceUrl);
  const basis=createHash("sha256").update(JSON.stringify([row.sourceKey,row.revision,row.sourceUrl])).digest("hex");
  const state=row.addressMatches.length===0?"unmatched":row.addressMatches.length===1?"unique-address-match":"multiple-address-matches";
  if(row.evidenceId!==basis || row.state!==state || parts[0]!==url.pathname.split("/")[3] ||
     !url.hash.startsWith("#gid="+parts[1]+"&") || new Set(row.addressMatches).size!==row.addressMatches.length ||
     row.addressMatches.some(key=>key.split(":")[0]!==parts[0] || key.split(":")[1]===parts[1]))
    ctx.addIssue({code:"custom",message:"Historical association does not match its source."});
});
const cleanSummaryText=(max:number)=>text(max).refine(s=>s===s.trim() &&
  !/[@<>\r\n\t$£€¥]|(?:https?:\/\/|www\.)|(?:\b(?:asking price|landlord|broker contact|listing price)\b)|(?:\b\d{3}[-.\s]\d{3}[-.\s]\d{4}\b)/i.test(s));
const uses=z.enum(["Pit stop","Service center","Off-hail parking","Defleet parking","Distributed charging","Employee parking","Combined use","Other"]);
const operational=z.enum(["active","sourced","pursuing","backup","pursue","pending clarification","shortlist pursuit",
  "shortlist backup","shortlisted","contracted","loi pursuit","lease pursuit","dropped"]);
const projection = z.strictObject({name:cleanSummaryText(400),address:cleanSummaryText(500).nullable().optional(),
  market:cleanSummaryText(120),uses:z.array(uses).max(8),sourceStatus:operational.nullable()});
const grant = z.strictObject({...sourceRef,sourceSystem:z.enum(["asana","sheets"]),summary:projection.nullable()});
const historicBatch=z.strictObject({action:z.literal("archive"),records:z.array(archive).min(1).max(100)});
const grantsBatch=z.strictObject({action:z.literal("summaries"),records:z.array(grant).min(1).max(100)});
const verifyBatch=z.discriminatedUnion("kind",[
  z.strictObject({action:z.literal("verify"),kind:z.literal("sources"),records:z.array(z.strictObject({...sourceRef,current:z.boolean()})).min(1).max(100)}),
  z.strictObject({action:z.literal("verify"),kind:z.literal("archive"),records:z.array(archive).min(1).max(100)}),
  z.strictObject({action:z.literal("verify"),kind:z.literal("summaries"),records:z.array(grant).min(1).max(100)}),
]);

// Each comparison also covers rows with no matches, not just rows with joins.
const verifiedHistory=`SELECT count(*)::int AS n FROM jsonb_array_elements($1::jsonb) x
  JOIN acq_sheet_history e ON e.evidence_id=x->>'evidenceId'
  WHERE e.source_key=x->>'sourceKey' AND e.revision=x->>'revision' AND e.kind=x->>'kind'
    AND e.source_url=x->>'sourceUrl' AND e.fields=x->'fields'
    AND COALESCE((SELECT jsonb_agg(l.source_key ORDER BY l.source_key) FROM acq_sheet_history_links l WHERE l.evidence_id=e.evidence_id),'[]'::jsonb)
      =COALESCE((SELECT jsonb_agg(v ORDER BY v) FROM jsonb_array_elements_text(x->'addressMatches') v),'[]'::jsonb)
    AND NOT EXISTS(SELECT FROM acq_sheet_history_links l WHERE l.evidence_id=e.evidence_id AND l.match<>x->>'state')`;

export function importSheetHistory(sql: Sql, key: string|null, raw:unknown) {
  const data=validateInput(historicBatch,raw);
  return withAcquisitionReceipt(sql,"acquisition-import","sheet-history",key,data,async tx=>{
    const input=[JSON.stringify(data.records)];
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('acquisition-source-bindings'))");
    const inserted=await tx.query(`INSERT INTO acq_sheet_history(evidence_id,source_key,revision,kind,source_url,observed_at,fields)
      SELECT x->>'evidenceId',x->>'sourceKey',x->>'revision',x->>'kind',x->>'sourceUrl',(x->>'observedAt')::timestamptz,x->'fields'
      FROM jsonb_array_elements($1::jsonb) x ON CONFLICT(evidence_id) DO NOTHING RETURNING evidence_id`,input);
    const added=new Set(inserted.rows.map(r=>r.evidence_id));
    const links=data.records.filter(r=>added.has(r.evidenceId)).flatMap(r=>r.addressMatches.map(k=>({id:r.evidenceId,key:k,match:r.state})));
    if(links.length) await tx.query(`INSERT INTO acq_sheet_history_links(evidence_id,source_key,match)
      SELECT x->>'id',x->>'key',x->>'match' FROM jsonb_array_elements($1::jsonb) x`,[JSON.stringify(links)]);
    const check=await tx.query<{n:number}>(verifiedHistory,input);
    if(check.rows[0].n!==data.records.length) throw new InputError("Historical evidence conflicts with previously recorded facts or associations.",409);
    return {inserted:added.size,verified:check.rows[0].n};
  });
}

// Disclosure is approved for this exact source revision. New raw observations
// independently apply their visibility policy and can withdraw an old summary.
export function grantSummaries(sql:Sql,key:string|null,raw:unknown) {
  const data=validateInput(grantsBatch,raw);
  return withAcquisitionReceipt(sql,"acquisition-import","summary-grants",key,data,async tx=>{
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('acquisition-source-bindings'))");
    for(const r of data.records) {
      const q=await tx.query<{site_id:string;payload:SourceInput}>(`SELECT s.site_id,o.payload FROM acq_sources s
        JOIN acq_observations o ON o.source_system=s.source_system AND o.source_key=s.source_key AND o.revision=s.current_revision
        WHERE s.source_system=$1 AND s.source_key=$2 AND s.current_revision=$3 FOR UPDATE OF s`,[r.sourceSystem,r.sourceKey,r.revision]);
      const src=q.rows[0];
      if(!src || src.payload.recordKind!=="lead")throw new InputError("The current source revision could not be matched to a lead.",409);
      const summary=r.summary;
      if(summary && (summary.market!==src.payload.market || (summary.sourceStatus!==null &&
          summary.sourceStatus!==reportedStatus([src.payload])?.trim().toLowerCase()))) {
        throw new InputError("The summary does not match the current source.",409);
      }
      await projectSourceSummary(tx,src.site_id,{...src.payload,...r,visibility:summary?"workspace":"restricted",
        siteName:summary?.name??src.payload.siteName,address:summary?.address??undefined,uses:summary?.uses??[],
        facts:summary?.sourceStatus?{Status:summary.sourceStatus}:{},recordKind:"lead"});
    }
    return {processed:data.records.length};
  });
}

export async function verifyIngest(sql:Sql,raw:unknown) {
  const data=validateInput(verifyBatch,raw);
  const query=data.kind==="archive"?verifiedHistory:data.kind==="sources"?`
    SELECT count(*)::int AS n FROM jsonb_array_elements($1::jsonb) x
    JOIN acq_observations o ON o.source_key=x->>'sourceKey' AND o.source_system=x->>'sourceSystem' AND o.revision=x->>'revision'
    JOIN acq_sources s USING(source_system,source_key) WHERE (s.current_revision=o.revision)=(x->>'current')::boolean`:`
    SELECT count(*)::int AS n FROM jsonb_array_elements($1::jsonb) x
    JOIN acq_sources s ON s.source_key=x->>'sourceKey' AND s.source_system=x->>'sourceSystem' AND s.current_revision=x->>'revision'
    LEFT JOIN acq_source_summaries p USING(source_system,source_key)
    WHERE ((x->'summary'='null'::jsonb AND p.site_id IS NULL) OR
       (p.payload=(jsonb_build_object('recordKind','lead','address',null) || (x->'summary'))))`;
  const out=await sql.query<{n:number}>(query,[JSON.stringify(data.records)]);
  return {requested:data.records.length,verified:out.rows[0].n};
}

export async function ingestCounts(sql:Sql) {
  const r=await sql.query<{counts:Record<string,number>}>(`SELECT jsonb_build_object(
    'sites',(SELECT count(*) FROM acq_sites),'sources',(SELECT count(*) FROM acq_sources),
    'sheets',(SELECT count(*) FROM acq_sources WHERE source_system='sheets'),
    'asana',(SELECT count(*) FROM acq_sources WHERE source_system='asana'),
    'gmail',(SELECT count(*) FROM acq_sources WHERE source_system='gmail'),
    'observations',(SELECT count(*) FROM acq_observations),'decisions',(SELECT count(*) FROM acq_decisions),
    'examples',(SELECT count(*) FROM acq_observations o JOIN acq_sources s USING(source_system,source_key) WHERE o.revision=s.current_revision AND o.payload->>'recordKind'='example'),
    'summaries',(SELECT count(*) FROM acq_source_summaries),'archive',(SELECT count(*) FROM acq_sheet_history),
    'uniqueHistory',(SELECT count(DISTINCT evidence_id) FROM acq_sheet_history_links WHERE match='unique-address-match'),
    'ambiguousHistory',(SELECT count(DISTINCT evidence_id) FROM acq_sheet_history_links WHERE match='multiple-address-matches'),
    'unmatchedHistory',(SELECT count(*) FROM acq_sheet_history e WHERE NOT EXISTS(SELECT FROM acq_sheet_history_links l WHERE l.evidence_id=e.evidence_id))
  ) AS counts`);
  return r.rows[0].counts;
}
