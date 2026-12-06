import { createHash,randomUUID } from "node:crypto";
import sharp from "sharp";
import type { Sql } from "../actions/db";
import { InputError } from "../actions/text";
import type { DepotExtraction,DepotJobCommand,DepotRegistration } from "./depotDocumentInput";
import type { DepotDocumentPage } from "./depotDocuments";
import { offeredDocumentPremises } from "./depotDocumentPremises";

const digest=(s:string)=>createHash("sha256").update(s).digest("hex");
const stale=()=>new InputError("The source revision, permission or work lease changed.",409);
type Page=Omit<DepotDocumentPage,"imageHref"> & {hasImage:boolean};
type Payload=Parameters<typeof offeredDocumentPremises>[0] & {market?:string;sourceUrl?:string};
type Job={id:string;source_revision:string;status:string;rights_basis:string|null;allow_page_images:boolean;
  lease_token:string|null;locator_hash:string;active_result:string|null;last_complete_token:string|null;last_complete_hash:string|null};

async function register(sql:Sql,r:DepotRegistration,observe:boolean) {
  const {rows:[src]}=await sql.query<{site_id:string;epoch:string}>(`SELECT s.site_id,s.photo_binding_epoch::text AS epoch
    FROM acq_sources s JOIN acq_observations o ON (o.source_system,o.source_key,o.revision)=(s.source_system,s.source_key,s.current_revision)
    WHERE s.source_system=$1 AND s.source_key=$2 AND s.current_revision=$3 AND o.payload->>'recordKind' IN ('lead','unresolved') FOR UPDATE OF s`,[r.sourceSystem,r.sourceKey,r.revision]);
  if(!src) return null;
  const revoked=await sql.query("SELECT 1 FROM acq_depot_documents WHERE source_system=$1 AND source_key=$2 AND source_epoch=$3 AND locator_hash=$4 AND status='revoked'",
    [r.sourceSystem,r.sourceKey,src.epoch,digest(r.locator)]);
  if(revoked.rows.length) return null;
  if(r.archiveEvidenceId && !(await sql.query("SELECT 1 FROM acq_depot_archive_members WHERE evidence_id=$1 AND source_system=$2 AND source_key=$3",
    [r.archiveEvidenceId,r.sourceSystem,r.sourceKey])).rows.length) return null;
  const key=[r.sourceSystem,r.sourceKey,r.revision,src.epoch,r.sourceCell,digest(r.locator)];
  const origin=r.origin??(r.archiveCell?"archive":"source");
  const rights=observe?(r.locator.startsWith("https://")?"Public source screening only":null):r.rightsBasis??null;
  const {rows:[saved]}=await sql.query<{id:string}>(`INSERT INTO acq_depot_documents AS d
    (source_system,source_key,source_revision,source_epoch,source_cell,locator_hash,site_id,locator,title,archive_cell,archive_evidence_id,
      rights_basis,allow_page_images,allow_shared_property,allow_project,registered,status,reason,origin,match_basis,source_date,source_value,access_mode)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,true,$16,$17,$18,$19,$20,$21,$22)
    ON CONFLICT(source_system,source_key,source_revision,source_epoch,source_cell,locator_hash) DO UPDATE SET
      access_mode=excluded.access_mode,registered=true,title=excluded.title,archive_cell=excluded.archive_cell,archive_evidence_id=excluded.archive_evidence_id,origin=excluded.origin,
      match_basis=excluded.match_basis,source_date=excluded.source_date,source_value=excluded.source_value,
      rights_basis=excluded.rights_basis,allow_page_images=excluded.allow_page_images,allow_project=excluded.allow_project,allow_shared_property=excluded.allow_shared_property,
      active_result=NULL,last_complete_token=NULL,last_complete_hash=NULL,lease_token=NULL,lease_until=NULL,status=excluded.status,
      reason=excluded.reason,attempts=0,due_at=now(),updated_at=now()
    WHERE NOT $23::boolean AND d.status<>'revoked' AND (d.registered,d.access_mode,d.title,d.archive_cell,d.archive_evidence_id,d.origin,d.match_basis,d.source_date,d.source_value,
      d.rights_basis,d.allow_page_images,d.allow_project,d.allow_shared_property) IS DISTINCT FROM
      (true,excluded.access_mode,excluded.title,excluded.archive_cell,excluded.archive_evidence_id,excluded.origin,excluded.match_basis,excluded.source_date,excluded.source_value,
       excluded.rights_basis,excluded.allow_page_images,excluded.allow_project,excluded.allow_shared_property)
    RETURNING id`,[...key,src.site_id,r.locator,r.title??r.locator.slice(0,320),r.archiveCell??null,r.archiveEvidenceId??null,
      rights,r.allowPageImages,r.allowSharedProperty,r.allowProject,rights?"queued":"needs_review",rights?null:"Resolve permission to analyze this document.",
      origin,r.matchBasis??null,r.sourceDate??null,r.sourceValue??null,observe?"public-source":"registered",observe]);
  if(saved) return saved.id;
  return (await sql.query<{id:string}>(`SELECT id FROM acq_depot_documents WHERE
    (source_system,source_key,source_revision,source_epoch,source_cell,locator_hash)=($1,$2,$3,$4,$5,$6) AND status<>'revoked'`,key)).rows[0]?.id??null;
}
async function claim(sql:Sql,limit:number) {
  const {rows}=await sql.query<{jobId:string;leaseToken:string;sourceSystem:string;sourceKey:string;revision:string;locator:string;
    locatorHash:string;rightsBasis:string;allowPageImages:boolean;sourceCell:string;accessMode:string;payload:Payload}>(`
    WITH candidates AS (
      SELECT d.id FROM acq_depot_documents d JOIN acq_current_depot_documents v ON v.id=d.id WHERE d.rights_basis IS NOT NULL AND
        (d.status IN ('queued','extracted','unavailable','unsupported','needs_review') AND d.due_at<=now() OR d.status='processing' AND d.lease_until<=now())
        AND (d.registered OR NOT EXISTS (SELECT 1 FROM acq_depot_documents peer WHERE peer.site_id=d.site_id AND peer.source_system=d.source_system
          AND peer.source_key=d.source_key AND peer.source_epoch=d.source_epoch AND peer.registered AND (peer.locator_hash=d.locator_hash OR peer.source_value=d.locator)))
      ORDER BY (lower(v.payload->>'market')='las vegas' AND d.origin='publisher' AND d.registered AND d.status='queued') DESC NULLS LAST,
        (d.status='queued' AND d.registered) DESC,(lower(v.payload->>'market')='las vegas') DESC NULLS LAST,d.due_at,d.id LIMIT $1 FOR UPDATE OF d SKIP LOCKED
    ), leased AS (
      UPDATE acq_depot_documents d SET status='processing',lease_token=gen_random_uuid(),lease_until=now()+interval '30 minutes',
        attempts=attempts+1,updated_at=now() FROM candidates WHERE candidates.id=d.id RETURNING d.*
    ) SELECT d.id AS "jobId",d.lease_token AS "leaseToken",d.source_system AS "sourceSystem",d.source_key AS "sourceKey",d.source_revision AS revision,
      d.locator,d.locator_hash AS "locatorHash",d.rights_basis AS "rightsBasis",d.allow_page_images AS "allowPageImages",d.source_cell AS "sourceCell",
      d.access_mode AS "accessMode",v.payload FROM leased d JOIN acq_current_depot_documents v ON v.id=d.id`,[limit]);
  return {jobs:rows.map(({payload,...j})=>({...j,...(j.accessMode==="asana-task"?{sourceUrl:payload.sourceUrl??null}:{}),siteName:payload.siteName??"",address:payload.address??"",market:payload.market??"",premises:offeredDocumentPremises(payload)}))};
}
async function pagesFor(result:DepotExtraction,permitsImages:boolean) {
  const pages:Page[]=[], images:{page:number;jpeg:Buffer}[]=[];
  for(const {image,...p} of result.pages) {
    if(image) {
      if(p.match!=="matched" || !permitsImages || !result.allowPageImages) throw new InputError("Permission and a premises match are required for page images.");
      const input=Buffer.from(image.data,"base64");
      if(input.length>250000) throw new InputError("The page image exceeds the size limit.",413);
      try {
        const decoder=sharp(input,{limitInputPixels:16000000,failOn:"error"}), meta=await decoder.metadata();
        if(meta.format!==(image.mimeType==="image/jpeg"?"jpeg":"png") || (meta.pages??1)!==1 || (meta.orientation??1)!==1) throw Error();
        images.push({page:p.page,jpeg:await decoder.flatten({background:"#fff"}).jpeg({quality:86}).toBuffer()});
      } catch {throw new InputError("The page preview must be a single JPEG or PNG.");}
    }
    pages.push({...p,regions:p.match==="matched"?p.regions:[],hasImage:!!image});
  }
  return {pages,images};
}
async function boundJob(sql:Sql,id:string,revision:string) {
  const {rows:[job]}=await sql.query<Job>(`SELECT d.* FROM acq_depot_documents d JOIN acq_current_depot_documents v ON v.id=d.id
    WHERE d.id=$1 AND d.source_revision=$2 FOR UPDATE OF d`,[id,revision]);
  if(!job || job.status==="revoked" || !job.rights_basis) throw stale();
  return job;
}
async function complete(sql:Sql,c:Extract<DepotJobCommand,{action:"complete"}>) {
  const job=await boundJob(sql,c.jobId,c.revision);
  if(job.locator_hash!==c.locatorHash) throw stale();
  const hash=digest(JSON.stringify(c.result));
  if(job.last_complete_token===c.leaseToken) {
    if(job.last_complete_hash!==hash) throw stale();
    return {completed:1,replayed:true};
  }
  if(job.status!=="processing" || job.lease_token!==c.leaseToken || c.result.status==="extracted" && job.rights_basis!==c.result.rightsBasis) throw stale();
  if(!(await sql.query("SELECT 1 FROM acq_depot_documents WHERE id=$1 AND lease_until>now()",[job.id])).rows.length) throw stale();
  const prior=job.active_result && (await sql.query<{input_hash:string;review:unknown}>("SELECT input_hash,review FROM acq_depot_document_results WHERE id=$1",[job.active_result])).rows[0];
  let resultId=job.active_result;
  if(!prior || prior.input_hash!==hash) {
    const {pages,images}=await pagesFor(c.result,job.allow_page_images);
    resultId=c.leaseToken;
    await sql.query(`INSERT INTO acq_depot_document_results(id,document_id,result_hash,input_hash,sha256,mime_type,page_count,pages)
      VALUES($1,$2,$3,$3,$4,$5,$6,$7::jsonb)`,[resultId,job.id,hash,c.result.sha256??null,c.result.mimeType??null,c.result.pageCount??null,JSON.stringify(pages)]);
    for(const i of images) await sql.query("INSERT INTO acq_depot_document_images VALUES($1,$2,$3)",[resultId,i.page,i.jpeg]);
  }
  const status=prior && prior.input_hash===hash && prior.review?"extracted":c.result.status;
  await sql.query(`UPDATE acq_depot_documents SET status=$2,reason=$3,active_result=$4,last_complete_token=$5,last_complete_hash=$6,lease_token=NULL,lease_until=NULL,
    attempts=CASE WHEN $2='extracted' THEN 0 ELSE attempts END,due_at=CASE WHEN $2='extracted' THEN now()+interval '1 day'
    WHEN $2 IN ('unsupported','needs_review') OR attempts>=5 THEN now()+interval '30 days'
    ELSE now()+make_interval(mins=>LEAST(1440,5*(1<<LEAST(attempts,8)))) END,updated_at=now() WHERE id=$1`,
    [job.id,status,c.result.reason??null,resultId,c.leaseToken,hash]);
  return {completed:1,replayed:false};
}
async function reviewPages(sql:Sql,c:Extract<DepotJobCommand,{action:"reviewPages"}>) {
  const job=await boundJob(sql,c.jobId,c.revision);
  if(!job.active_result || !["extracted","needs_review"].includes(job.status)) throw stale();
  const hash=digest(JSON.stringify(c));
  const {rows:[r]}=await sql.query<{id:string;pages:Page[];previous_id:string;page_count:number;result_hash:string}>(`SELECT r.* FROM acq_depot_document_results r
    JOIN acq_depot_documents d ON d.active_result=r.id WHERE r.id=$1 AND r.sha256=$2 AND d.due_at>now()`,[job.active_result,c.sha256]);
  if(!r) throw stale();
  if(r.previous_id===c.expectedResultId && r.result_hash===hash) return {resultId:r.id,replayed:true};
  if(r.id!==c.expectedResultId) throw stale();
  for(const p of c.pages) {
    let current=r.pages.find(x=>x.page===p.page);
    if(!current) {
      if(!r.page_count || p.page>r.page_count || !p.width || !p.height) throw new InputError("Choose an existing page and record its dimensions.");
      current={page:p.page,width:p.width,height:p.height,source:"image",match:"unresolved",regions:[],hasImage:false};
      r.pages.push(current);
    }
    current.match="matched";
    current.reviewRationale=p.rationale;
    for(const region of p.regions) {
      const existing=current.regions.find(x=>x.kind===region.kind && x.text===region.text && JSON.stringify(x.box)===JSON.stringify(region.box));
      if(existing) existing.basis="reviewed";else current.regions.push({...region,basis:"reviewed"});
    }
  }
  const id=randomUUID();
  await sql.query(`INSERT INTO acq_depot_document_results(id,document_id,previous_id,result_hash,input_hash,sha256,mime_type,page_count,pages,review)
    SELECT $1,document_id,id,$2,input_hash,sha256,mime_type,page_count,$3::jsonb,$4::jsonb FROM acq_depot_document_results WHERE id=$5`,
    [id,hash,JSON.stringify(r.pages),JSON.stringify({reviewer:c.reviewer,pages:c.pages.map(p=>({page:p.page,rationale:p.rationale}))}),r.id]);
  await sql.query("INSERT INTO acq_depot_document_images SELECT $1,page,jpeg FROM acq_depot_document_images WHERE result_id=$2",[id,r.id]);
  await sql.query("UPDATE acq_depot_documents SET active_result=$2,status='extracted',reason=NULL,updated_at=now() WHERE id=$1",[job.id,id]);
  return {resultId:id,replayed:false};
}
export async function runDepotDocumentCommand(sql:Sql,c:DepotJobCommand) {
  await sql.exec("BEGIN");
  try {
    let result:object;
    switch(c.action) {
      case "observeLinks":
      case "register": {const ids=[]; for(const r of c.records) ids.push(await register(sql,r,c.action==="observeLinks"));
        result={[c.action==="observeLinks"?"observed":"registered"]:ids.filter(Boolean).length,held:ids.filter(id=>!id).length,ids};break;}
      case "resolve": {
        const {rows}=await sql.query(`SELECT s.source_system AS "sourceSystem",s.source_key AS "sourceKey",s.current_revision AS revision,s.site_id AS "siteId",
          o.payload->>'siteName' AS "siteName",o.payload->>'address' AS address,o.payload->>'market' AS market,
          COALESCE(o.payload->>'sourceUpdatedAt',o.payload->>'observedAt') AS "sourceDate" FROM jsonb_to_recordset($1::jsonb) i("sourceSystem" text,"sourceKey" text)
          JOIN acq_sources s ON (s.source_system,s.source_key)=(i."sourceSystem",i."sourceKey")
          JOIN acq_observations o ON (o.source_system,o.source_key,o.revision)=(s.source_system,s.source_key,s.current_revision)
          WHERE o.payload->>'recordKind' IN ('lead','unresolved')`,[JSON.stringify(c.sources)]);result={sources:rows};break;
      }
      case "inspect": {
        const {rows}=await sql.query(`SELECT d.id AS "jobId",d.source_revision AS revision,d.status,d.reason,d.origin,d.match_basis AS "matchBasis",d.site_id AS "siteId",
          d.active_result AS "resultId",r.sha256,r.page_count AS "pageCount",r.pages FROM acq_current_depot_documents d
          LEFT JOIN acq_depot_document_results r ON r.id=d.active_result AND d.due_at>now()
          WHERE d.id=ANY($1::uuid[]) AND d.rights_basis IS NOT NULL AND d.status IN ('extracted','needs_review')`,[c.jobIds]);result={documents:rows};break;
      }
      case "claim": result=await claim(sql,c.limit);break;
      case "complete": result=await complete(sql,c);break;
      case "reviewPages": result=await reviewPages(sql,c);break;
      case "revoke": {
        const r=await sql.query(`UPDATE acq_depot_documents SET status='revoked',rights_basis=NULL,allow_project=false,allow_shared_property=false,
          allow_page_images=false,active_result=NULL,lease_token=NULL,lease_until=NULL,updated_at=now() WHERE id=$1 AND source_revision=$2 RETURNING id`,[c.jobId,c.revision]);
        if(!r.rows.length) throw stale();
        result={revoked:1};break;
      }
    }
    await sql.exec("COMMIT");return result;
  } catch(error) {await sql.exec("ROLLBACK");throw error;}
}
