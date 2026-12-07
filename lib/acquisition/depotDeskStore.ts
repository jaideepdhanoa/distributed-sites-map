import {createHash} from "node:crypto";
import type {Sql} from "../actions/db";
import {InputError} from "../actions/text";
import {claimDeskCheck,deskReaderEmails,editionCurrent,enrollDeskEditions,enrollDeskOwner,finishDeskCheck,inspectDeskChecks,ownerCurrent} from "./depotDeskChecks";
import {deskIntake} from "./depotDeskIntake";
import {researchSourceUrl} from "./propertyResearch";
import {publicDeskSource} from "./depotDeskTypes";
import type {DeskAssessment,DeskAssessmentView,DeskBinding,DeskCommand} from "./depotDeskTypes";

const digest=(input:unknown)=>createHash("sha256").update(JSON.stringify(input)).digest("hex");
const conflict=()=>new InputError("The referral, evidence, or previous assessment changed. Resolve this version again.",409);
const bindingJoin=`JOIN acq_sources s ON s.site_id=p.id
  JOIN acq_observations o ON (o.source_system,o.source_key,o.revision)=(s.source_system,s.source_key,s.current_revision)`;
const currentSource=`o.payload->>'recordKind' IN ('lead','unresolved')`;
const latest=`LEFT JOIN LATERAL (SELECT a.* FROM acq_depot_desk_assessments a
  WHERE (a.site_id,a.site_version,a.source_system,a.source_key,a.source_revision,a.source_epoch)=
    (p.id,p.version,s.source_system,s.source_key,s.current_revision,s.photo_binding_epoch)
  ORDER BY a.id DESC LIMIT 1) a ON true`;
type Bound={siteVersion:number;sourceEpoch:string;recordHash:string|null};
const installed=async(sql:Sql)=>(await sql.query<{ready:boolean}>("SELECT to_regclass('acq_depot_desk_assessments') IS NOT NULL AS ready")).rows[0].ready;

async function resolve(sql:Sql,b:DeskBinding,lock:boolean) {
  const {rows:[row]}=await sql.query<Bound>(`SELECT p.version AS "siteVersion",s.photo_binding_epoch::text AS "sourceEpoch",
    a.record_hash AS "recordHash" FROM acq_sites p ${bindingJoin} ${latest}
    WHERE p.id=$1 AND s.source_system=$2 AND s.source_key=$3 AND s.current_revision=$4 AND ${currentSource}
    ${lock?"FOR SHARE OF p,s":""}`,[b.siteId,b.sourceSystem,b.sourceKey,b.revision]);
  return row;
}

export async function runDeskCommand(sql:Sql,c:DeskCommand) {
  if(!await installed(sql)) throw new InputError("Desk research storage is awaiting installation.",503);
  await sql.exec("BEGIN");
  try {
    const reports=[];
    if(c.action==="claimDeskCheck") {
      reports.push(...await claimDeskCheck(sql));
    } else if(c.action==="finishDeskCheck") {
      reports.push(...await finishDeskCheck(sql,c));
    } else if(c.action==="deskReader") {
      const age=Date.now()-Date.parse(c.checkedAt);
      if(age< -30_000 || age>600_000) throw conflict();
      const {rows}=await sql.query(`INSERT INTO acq_depot_desk_readers AS existing(resource_hash,reader_hash,permission_snapshot_hash,checked_at,allowed)
        VALUES($1,$2,$3,$4,$5) ON CONFLICT(resource_hash,reader_hash) DO UPDATE SET permission_snapshot_hash=excluded.permission_snapshot_hash,
          checked_at=excluded.checked_at,allowed=excluded.allowed WHERE existing.checked_at < excluded.checked_at OR
          (existing.checked_at=excluded.checked_at AND existing.allowed=excluded.allowed AND existing.permission_snapshot_hash=excluded.permission_snapshot_hash) RETURNING 1`,
        [c.resourceHash,digest(c.reader),c.permissionSnapshotHash,c.checkedAt,c.allowed]);
      if(!rows.length) throw conflict();
      await enrollDeskOwner(sql,c,digest(c.reader));
      reports.push({recorded:1});
    } else if(c.action==="inspectDesk") {
      for(const [idx,b] of c.sources.entries()) {
        const binding=await resolve(sql,b,false);
        if(!binding) {reports.push({idx,current:false});continue;}
        const views=await readDeskAssessments(sql,b.siteId,c.reader,b);
        const checks=await inspectDeskChecks(sql,b,digest(c.reader));
        reports.push({idx,current:true,checks,views:views.map(v=>({kind:v.kind,withheld:v.withheld,hasNote:!!v.note,hasQuestion:!!v.question,hasLayout:!!v.layout,citations:v.citations.length}))});
      }
    } else if(c.action==="resolveDesk") {
      for(const [idx,s] of c.sources.entries()) reports.push({idx,...await resolve(sql,s,false)});
    } else {
      // Stable order permits overlapping batches to serialize without deadlocks.
      const ordered=c.changes.map((row,idx)=>({row,idx})).sort((a,b)=>a.row.siteId.localeCompare(b.row.siteId) || a.row.sourceKey.localeCompare(b.row.sourceKey));
      for(const {idx,row} of ordered) {
        await sql.query("SELECT pg_advisory_xact_lock(hashtext($1))",["depot-desk:"+row.siteId]);
        const bound=await resolve(sql,row,true);
        if(!bound || bound.siteVersion!==row.siteVersion || bound.sourceEpoch!==row.sourceEpoch) throw conflict();
        const hash=digest(row.assessment);
        if(hash===bound.recordHash) {reports.push({idx,hash,replayed:true});continue;}
        if(bound.recordHash!==row.expectedHash || (!row.assessment && !bound.recordHash)) throw conflict();
        const docs=[...(row.assessment?.independent?.documents??[]),...(row.assessment?.privateWorkOrder?.documents??[])];
        if(docs.length) {
          const {rows}=await sql.query<{id:string;locator:string;origin:string}>(`SELECT d.id,d.locator,d.origin FROM acq_current_depot_documents d
            WHERE d.site_id=$1 AND d.source_system=$2 AND d.source_key=$3 AND d.source_revision=$4
            AND d.id=ANY($5::uuid[]) AND d.registered AND d.status<>'revoked' AND d.rights_basis IS NOT NULL`,
            [row.siteId,row.sourceSystem,row.sourceKey,row.revision,docs.map(d=>d.jobId)]);
          if(rows.length!==new Set(docs.map(d=>d.jobId)).size) throw conflict();
          const independentIds=new Set(row.assessment?.independent?.documents.map(d=>d.jobId));
          if(rows.some(d=>independentIds.has(d.id) && (d.origin!=="publisher" || !publicDeskSource(d.locator)))) throw conflict();
          for(const layer of [row.assessment?.independent,row.assessment?.privateWorkOrder]) {
            const layout=layer?.layout;
            if(!layout) continue;
            const binding=layer.documents.find(d=>d.jobId===layout.jobId);
            const {rows:matched}=await sql.query(`SELECT 1 FROM acq_current_depot_documents d
              JOIN acq_depot_document_results r ON (r.document_id,r.id)=(d.id,d.active_result)
              WHERE d.id=$1 AND r.id=$2 AND r.sha256=$3 AND d.status='extracted' AND d.due_at>now()
                AND d.blocked_sha256 IS NULL AND NOT EXISTS(SELECT FROM acq_depot_document_rights_holds h
                  WHERE h.sha256=r.sha256 AND d.written_consent_sha256 IS DISTINCT FROM r.sha256)
                AND EXISTS(SELECT FROM jsonb_array_elements(r.pages) page WHERE page->>'page'=$4 AND page->>'match'='matched')`,
              [layout.jobId,layout.resultId,binding?.sha256,String(layout.page)]);
            if(!matched.length) throw conflict();
          }
        }
        const {rows:[saved]}=await sql.query<{id:string}>(`INSERT INTO acq_depot_desk_assessments(site_id,site_version,source_system,source_key,source_revision,source_epoch,record_hash,assessment)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb) RETURNING id::text`,[row.siteId,row.siteVersion,row.sourceSystem,row.sourceKey,row.revision,row.sourceEpoch,hash,
            row.assessment?JSON.stringify(row.assessment):null]);
        if(row.assessment?.independent) await enrollDeskEditions(sql,saved.id,hash,row.assessment.independent);
        reports.push({idx,hash,replayed:false});
      }
    }
    await sql.exec("COMMIT");
    return {records:reports};
  } catch(e) {await sql.exec("ROLLBACK");throw e;}
}

// Called only inside a full private-source read on this native site. Project and
// distributed-site readers never project these notes through property identity.
export async function readDeskAssessments(sql:Sql,siteId:string,reader:string,binding?:DeskBinding):Promise<DeskAssessmentView[]> {
  if(!await installed(sql)) return [];
  type Layer={assessment:NonNullable<DeskAssessment["independent"]>|NonNullable<DeskAssessment["privateWorkOrder"]>;
    available:boolean;documents:{label:string;url:string;origin:string;readerGranted:boolean}[]};
  const {rows}=await sql.query<{payload:Parameters<typeof deskIntake>[0];sourceSystem:string;layers:Layer[]}>(`
    SELECT o.payload,s.source_system AS "sourceSystem",COALESCE(permitted.layers,'[]'::jsonb) AS layers
    FROM acq_sites p ${bindingJoin} ${latest}
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object('assessment',part.value,'documents',proof.links,'available',
        proof.n=jsonb_array_length(part.value->'documents') AND (NOT (part.value ? 'layout') OR proof.layout_current) AND ${editionCurrent})
        ORDER BY (part.key='privateWorkOrder') DESC) AS layers
      FROM jsonb_each(a.assessment) part
      CROSS JOIN LATERAL (SELECT count(*)::int AS n,bool_or(
          d.id::text=part.value->'layout'->>'jobId' AND r.id::text=part.value->'layout'->>'resultId'
          AND d.status='extracted' AND EXISTS(SELECT FROM jsonb_array_elements(r.pages) page
            WHERE page->>'page'=part.value->'layout'->>'page' AND page->>'match'='matched')) AS layout_current,COALESCE(jsonb_agg(jsonb_build_object('label',d.title,'url',d.locator,'origin',d.origin,'readerGranted',EXISTS(
          SELECT FROM acq_depot_desk_readers g WHERE g.resource_hash=d.locator_hash AND g.reader_hash=$2
            AND ${ownerCurrent}))),'[]'::jsonb) AS links
        FROM jsonb_array_elements(part.value->'documents') item
        JOIN acq_current_depot_documents d ON d.id=(item->>'jobId')::uuid AND d.site_id=p.id
          AND (d.source_system,d.source_key,d.source_revision)=(s.source_system,s.source_key,s.current_revision)
        JOIN acq_depot_document_results r ON (r.document_id,r.id)=(d.id,d.active_result) AND r.sha256=item->>'sha256'
        WHERE d.registered AND d.rights_basis IS NOT NULL AND d.blocked_sha256 IS NULL AND d.status IN ('extracted','needs_review')
          AND d.due_at>now() AND NOT EXISTS(SELECT FROM acq_depot_document_rights_holds h WHERE h.sha256=r.sha256 AND d.written_consent_sha256 IS DISTINCT FROM r.sha256)) proof
      WHERE part.key='independent' OR (part.key='privateWorkOrder' AND EXISTS(SELECT FROM acq_depot_desk_readers g
        WHERE g.resource_hash=part.value->>'resourceHash' AND g.reader_hash=$2 AND ${ownerCurrent}))
    ) permitted ON true
    WHERE p.id=$1 AND ${currentSource} AND s.source_system IN ('sheets','asana')
      AND ($3::text IS NULL OR (s.source_system,s.source_key,s.current_revision)=($3,$4,$5))
    ORDER BY s.source_system,s.source_key`,[siteId,digest(reader),binding?.sourceSystem??null,binding?.sourceKey??null,binding?.revision??null,deskReaderEmails()[digest(reader)]??null]);
  return rows.flatMap(({payload,sourceSystem,layers})=>{
    const intake=deskIntake(payload,sourceSystem);
    const available=layers.filter(v=>v.available && v.documents.every(d=>
      d.origin==="publisher" && publicDeskSource(d.url) || ("resourceHash" in v.assessment && d.readerGranted)));
    if(!available.length) return intake?[{...intake,withheld:layers.length>0}]:[];
    const url=researchSourceUrl(payload.sourceUrl);
    return available.map(({assessment:a,documents}):DeskAssessmentView=>{
      const cites=[...a.citations,...documents.map(d=>({label:d.label,url:d.url})),...(url?[{label:sourceSystem==="asana"?"Referral task":"Referral worksheet",url}]:[])];
      return {provenance:"resourceHash" in a?"work-order":"independent",kind:a.kind,note:a.note,question:a.question,asOf:a.asOf,withheld:false,...(a.layout?{layout:a.layout}:{}),
        citations:cites.filter((item,i)=>researchSourceUrl(item.url) && cites.findIndex(c=>c.url===item.url)===i)};
    });
  });
}
