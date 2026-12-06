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

export async function readVerifications(sql:Sql,siteId:string,use:ScreeningUse,criterion:string|null,before:string|null,scope:ProjectReview|null) {
  const audience=scope ? projectKey(scope) : "private";
  const args=[siteId,use,criterion,before,audience,...(scope ? [projectUrlPrefix(scope)] : [])];
  const grant=scope ? "CROSS JOIN (SELECT $6::text AS prefix,$5::text AS scope_key) grant_scope" : "";
  const current=await currentVerificationSql(sql,"p","v");
  // Test source eligibility and read findings in the same query snapshot.
  const {rows}=await sql.query<{version:number;entries:VerificationRow[]}>(`SELECT p.version,found.entries FROM acq_sites p ${grant}
    CROSS JOIN LATERAL (SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id',v.id::text,'siteVersion',v.site_version,'currentSource',(${current}),'criterion',v.criterion,'revision',v.revision,'finding',v.payload,'actor',v.recorded_by,
      'at',v.recorded_at,'scope',CASE WHEN v.audience='private' THEN 'private' ELSE 'project' END) ORDER BY v.id DESC),'[]'::jsonb) AS entries
      FROM (SELECT * FROM (SELECT DISTINCT ON (${criterion?"id":"criterion,audience"}) * FROM acq_property_verifications
        WHERE site_id=p.id AND intended_use=$2 AND ($3::text IS NULL OR criterion=$3) AND ($4::bigint IS NULL OR id<$4)
          AND ($5='private' OR audience=$5)
        ORDER BY ${criterion?"id DESC":"criterion,audience,id DESC"}) selected ORDER BY id DESC ${criterion?"LIMIT 31":""}) v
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
  },scope ? tx=>authorizeProjectDecision(tx,c.siteId,scope) : undefined);
}
