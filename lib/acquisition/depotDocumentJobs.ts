import { createHash,randomUUID } from "node:crypto";
import sharp from "sharp";
import { completeDriveGrant } from "./depotDriveGrant";
import {driveViewerRequests} from "./depotAccessRequests";
import type { Sql } from "../actions/db";
import { InputError } from "../actions/text";
import { nativeDriveFile,type DepotExtraction,type DepotJobCommand,type DepotRegistration } from "./depotDocumentInput";
import type { DepotDocumentPage } from "./depotDocuments";
import { depotOfferPrioritySql,depotSourceStageSql } from "./depotOfferPriority";
import { offeredDocumentPremises } from "./depotDocumentPremises";

const digest=(s:string)=>createHash("sha256").update(s).digest("hex");
const restrictedUse="Source restricts use or disclosure without written consent.";
const lockOriginal=(sql:Sql,sha:string)=>sql.query("SELECT pg_advisory_xact_lock(hashtext($1))",["depot-document-rights:"+sha]);
const stale=()=>new InputError("The source revision, permission or work lease changed.",409);
type Page=Omit<DepotDocumentPage,"imageHref"> & {hasImage:boolean};
type Payload=Parameters<typeof offeredDocumentPremises>[0] & {market?:string;sourceUrl?:string};
type Job={id:string;source_revision:string;status:string;rights_basis:string|null;allow_page_images:boolean;
  blocked_sha256:string|null;written_consent_sha256:string|null;lease_token:string|null;locator_hash:string;active_result:string|null;last_complete_token:string|null;last_complete_hash:string|null};

export function worksheetCell(cell:string) {
  const match=/^https:\/\/docs\.google\.com\/spreadsheets\/d\/([A-Za-z0-9_-]+)\/edit#gid=([0-9]+)(?:&range=[A-Z]{1,3}([1-9][0-9]*))?$/.exec(cell);
  return match?{sheet:match[1]+":"+match[2],row:match[3]}:null;
}
async function nativeRights(sql:Sql,r:DepotRegistration,sourceUrl:string,nativePolicy:boolean) {
  if(r.sourceSystem!=="sheets" || r.origin==="publisher" || !nativeDriveFile(r.locator)) return null;
  const native=worksheetCell(sourceUrl),cell=worksheetCell(r.sourceCell);
  const namespace=r.sourceKey.split(":").slice(0,2).join(":");
  if(!native || !cell?.row || cell.sheet!==namespace || native.sheet!==namespace || native.row && cell.row!==native.row) return null;
  if(r.archiveCell) {
    if(!r.archiveEvidenceId) return null;
    const {rows:[h]}=await sql.query<{source_url:string}>("SELECT source_url FROM acq_sheet_history WHERE evidence_id=$1",[r.archiveEvidenceId]);
    const original=h && worksheetCell(h.source_url), archive=worksheetCell(r.archiveCell);
    if(!original?.row || !archive || original.sheet!==archive.sheet || original.row!==archive.row) return null;
  }
  if(r.nativeWorksheet) {
    if(!nativePolicy || r.nativeWorksheet!==namespace) return null;
    await sql.query("INSERT INTO acq_depot_worksheet_policies(worksheet,rights_basis,active) VALUES($1,$2,true) ON CONFLICT DO NOTHING",[namespace,r.rightsBasis]);
  }
  const {rows:[policy]}=await sql.query<{active:boolean;rights_basis:string}>("SELECT active,rights_basis FROM acq_depot_worksheet_policies WHERE worksheet=$1 FOR SHARE",[namespace]);
  if(nativePolicy && !r.nativeWorksheet) return {basis:r.rightsBasis!,worksheet:null};
  return policy?.active?{basis:policy.rights_basis,worksheet:namespace}:null;
}
async function register(sql:Sql,r:DepotRegistration,observe:boolean,nativePolicy:boolean) {
  const {rows:[src]}=await sql.query<{site_id:string;epoch:string;source_url:string}>(`SELECT s.site_id,s.photo_binding_epoch::text AS epoch,o.payload->>'sourceUrl' AS source_url
    FROM acq_sources s JOIN acq_observations o ON (o.source_system,o.source_key,o.revision)=(s.source_system,s.source_key,s.current_revision)
    WHERE s.source_system=$1 AND s.source_key=$2 AND s.current_revision=$3 AND o.payload->>'recordKind' IN ('lead','unresolved') FOR UPDATE OF s`,[r.sourceSystem,r.sourceKey,r.revision]);
  if(!src) return null;
  const revoked=await sql.query("SELECT 1 FROM acq_depot_documents WHERE source_system=$1 AND source_key=$2 AND source_epoch=$3 AND locator_hash=$4 AND status='revoked'",
    [r.sourceSystem,r.sourceKey,src.epoch,digest(r.locator)]);
  if(revoked.rows.length) return null;
  if(r.archiveEvidenceId && !(await sql.query("SELECT 1 FROM acq_depot_archive_members WHERE evidence_id=$1 AND source_system=$2 AND source_key=$3",
    [r.archiveEvidenceId,r.sourceSystem,r.sourceKey])).rows.length) return null;
  const native=observe?await nativeRights(sql,r,src.source_url??"",nativePolicy):null;
  if(nativePolicy && !native) return null;
  if(observe) {
    const {rows:[prior]}=await sql.query<{id:string;blocked:boolean}>(`SELECT id,(blocked_sha256 IS NOT NULL OR rights_basis IS NULL) AS blocked
      FROM acq_current_depot_documents WHERE source_system=$1 AND source_key=$2 AND locator_hash=$3
      AND (blocked_sha256 IS NOT NULL OR registered AND NOT native_policy AND access_mode='registered') ORDER BY blocked DESC LIMIT 1`,
      [r.sourceSystem,r.sourceKey,digest(r.locator)]);
    if(prior) return prior.blocked?null:prior.id;
  }
  const key=[r.sourceSystem,r.sourceKey,r.revision,src.epoch,r.sourceCell,digest(r.locator)];
  const origin=r.origin??(r.archiveCell?"archive":"source");
  const rights=native?.basis??(observe?(r.locator.startsWith("https://")?"Public source screening only":null):r.rightsBasis??null);
  const {rows:[saved]}=await sql.query<{id:string}>(`INSERT INTO acq_depot_documents AS d
    (source_system,source_key,source_revision,source_epoch,source_cell,locator_hash,site_id,locator,title,archive_cell,archive_evidence_id,
      rights_basis,allow_page_images,allow_shared_property,allow_project,registered,status,reason,origin,match_basis,source_date,source_value,access_mode,native_policy,native_worksheet)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,true,$16,$17,$18,$19,$20,$21,$22,$24,$25)
    ON CONFLICT(source_system,source_key,source_revision,source_epoch,source_cell,locator_hash) DO UPDATE SET
      access_mode=excluded.access_mode,native_policy=excluded.native_policy,native_worksheet=excluded.native_worksheet,registered=true,title=excluded.title,archive_cell=excluded.archive_cell,archive_evidence_id=excluded.archive_evidence_id,origin=excluded.origin,
      match_basis=excluded.match_basis,source_date=excluded.source_date,source_value=excluded.source_value,
      rights_basis=excluded.rights_basis,allow_page_images=excluded.allow_page_images,allow_project=excluded.allow_project,allow_shared_property=excluded.allow_shared_property,
      active_result=NULL,last_complete_token=NULL,last_complete_hash=NULL,lease_token=NULL,lease_until=NULL,status=excluded.status,
      reason=excluded.reason,attempts=0,due_at=now(),updated_at=now()
    WHERE (NOT $23::boolean OR $24 AND (d.native_policy AND (d.native_worksheet IS NOT NULL OR excluded.native_worksheet IS NULL) OR d.access_mode='public-source' AND (NOT d.registered OR d.rights_basis='Public source screening only')))
      AND d.status<>'revoked' AND d.blocked_sha256 IS NULL AND d.written_consent_sha256 IS NULL AND (d.native_policy,d.native_worksheet,d.registered,d.access_mode,d.title,d.archive_cell,d.archive_evidence_id,d.origin,d.match_basis,d.source_date,d.source_value,
      d.rights_basis,d.allow_page_images,d.allow_project,d.allow_shared_property) IS DISTINCT FROM
      (excluded.native_policy,excluded.native_worksheet,true,excluded.access_mode,excluded.title,excluded.archive_cell,excluded.archive_evidence_id,excluded.origin,excluded.match_basis,excluded.source_date,excluded.source_value,
       excluded.rights_basis,excluded.allow_page_images,excluded.allow_project,excluded.allow_shared_property)
    RETURNING id`,[...key,src.site_id,r.locator,r.title??r.locator.slice(0,320),r.archiveCell??null,r.archiveEvidenceId??null,
      rights,r.allowPageImages,r.allowSharedProperty,r.allowProject,rights?"queued":"needs_review",rights?null:"Resolve permission to analyze this document.",
      origin,r.matchBasis??null,r.sourceDate??null,r.sourceValue??null,observe && !native?"public-source":"registered",observe,!!native,native?.worksheet??null]);
  if(saved) return saved.id;
  return (await sql.query<{id:string}>(`SELECT id FROM acq_depot_documents WHERE
    (source_system,source_key,source_revision,source_epoch,source_cell,locator_hash)=($1,$2,$3,$4,$5,$6) AND status<>'revoked' AND blocked_sha256 IS NULL`,key)).rows[0]?.id??null;
}
async function claim(sql:Sql,limit:number,queuedOnly:boolean,jobIds?:string[]) {
  const {rows}=await sql.query<{jobId:string;leaseToken:string;sourceSystem:string;sourceKey:string;revision:string;locator:string;
    locatorHash:string;rightsBasis:string;allowPageImages:boolean;sourceCell:string;accessMode:string;payload:Payload}>(`
    WITH candidates AS (
      SELECT d.id FROM acq_depot_documents d JOIN acq_current_depot_documents v ON v.id=d.id
      LEFT JOIN LATERAL (SELECT decision FROM acq_decisions WHERE site_id=d.site_id ORDER BY version DESC LIMIT 1) current_decision ON true
      CROSS JOIN LATERAL (SELECT ${depotSourceStageSql("v.payload")} AS stage) offer
      WHERE d.rights_basis IS NOT NULL AND d.blocked_sha256 IS NULL AND (NOT $2::boolean OR d.status='queued')
        AND ($3::uuid[] IS NULL OR d.id=ANY($3::uuid[])) AND
        (d.status IN ('queued','extracted','unavailable','unsupported','needs_review') AND d.due_at<=now() OR d.status='processing' AND d.lease_until<=now())
        AND (d.registered OR NOT EXISTS (SELECT 1 FROM acq_depot_documents peer WHERE peer.site_id=d.site_id AND peer.source_system=d.source_system
          AND peer.source_key=d.source_key AND peer.source_epoch=d.source_epoch AND peer.registered AND (peer.locator_hash=d.locator_hash OR peer.source_value=d.locator)))
      ORDER BY ${depotOfferPrioritySql("offer.stage","current_decision.decision")},
        (d.status='queued') DESC,(d.registered AND d.origin='publisher') DESC,d.due_at,d.id LIMIT $1 FOR UPDATE OF d SKIP LOCKED
    ), leased AS (
      UPDATE acq_depot_documents d SET status='processing',lease_token=gen_random_uuid(),lease_until=now()+interval '30 minutes',
        attempts=attempts+1,updated_at=now() FROM candidates WHERE candidates.id=d.id RETURNING d.*
    ) SELECT d.id AS "jobId",d.lease_token AS "leaseToken",d.source_system AS "sourceSystem",d.source_key AS "sourceKey",d.source_revision AS revision,
      d.locator,d.locator_hash AS "locatorHash",d.rights_basis AS "rightsBasis",d.allow_page_images AS "allowPageImages",d.source_cell AS "sourceCell",
      d.access_mode AS "accessMode",pin.request_key IS NOT NULL AS "permittedPublisherFile",
      pin.result->'municipalIssuer'->>'originalSha256' AS "permittedMunicipalSha256",CASE WHEN consent.sha256 IS NOT NULL THEN jsonb_build_object(
        'sha256',consent.sha256,'basis',consent.basis,'reference',consent.reference) END AS "writtenConsent",v.payload
      FROM leased d JOIN acq_current_depot_documents v ON v.id=d.id
      LEFT JOIN acq_receipts pin ON pin.actor='depot-source-custodian' AND pin.operation='approved-publisher-file'
        AND pin.request_key=d.id::text AND pin.request_hash=d.locator_hash AND pin.result->>'revision'=d.source_revision
        AND pin.result->>'basis'=d.rights_basis AND d.registered AND d.origin='publisher' AND d.access_mode='registered'
      LEFT JOIN acq_depot_document_written_consent consent ON (consent.document_id,consent.sha256)=(d.id,d.written_consent_sha256)`,[limit,queuedOnly,jobIds??null]);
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
async function holdOriginal(sql:Sql,job:Job,sha:string,token:string,hash:string) {
  await sql.query(`UPDATE acq_depot_documents d SET status='needs_review',reason=$2,blocked_sha256=$1,active_result=NULL,
    allow_page_images=false,allow_shared_property=false,allow_project=false,lease_token=NULL,lease_until=NULL,
    last_complete_token=CASE WHEN d.id=$3 THEN $4::uuid END,last_complete_hash=CASE WHEN d.id=$3 THEN $5::text END,
    updated_at=now() WHERE d.status<>'revoked' AND (d.id=$3 OR d.written_consent_sha256 IS DISTINCT FROM $1
      AND EXISTS(SELECT 1 FROM acq_depot_document_results r WHERE r.id=d.active_result AND r.sha256=$1))`,
    [sha,restrictedUse,job.id,token,hash]);
}
async function consent(sql:Sql,c:Extract<DepotJobCommand,{action:"consent"}>) {
  await lockOriginal(sql,c.sha256);
  const d=await boundJob(sql,c.jobId,c.revision);
  const {rows:[old]}=await sql.query<{basis:string;reference:string}>(
    "SELECT basis,reference FROM acq_depot_document_written_consent WHERE document_id=$1 AND sha256=$2",[d.id,c.sha256]);
  if(d.written_consent_sha256===c.sha256 && !d.blocked_sha256 && old?.basis===c.basis && old?.reference===c.reference) return {consented:1,replayed:true};
  if(d.blocked_sha256!==c.sha256 || old && (old.basis!==c.basis || old.reference!==c.reference)) throw stale();
  await sql.query(`INSERT INTO acq_depot_document_written_consent(document_id,sha256,basis,reference)
    VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`,[d.id,c.sha256,c.basis,c.reference]);
  await sql.query(`UPDATE acq_depot_documents SET written_consent_sha256=$2,blocked_sha256=NULL,status='queued',reason=NULL,
    allow_page_images=false,allow_project=false,allow_shared_property=false,active_result=NULL,attempts=0,due_at=now(),
    last_complete_hash=NULL,last_complete_token=NULL,lease_token=NULL,lease_until=NULL,updated_at=now() WHERE id=$1`,[d.id,c.sha256]);
  return {consented:1,replayed:false};
}
async function complete(sql:Sql,c:Extract<DepotJobCommand,{action:"complete"}>) {
  if(c.result.sha256) await lockOriginal(sql,c.result.sha256);
  const job=await boundJob(sql,c.jobId,c.revision);
  if(job.locator_hash!==c.locatorHash) throw stale();
  const hash=digest(JSON.stringify(c.result));
  if(job.last_complete_token===c.leaseToken) {
    if(job.last_complete_hash!==hash) throw stale();
    return {completed:1,replayed:true};
  }
  if(job.status!=="processing" || job.lease_token!==c.leaseToken || c.result.status==="extracted" && job.rights_basis!==c.result.rightsBasis) throw stale();
  if(!(await sql.query("SELECT 1 FROM acq_depot_documents WHERE id=$1 AND lease_until>now()",[job.id])).rows.length) throw stale();
  const sha=c.result.sha256;
  const restricted=c.result.reason===restrictedUse;
  if(restricted && (!sha || c.result.status!=="needs_review" || c.result.pages.length)) throw new InputError("A restricted original requires its digest and an empty evidence set.");
  if(sha) {
    if(restricted) await sql.query("INSERT INTO acq_depot_document_rights_holds(sha256) VALUES($1) ON CONFLICT DO NOTHING",[sha]);
    const held=restricted || job.written_consent_sha256!==sha && (await sql.query("SELECT 1 FROM acq_depot_document_rights_holds WHERE sha256=$1",[sha])).rows.length>0;
    if(held) {
      await holdOriginal(sql,job,sha,c.leaseToken,hash);
      return {completed:1,replayed:false};
    }
  }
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
  await lockOriginal(sql,c.sha256);
  const job=await boundJob(sql,c.jobId,c.revision);
  if(job.blocked_sha256 || !job.active_result || !["extracted","needs_review"].includes(job.status)) throw stale();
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
// The job handler and the source custodian enrollment both call these inside a transaction.
export async function observeDocumentLinks(sql: Sql, command: Extract<DepotJobCommand,{action:"observeLinks"}>) {
  const ids = [];
  for (const record of command.records) ids.push(await register(sql, record, true, command.nativePolicy));
  const observed = ids.filter(Boolean).length;
  return {observed, held: ids.length - observed, ids};
}
export async function setWorksheetPolicy(sql: Sql, c: Extract<DepotJobCommand,{action:"setWorksheetPolicy"}>) {
  const {rows:[o]}=await sql.query<{source_url:string}>(`SELECT o.payload->>'sourceUrl' AS source_url FROM acq_sources s
    JOIN acq_observations o ON (o.source_system,o.source_key,o.revision)=(s.source_system,s.source_key,s.current_revision)
    WHERE s.source_system=$1 AND s.source_key=$2 AND s.current_revision=$3 AND o.payload->>'recordKind' IN ('lead','unresolved') FOR SHARE OF s`,
    [c.sourceSystem,c.sourceKey,c.revision]);
  const row=o && worksheetCell(o.source_url),cell=worksheetCell(c.sourceCell);
  let configured=0;
  if(row?.sheet===c.nativeWorksheet && cell?.sheet===row.sheet && cell.row && (!row.row || row.row===cell.row)
      && c.sourceKey.split(":").slice(0,2).join(":")===row.sheet) {
    await sql.query("INSERT INTO acq_depot_worksheet_policies(worksheet,rights_basis,active) VALUES($1,$2,true) ON CONFLICT DO NOTHING",[row.sheet,c.rightsBasis]);
    configured=(await sql.query("SELECT 1 FROM acq_depot_worksheet_policies WHERE worksheet=$1 AND active FOR SHARE",[row.sheet])).rows.length;
  }
  return {configured,held:1-configured};
}

export async function runDepotDocumentCommand(sql:Sql,c:DepotJobCommand) {
  await sql.exec("BEGIN");
  try {
    let result:object;
    switch(c.action) {
      case "recordDriveViewerRequests": case "readDriveViewerRequests": result=await driveViewerRequests(sql,c);break;
      case "observeLinks": result=await observeDocumentLinks(sql,c);break;
      case "register": {
        const ids=[];
        for(const record of c.records) ids.push(await register(sql,record,false,false));
        result={registered:ids.filter(Boolean).length,held:ids.filter(id=>!id).length,ids};break;
      }
      case "resolve": {
        const {rows}=await sql.query(`SELECT s.source_system AS "sourceSystem",s.source_key AS "sourceKey",s.current_revision AS revision,s.site_id AS "siteId",
          o.payload->>'siteName' AS "siteName",o.payload->>'address' AS address,o.payload->>'market' AS market,
          COALESCE(o.payload->>'sourceUpdatedAt',o.payload->>'observedAt') AS "sourceDate" FROM jsonb_to_recordset($1::jsonb) i("sourceSystem" text,"sourceKey" text)
          JOIN acq_sources s ON (s.source_system,s.source_key)=(i."sourceSystem",i."sourceKey")
          JOIN acq_observations o ON (o.source_system,o.source_key,o.revision)=(s.source_system,s.source_key,s.current_revision)
          WHERE o.payload->>'recordKind' IN ('lead','unresolved')`,[JSON.stringify(c.sources)]);result={sources:rows};break;
      }
      case "sourceProgress": {
        // A custodian must already know the source, revision, cell, and exact locator.
        const {rows}=await sql.query(`SELECT s.idx,d.id AS "jobId",d.site_id AS "siteId",d.status,d.reason,d.attempts,
          d.rights_basis IS NOT NULL AS "hasRightsBasis",d.blocked_sha256 IS NOT NULL AS "rightsHeld",
          (d.registered AND d.source_system='sheets' AND d.origin IN ('source','archive') AND d.access_mode='registered'
            AND d.rights_basis IS NOT NULL AND d.blocked_sha256 IS NULL AND d.status IN ('queued','unavailable','unsupported','needs_review')
            AND NOT (d.allow_page_images OR d.allow_project OR d.allow_shared_property)
            AND NOT EXISTS (SELECT FROM acq_depot_document_results r WHERE r.id=d.active_result AND r.sha256 IS NOT NULL)) AS "eligibleForNamedReader"
          FROM jsonb_to_recordset($1::jsonb) s(idx int,"sourceSystem" text,"sourceKey" text,revision text,"sourceCell" text,"locatorHash" text)
          JOIN acq_current_depot_documents d
            ON (d.source_system,d.source_key,d.source_revision,d.source_cell,d.locator_hash)
              =(s."sourceSystem",s."sourceKey",s.revision,s."sourceCell",s."locatorHash")
          ORDER BY s.idx`,[JSON.stringify(c.sources.map((s,idx)=>({...s,idx})))]);
        result={documents:rows};break;
      }
      case "permitPublisherOriginal": {
        // This records permission for one reviewed, anonymously accessible original.
        // It cannot approve a host, an unverified referral URL, a listing or a folder.
        const {rows:[d]}=await sql.query<{locator:string;rights_basis:string}>(`SELECT d.locator,d.rights_basis FROM acq_depot_documents d
          JOIN acq_current_depot_documents v ON v.id=d.id WHERE d.id=$1 AND d.source_revision=$2 AND d.locator_hash=$3
          AND d.registered AND d.origin='publisher' AND d.access_mode='registered' AND d.match_basis IS NOT NULL
          AND d.source_date IS NOT NULL AND d.rights_basis IS NOT NULL AND d.blocked_sha256 IS NULL FOR UPDATE OF d`,
          [c.jobId,c.revision,c.locatorHash]);
        const u=d && URL.canParse(d.locator)?new URL(d.locator):null;
        const pdfPath=u && !u.search && /\.pdf$/i.test(u.pathname);
        const publication=c.municipalIssuer && URL.canParse(c.municipalIssuer.publicationUrl) ? new URL(c.municipalIssuer.publicationUrl) : null;
        const verifiedIssuer=publication && u && publication.origin===u.origin && publication.pathname!==u.pathname
          && !publication.username && !publication.password;
        const municipalFile=u && (u.hostname.endsWith(".gov") || verifiedIssuer) && /^\/AgendaCenter\/ViewFile\/Item\/[1-9]\d{0,18}$/.test(u.pathname)
          && /^\?fileID=[1-9]\d{0,18}$/.test(u.search);
        if(!d || !u || u.protocol!=="https:" || u.port || u.username || u.password || u.hash || !(pdfPath || municipalFile))
          throw new InputError("A current independently verified direct publisher PDF is required.",409);
        if(c.municipalIssuer && !(municipalFile && verifiedIssuer)) throw new InputError("A separate same-origin municipal publication is required.",409);
        await sql.query(`INSERT INTO acq_receipts(actor,operation,request_key,request_hash,result)
          VALUES('depot-source-custodian','approved-publisher-file',$1,$2,$3)
          ON CONFLICT(actor,operation,request_key) DO UPDATE SET request_hash=excluded.request_hash,result=excluded.result,created_at=now()
            WHERE acq_receipts.request_hash<>excluded.request_hash OR acq_receipts.result<>excluded.result`,
          [c.jobId,c.locatorHash,JSON.stringify({revision:c.revision,basis:d.rights_basis,municipalIssuer:c.municipalIssuer})]);result={permitted:1};break;
      }
      case "retrySources": {
        // A retry consumes a specific failed attempt. Replays after another claim,
        // withdrawal, revision, or successful review cannot reactivate that source.
        const {rows}=await sql.query(`UPDATE acq_depot_documents d SET status='queued',due_at=now(),updated_at=now()
          FROM jsonb_to_recordset($1::jsonb) s("jobId" uuid,revision text,"locatorHash" text,attempts int,status text),
               acq_current_depot_documents v
          WHERE d.id=s."jobId" AND v.id=d.id AND d.source_revision=s.revision AND d.locator_hash=s."locatorHash"
            AND d.attempts=s.attempts AND d.status=s.status AND d.rights_basis IS NOT NULL AND d.blocked_sha256 IS NULL
            AND d.registered AND d.status IN ('unavailable','unsupported','needs_review') RETURNING d.id AS "jobId"`,
          [JSON.stringify(c.sources)]);
        result={queued:rows.length,jobIds:rows.map(r=>r.jobId)};break;
      }
      case "progress": {
        // Exact receipt IDs also identify historical or revoked bindings. Expose only queue metadata.
        const {rows}=await sql.query(`SELECT d.id AS "jobId",d.status,d.attempts,
          d.rights_basis IS NOT NULL AS "hasRightsBasis",d.blocked_sha256 IS NOT NULL AS "rightsHeld",
          EXISTS (SELECT 1 FROM acq_current_depot_documents v WHERE v.id=d.id) AS "currentBinding"
          FROM acq_depot_documents d WHERE d.id=ANY($1::uuid[]) ORDER BY d.id`,[c.jobIds]);
        result={documents:rows};break;
      }
      case "inspect": {
        const {rows}=await sql.query(`SELECT d.id AS "jobId",d.source_revision AS revision,d.status,d.reason,d.origin,d.match_basis AS "matchBasis",d.site_id AS "siteId",
          d.active_result AS "resultId",COALESCE(d.blocked_sha256,r.sha256) AS sha256,d.blocked_sha256 IS NOT NULL AS "rightsHeld",r.page_count AS "pageCount",r.pages FROM acq_current_depot_documents d
          LEFT JOIN acq_depot_document_results r ON r.id=d.active_result AND d.due_at>now()
          WHERE d.id=ANY($1::uuid[]) AND d.rights_basis IS NOT NULL AND d.status IN ('extracted','needs_review')`,[c.jobIds]);result={documents:rows};break;
      }
      case "setWorksheetPolicy": result=await setWorksheetPolicy(sql,c);break;
      case "withdrawWorksheetPolicy": {
        await sql.query(`INSERT INTO acq_depot_worksheet_policies(worksheet,active) VALUES($1,false)
          ON CONFLICT(worksheet) DO UPDATE SET active=false,updated_at=now() WHERE acq_depot_worksheet_policies.active`,[c.nativeWorksheet]);
        const {rows}=await sql.query(`UPDATE acq_depot_documents SET active_result=NULL,rights_basis=NULL,allow_project=false,
          allow_page_images=false,allow_shared_property=false,lease_token=NULL,lease_until=NULL,last_complete_token=NULL,last_complete_hash=NULL,
          status='needs_review',reason=CASE WHEN blocked_sha256 IS NULL THEN 'Worksheet permission was withdrawn.' ELSE reason END,updated_at=now()
          WHERE native_worksheet=$1 AND native_policy AND status<>'revoked' AND rights_basis IS NOT NULL RETURNING id`,[c.nativeWorksheet]);
        result={withdrawn:rows.length};break;
      }
      case "consent": result=await consent(sql,c);break;
      case "claim": result=await claim(sql,c.limit,c.queuedOnly,c.jobIds);break;
      case "completeDriveGrant": result=await completeDriveGrant(sql,c,complete);break;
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
