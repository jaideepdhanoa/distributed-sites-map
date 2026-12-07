import { createHash } from "node:crypto";
import type { Sql } from "../actions/db";
import { InputError } from "../actions/text";
import { configuredReviewProject, projectKey, projectSiteVersion, type ProjectReview } from "./serverProjectReview";
import { currentSnapshotMeta, readGeneratedOptional } from "../snapshot/read";
import type { PropertyLinkCatalog } from "./propertyLinkCatalog";
import { buildPropertyResearch, type PropertyResearchResult } from "./propertyResearchEngine";
import { emptyPropertyResearch } from "./propertyResearch";
import { resolveResearchProperty } from "./researchIdentity";

type QueueInput = { siteId:string; version:string; processed:string; runId:string|null; attempts:number; survey:string; savedSurvey:string; targetId:string|null; savedTarget:string|null };
type Run = { id:string; placeId:string; members:string[]; snapshotKey:string; checkedAt:Date|string; report:PropertyResearchResult };
export type ResearchRead = {
  memberIds:string[];
  placeId:string;
  distributedSiteId:string|null;
  state:"pending"|"ready"|"retry";
  checkedAt:string|null;
  report:PropertyResearchResult|null;
};

const currentInputs = (sql:Sql, memberIds:string[]) => sql.query<QueueInput>(
  `SELECT site_id AS "siteId",version::text,processed_version::text AS processed,run_id::text AS "runId",attempts,
     COALESCE(s.key,'') AS survey,q.survey_key AS "savedSurvey",t.distributed_site_id AS "targetId",q.target_digest AS "savedTarget"
   FROM acq_property_research_inputs q LEFT JOIN acq_research_survey_state s USING(site_id)
     LEFT JOIN acq_research_current_targets t USING(site_id) WHERE site_id=ANY($1::uuid[]) ORDER BY site_id`,[memberIds]);

// Workbook sync frequently republishes an equivalent snapshot. Only physical
// layer changes, or a changed algorithm, invalidate all research results.
const algorithm = "property-research-v2";
let cachedLayers:{ snapshotId:string; full:string; project:string }|undefined;
function layerKey(projectOnly=false) {
  const config=configuredReviewProject();
  const scope=config ? projectKey(config) : "";

  const snapshotId=currentSnapshotMeta()?.id;
  if (snapshotId && cachedLayers?.snapshotId===snapshotId) return (projectOnly ? cachedLayers.project : cachedLayers.full)+":"+scope;
  const hash=createHash("sha256").update(algorithm);
  for (const layer of ["areas.geojson","grid.geojson"]) hash.update(JSON.stringify(readGeneratedOptional(layer) ?? null));
  const project=hash.copy().digest("hex");
  const full=hash.update(JSON.stringify(readGeneratedOptional("parcels.geojson") ?? null)).digest("hex");
  if (snapshotId) cachedLayers={snapshotId,full,project};
  return (projectOnly ? project : full)+":"+scope;
}

const sameMembers = (left:string[],right:string[]) =>
  left.length===right.length && left.every((id,index)=>id===right[index]);

/** Caller must hold all full-source grants. Project and summary routes never read this cache. */
export async function readPropertyResearch(sql:Sql,siteId:string,catalog:PropertyLinkCatalog): Promise<ResearchRead> {
  if (!(await sql.query("SELECT 1 FROM acq_research_eligible_referrals WHERE site_id=$1",[siteId])).rows.length)
    return {memberIds:[siteId],placeId:siteId,distributedSiteId:null,state:"ready",checkedAt:null,report:emptyPropertyResearch()};
  const place=await resolveResearchProperty(sql,siteId,catalog);
  const members=[...place.memberIds].sort();
  const {rows}=await currentInputs(sql,members);
  const waiting:ResearchRead={memberIds:members,placeId:place.placeId,distributedSiteId:place.distributedSiteId,state:rows.some(row=>row.attempts>0)?"retry":"pending",checkedAt:null,report:null};
  const runId=rows[0]?.runId;
  if (!runId || rows.length!==members.length || rows.some(row=>row.processed!==row.version || row.runId!==runId ||
    row.savedSurvey!==row.survey || row.savedTarget!==targetDigest(row,catalog))) return waiting;
  const {rows:[run]}=await sql.query<Run>(
    `SELECT id::text,place_id AS "placeId",member_ids AS members,snapshot_key AS "snapshotKey",
       checked_at AS "checkedAt",report FROM acq_property_research_runs WHERE id=$1`,[runId]);
  if (!run || run.placeId!==place.placeId || !sameMembers(members,run.members) || run.snapshotKey!==layerKey()) return waiting;
  return {memberIds:members,placeId:place.placeId,distributedSiteId:place.distributedSiteId,state:"ready",checkedAt:new Date(run.checkedAt).toISOString(),report:run.report};
}

// Only the native Asana source revisions and independently permitted materials
// participate in this binding. A private peer correction must not move the
// project's visible timestamp or temporarily hide an unchanged project report.
async function projectBindings(sql:Sql,ids:string[],scope:ProjectReview) {
  const key=projectKey(scope), mapVersion=layerKey(true);
  const {rows}=await sql.query<{id:string;digest:string}>(`SELECT p.id,
    encode(sha256(convert_to(jsonb_build_array($2::text,$3::text,
      (SELECT jsonb_agg(jsonb_build_array(s.source_key,s.current_revision,s.photo_binding_epoch) ORDER BY s.source_key)
        FROM acq_sources s WHERE s.site_id=p.id AND s.source_system='asana'),
      (SELECT max(v.id) FROM acq_property_verifications v WHERE v.site_id=p.id AND v.audience=$2),
      (SELECT jsonb_agg(i.id ORDER BY i.id) FROM acq_property_photos i WHERE i.site_id=p.id AND i.scope_key=$2),
      (SELECT jsonb_agg(jsonb_build_array(l.address_hash,l.state,l.latitude,l.longitude,l.checked_at) ORDER BY l.address_hash)
        FROM acq_location_lookups l WHERE l.site_id=p.id))::text,'UTF8')),'hex') AS digest
    FROM acq_sites p WHERE p.id=ANY($1::uuid[])`,[ids,key,mapVersion]);
  return new Map(rows.map(row=>[row.id,row.digest]));
}

export async function readProjectResearchPacket(sql:Sql,siteId:string,scope:ProjectReview):
  Promise<Pick<ResearchRead,"state"|"checkedAt"|"report">> {
  if (await projectSiteVersion(sql,siteId,scope)===undefined) throw new InputError("Acquisition property was not found.",404);
  const bindings=await projectBindings(sql,[siteId],scope);
  const {rows:[saved]}=await sql.query<{checkedAt:Date|string;categories:PropertyResearchResult["categories"];sourceDocuments:PropertyResearchResult["sourceDocuments"]}>(`
    SELECT r.checked_at AS "checkedAt",r.report->'projectPackets'->$1::text->'categories' AS categories,
        r.report->'projectPackets'->$1::text->'sourceDocuments' AS "sourceDocuments"
    FROM acq_property_research_inputs q JOIN acq_property_research_runs r ON r.id=q.project_run_id
    WHERE q.site_id=$1::uuid AND q.project_input_key=$2 AND r.report->'projectPackets'->$1::text->>'scopeKey'=$3
  `,[siteId,bindings.get(siteId),projectKey(scope)]);
  return saved && Array.isArray(saved.categories) ? {state:"ready",checkedAt:new Date(saved.checkedAt).toISOString(),report:{categories:saved.categories,sourceDocuments:saved.sourceDocuments ?? []}} :
    {state:"pending",checkedAt:null,report:null};
}

function targetDigest(row:QueueInput,catalog:PropertyLinkCatalog) {
  return row.targetId ? catalog.targets.get(row.targetId)?.identityDigest || "unavailable" : null;
}

type Builder = typeof buildPropertyResearch;

/** The caller supplies a dedicated connection. Each complete report commits atomically.
 * An interrupted transaction releases its lock; an interrupted worker cannot strand a lease. */
export async function runPropertyResearchJobs(sql:Sql,catalog:PropertyLinkCatalog,limit=12,build:Builder=buildPropertyResearch) {
  const deadline=Date.now()+50_000;
  const snapshot=layerKey();
  // Native source revisions trigger work transactionally. Equivalent snapshots
  // require no updates; changed mapped geography can be picked up without an import.
  const targets=Object.fromEntries([...catalog.targets].map(([id,target])=>[id,target.identityDigest]));
  await sql.query(`UPDATE acq_property_research_inputs q SET version=q.version+1,due_at=now(),attempts=0
    FROM acq_property_research_runs r WHERE r.id=q.run_id AND q.version=q.processed_version AND
    (r.snapshot_key<>$1 OR q.survey_key<>COALESCE((SELECT key FROM acq_research_survey_state s WHERE s.site_id=q.site_id),'')
     OR q.target_digest IS DISTINCT FROM (SELECT COALESCE($2::jsonb->>t.distributed_site_id,'unavailable')
       FROM acq_research_current_targets t WHERE t.site_id=q.site_id))`,[snapshot,JSON.stringify(targets)]);
  const tally={completed:0,referrals:0,retried:0,busy:0,pending:0,delayed:0,skipped:0};
  const batch=Math.min(40,Math.max(1,Math.trunc(limit)||1));
  for(let i=0;i<batch && Date.now()<deadline;i++){
    await sql.exec("BEGIN ISOLATION LEVEL REPEATABLE READ");
    let selected:QueueInput|undefined;
    try {
      // Different cron invocations can overlap. Use one transaction-scoped
      // worker at a time to ensure different referrals cannot run the same property twice.
      const gate=await sql.query<{acquired:boolean}>("SELECT pg_try_advisory_xact_lock(hashtext('acq-property-research-worker')) AS acquired");
      if (!gate.rows[0].acquired){ await sql.exec("ROLLBACK"); tally.busy++; break; }
      const waiting=await sql.query<QueueInput>(`SELECT site_id AS "siteId",version::text FROM acq_property_research_inputs
        WHERE processed_version<version AND due_at<=now() ORDER BY due_at,site_id LIMIT 1 FOR UPDATE SKIP LOCKED`);
      selected=waiting.rows[0];
      if (!selected){ await sql.exec("COMMIT"); break; }
      if (!(await sql.query("SELECT 1 FROM acq_research_eligible_referrals WHERE site_id=$1",[selected.siteId])).rows.length) {
        // A formerly real referral was reclassified as an example. Keep its native
        // source history, clear its research pointers and never count it as a result.
        await sql.query(`UPDATE acq_property_research_inputs SET processed_version=version,run_id=NULL,
          project_input_key=NULL,project_run_id=NULL,attempts=0 WHERE site_id=$1`,[selected.siteId]);
        await sql.exec("COMMIT");
        tally.skipped++;
        continue;
      }
      const place=await resolveResearchProperty(sql,selected.siteId,catalog);
      const members=[...place.memberIds].sort();
      const {rows}=await currentInputs(sql,members);
      if (!members.includes(selected.siteId) || rows.length!==members.length) throw Error("Incomplete property identity.");
      const inputKey=createHash("sha256").update(JSON.stringify([snapshot,place.placeId,place.distributedSiteId,
        rows.map(row=>[row.siteId,row.version,row.survey,targetDigest(row,catalog)])])).digest("hex");
      const report=await build(sql,members,catalog,place.distributedSiteId);
      // A concurrent request may prime a newer in-memory map snapshot while this
      // transaction is reading. Never publish mixed map inputs under the older hash.
      if (layerKey()!==snapshot) { await sql.exec("ROLLBACK"); break; }
      const result=await sql.query<{id:string}>(`INSERT INTO acq_property_research_runs(place_id,member_ids,input_key,snapshot_key,report)
        VALUES($1,$2::uuid[],$3,$4,$5::jsonb) RETURNING id::text`,[place.placeId,members,inputKey,snapshot,JSON.stringify(report)]);
      const project=configuredReviewProject();
      const packets=(report as {projectPackets?:Record<string,{scopeKey:string}>}).projectPackets;
      const projected=project ? members.filter(id=>packets?.[id]?.scopeKey===projectKey(project)) : [];
      const nativeKeys=project && projected.length ? await projectBindings(sql,projected,project) : new Map<string,string>();
      const bindings=rows.map(row=>({id:row.siteId,survey:row.survey,digest:targetDigest(row,catalog),project_key:nativeKeys.get(row.siteId) ?? null}));
      await sql.query(`UPDATE acq_property_research_inputs q SET processed_version=version,run_id=$2,attempts=0,
        project_run_id=CASE WHEN b.project_key IS NULL THEN NULL WHEN q.project_input_key=b.project_key THEN q.project_run_id ELSE $2::bigint END,
        project_input_key=b.project_key,survey_key=b.survey,target_digest=b.digest
        FROM jsonb_to_recordset($1::jsonb) b(id uuid,survey text,digest text,project_key text)
        WHERE q.site_id=b.id`,[JSON.stringify(bindings),result.rows[0].id]);
      await sql.exec("COMMIT");
      tally.completed++; tally.referrals+=members.length;
    } catch (error) {
      await sql.exec("ROLLBACK");
      if (!selected) throw error;
      // A simultaneous import starts a fresh generation. Never delay it for failure of an old one.
      await sql.query(`UPDATE acq_property_research_inputs SET attempts=attempts+1,
        due_at=now()+make_interval(secs=>LEAST(3600,15*(1<<LEAST(attempts,8))))
        WHERE site_id=$1 AND version=$2 AND processed_version<version`,[selected.siteId,selected.version]);
      tally.retried++;
    }
  }
  const {rows:[queue]}=await sql.query<{pending:number;delayed:number}>(`SELECT
    count(*) FILTER(WHERE due_at<=now())::int AS pending,count(*) FILTER(WHERE due_at>now())::int AS delayed
    FROM acq_property_research_inputs WHERE processed_version<version`);
  return {...tally,...queue};
}
