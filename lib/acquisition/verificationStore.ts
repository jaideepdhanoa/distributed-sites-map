import type { Sql } from "../actions/db";
import { InputError } from "../actions/text";
import { authorizeProjectDecision, projectKey, projectSitePredicate, projectUrlPrefix, type ProjectReview } from "./serverProjectReview";
import { withAcquisitionReceipt } from "./serverStore";
import type { VerificationCommand, VerificationRow } from "./verification";
import { potentialPhysicalCorrection, surveySchemaReady } from "./surveyRevisions";
import type { ScreeningUse } from "./screening";

// Same predicate for the operative use checklist and physical evidence worker.
// Source revisions supersede findings. Decisions do not change the premises.
export async function currentVerificationSql(sql:Sql, site:"p", verification:"v") {
  const native=`${verification}.site_version >= (SELECT max(o.site_version) FROM acq_sources s JOIN acq_observations o
    ON (o.source_system,o.source_key,o.revision)=(s.source_system,s.source_key,s.current_revision) WHERE s.site_id=${site}.id)`;
  if (!await surveySchemaReady(sql)) return native;
  return `(${native} AND NOT EXISTS (SELECT 1 FROM acq_survey_links l WHERE l.primary_id=${site}.id AND (${potentialPhysicalCorrection("l")})
      AND NOT EXISTS(SELECT 1 FROM acq_survey_safe_links safe WHERE safe.id=l.id))
    AND NOT EXISTS(SELECT 1 FROM acq_survey_reviews r LEFT JOIN acq_survey_withdrawals w ON w.review_id=r.id
      WHERE r.primary_id=${site}.id AND (${potentialPhysicalCorrection("r")}) AND greatest(r.recorded_at,w.recorded_at)>${verification}.recorded_at))`;
}

// Source/version grants and the cited region are tested in the same query snapshot as each read.
async function readableDepotCitation(sql: Sql, citation: string, site: string, project: boolean) {
  const installed = await sql.query<{ ready: boolean }>("SELECT to_regclass('acq_current_depot_documents') IS NOT NULL AS ready");
  if (!installed.rows[0].ready) return "false";
  return `EXISTS (
    SELECT 1 FROM acq_current_depot_documents d
    JOIN acq_depot_document_results r ON (r.document_id,r.id)=(d.id,d.active_result)
    CROSS JOIN LATERAL jsonb_array_elements(r.pages) AS exhibit(data)
    WHERE d.site_id=${site} AND d.id::text=(${citation})->>'documentId' AND r.id::text=(${citation})->>'resultId'
      AND d.status='extracted' AND d.rights_basis IS NOT NULL AND d.due_at>now()
      ${project ? "AND d.allow_project AND d.source_system='asana'" : ""}
      AND (d.registered OR NOT EXISTS (SELECT 1 FROM acq_current_depot_documents other
        WHERE other.registered AND (other.site_id,other.source_system,other.source_key,other.source_revision,other.locator_hash)=
          (d.site_id,d.source_system,d.source_key,d.source_revision,d.locator_hash)))
      AND exhibit.data->>'match'='matched' AND exhibit.data->>'page'=(${citation})->>'page'
      AND (EXISTS (SELECT FROM jsonb_array_elements(exhibit.data->'regions') WITH ORDINALITY AS marked(region,ordinal)
                    WHERE (marked.ordinal-1)::text=(${citation})->>'region')
        OR ((${citation})->'region'='null'::jsonb AND (${citation}) ? 'box' AND d.allow_page_images
          AND exhibit.data->>'hasImage'='true' AND EXISTS (SELECT FROM acq_depot_document_images i
            WHERE i.result_id=r.id AND i.page::text=exhibit.data->>'page')))
  )`;
}

export async function readVerifications(sql:Sql,siteId:string,use:ScreeningUse,criterion:string|null,before:string|null,scope:ProjectReview|null) {
  const audience=scope ? projectKey(scope) : "private";
  const args=[siteId,use,criterion,before,audience,...(scope ? [projectUrlPrefix(scope)] : [])];
  const grant=scope ? "CROSS JOIN (SELECT $6::text AS prefix,$5::text AS scope_key) grant_scope" : "";
  const current=await currentVerificationSql(sql,"p","v");
  const readable = await readableDepotCitation(sql,"v.payload->'depotCitation'","p.id",!!scope);
  // Test source eligibility and read findings in the same query snapshot.
  const {rows}=await sql.query<{version:number;entries:VerificationRow[]}>(`SELECT p.version,found.entries FROM acq_sites p ${grant}
    CROSS JOIN LATERAL (SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id',v.id::text,'siteVersion',v.site_version,'currentSource',(visibility.allowed AND (${current})),'criterion',v.criterion,'revision',v.revision,
      'withheld',NOT visibility.allowed,'finding',CASE WHEN visibility.allowed THEN v.payload ELSE jsonb_build_object(
        'state','open','asOf',to_char(v.recorded_at AT TIME ZONE 'UTC','YYYY-MM-DD'),'note','The cited evidence is unavailable.',
        'source','Source unavailable','sourceUrl',NULL,'method',NULL,'nextSource','Choose a currently accessible source.') END,'actor',v.recorded_by,
      'at',v.recorded_at,'scope',CASE WHEN v.audience='private' THEN 'private' ELSE 'project' END) ORDER BY v.id DESC),'[]'::jsonb) AS entries
      FROM (SELECT * FROM (SELECT DISTINCT ON (${criterion?"id":"criterion,audience"}) * FROM acq_property_verifications
        WHERE site_id=p.id AND intended_use=$2 AND ($3::text IS NULL OR criterion=$3) AND ($4::bigint IS NULL OR id<$4)
          AND ($5='private' OR audience=$5)
        ORDER BY ${criterion?"id DESC":"criterion,audience,id DESC"}) selected ORDER BY id DESC ${criterion?"LIMIT 31":""}) v
      CROSS JOIN LATERAL (SELECT (NOT (v.payload ? 'depotCitation') OR ${readable}) AS allowed) visibility
    ) found WHERE p.id=$1 ${scope?"AND "+projectSitePredicate:""}`,args);
  if(!rows[0]) throw new InputError("Acquisition property was not found.",404);
  const history=rows[0].entries;
  const page=criterion ? history.slice(0,30) : history;
  return {rows:page,siteVersion:rows[0].version,nextCursor:criterion && history.length>page.length ? page.at(-1)!.id : null};
}

export function saveVerification(sql:Sql,actor:string,key:string|null,c:VerificationCommand,scope:ProjectReview|null) {
  const audience=scope ? projectKey(scope) : "private";
  return withAcquisitionReceipt(sql,actor,"property-verification",key,{...c,audience},async tx=>{
    const lock=await tx.query<{version:number}>("SELECT version FROM acq_sites WHERE id=$1 FOR UPDATE",[c.siteId]);
    if(!lock.rows.length) throw new InputError("Acquisition property was not found.",404);
    if(lock.rows[0].version!==c.siteVersion) throw new InputError("Property evidence changed. Reload before recording this finding.",409);
    const keys=[c.siteId,audience,c.use,c.criterion];
    const last=await tx.query<{revision:number}>(`SELECT revision FROM acq_property_verifications WHERE site_id=$1 AND audience=$2
      AND intended_use=$3 AND criterion=$4 ORDER BY revision DESC LIMIT 1`,keys);
    if((last.rows[0]?.revision??0)!==c.expectedRevision) throw new InputError("This check changed. Read its new revision before editing.",409);
    const revision=c.expectedRevision+1;
    const saved=await tx.query<{id:string}>(`INSERT INTO acq_property_verifications(site_id,audience,intended_use,criterion,revision,payload,recorded_by,site_version)
      VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8) RETURNING id::text`,[...keys,revision,JSON.stringify(c.finding),actor,c.siteVersion]);
    return {id:saved.rows[0].id,revision};
  },async tx=>{
    if(scope) await authorizeProjectDecision(tx,c.siteId,scope);
    const citation=c.finding.depotCitation;
    if(!citation) return;
    if(!scope) await tx.query("SELECT id FROM acq_sites WHERE id=$1 FOR UPDATE",[c.siteId]);
    const allowed = await readableDepotCitation(tx,"$1::jsonb","$2::uuid",!!scope);
    if (allowed==="false") throw new InputError("The cited document or page is unavailable.",404);
    // Keep a simultaneous grant or result change from racing this save, including receipt replay.
    await tx.query("SELECT id FROM acq_depot_documents WHERE id=$1 AND site_id=$2 FOR SHARE",[citation.documentId,c.siteId]);
    const {rows} = await tx.query<{allowed:boolean}>(`SELECT ${allowed} AS allowed`,[JSON.stringify(citation),c.siteId]);
    if(!rows[0].allowed) throw new InputError("The cited document or page is unavailable.",404);
  });
}
