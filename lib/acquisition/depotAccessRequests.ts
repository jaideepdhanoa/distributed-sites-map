import {createHash} from "node:crypto";
import {z} from "zod";
import type {Sql} from "../actions/db";
import {InputError} from "../actions/text";

const label=z.string().trim().min(1).max(500).refine(s=>!s.includes("\0"));
const binding=z.object({sourceKey:label,revision:label,sourceCell:label,locatorHash:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
const iso=z.iso.datetime({offset:true});
const confirmation=binding.extend({
  providerConfirmation:z.literal("Request sent"),role:z.literal("Viewer"),requesterAccount:z.email().max(254),
  observedAt:iso,submittedAt:iso.optional(),
}).refine(r=>!r.submittedAt || Date.parse(r.submittedAt)<=Date.parse(r.observedAt));
export const recordDriveRequests=z.object({action:z.literal("recordDriveViewerRequests"),requests:z.array(confirmation).min(1).max(40)}).strict();
export const readDriveRequests=z.object({action:z.literal("readDriveViewerRequests"),bindings:z.array(binding).min(1).max(40),requesterAccount:z.email().max(254).optional()}).strict();

const operation="depot-drive-viewer-request";
const actor="depot-source-custodian";
const digest=(value:string)=>createHash("sha256").update(value).digest("hex");
type Source={position:number;id:string;locator:string;status:string;retrievedAt:Date|string|null};
type Command=z.infer<typeof recordDriveRequests>|z.infer<typeof readDriveRequests>;

function driveItemId(locator:string) {
  try {
    const u=new URL(locator);
    if(u.protocol!=="https:" || u.username || u.password || u.port || !["drive.google.com","docs.google.com"].includes(u.hostname)) return null;
    const file=/^\/(?:file|document|presentation|drawings|spreadsheets)\/d\/([a-z0-9_-]{8,200})(?:\/|$)/i.exec(u.pathname);
    const folder=u.hostname==="drive.google.com" && /^\/drive\/(?:u\/\d+\/)?folders\/([a-z0-9_-]{8,200})\/?$/i.exec(u.pathname);
    if(file) return file[1];
    if(folder) return folder[1];
    const id=u.searchParams.get("id");
    return ["/open","/uc"].includes(u.pathname) && id && u.searchParams.getAll("id").length===1 && /^[a-z0-9_-]{8,200}$/i.test(id)?id:null;
  } catch {return null;}
}

// Call after authorizing each native document. No account, owner identity, or wider property lookup is exposed.
export async function readDriveViewerRequestDates(sql:Sql,documentIds:string[]):Promise<Map<string,string>> {
  if(!documentIds.length) return new Map();
  const {rows}=await sql.query<{id:string;at:Date|string}>(`SELECT result->>'documentId' AS id,min((result->>'observedAt')::timestamptz) AS at
    FROM acq_receipts JOIN acq_current_depot_documents d ON d.id::text=result->>'documentId'
    WHERE actor=$1 AND operation=$2 AND d.id=ANY($3::uuid[]) AND d.status<>'revoked' AND d.rights_basis IS NOT NULL
      AND d.blocked_sha256 IS NULL GROUP BY result->>'documentId'`,
    [actor,operation,documentIds]);
  return new Map(rows.map(r=>[r.id,new Date(r.at).toISOString()]));
}

export async function driveViewerRequests(sql:Sql,cmd:Command) {
  const requested=cmd.action==="recordDriveViewerRequests"?cmd.requests:cmd.bindings;
  const keys=requested.map(({sourceKey,revision,sourceCell,locatorHash},position)=>({sourceKey,revision,sourceCell,locatorHash,position}));
  const {rows}=await sql.query<Source>(`SELECT k.position,d.id,d.locator,d.status,
      CASE WHEN r.sha256 IS NOT NULL AND d.status IN ('extracted','needs_review') AND d.due_at>now() THEN
        (SELECT max(base.finished_at) FROM acq_depot_document_results base WHERE base.document_id=d.id AND base.sha256=r.sha256 AND base.review IS NULL) END AS "retrievedAt"
    FROM jsonb_to_recordset($1::jsonb) k(position int,"sourceKey" text,revision text,"sourceCell" text,"locatorHash" text)
    JOIN acq_current_depot_documents v ON v.source_system='sheets' AND (v.source_key,v.source_revision,v.source_cell,v.locator_hash)=
      (k."sourceKey",k.revision,k."sourceCell",k."locatorHash")
    JOIN acq_depot_documents d ON d.id=v.id JOIN acq_sources s ON s.source_system=v.source_system AND s.source_key=v.source_key
    LEFT JOIN acq_depot_document_results r ON (r.document_id,r.id)=(d.id,d.active_result)
    WHERE d.registered AND d.status<>'revoked' AND d.rights_basis IS NOT NULL AND d.blocked_sha256 IS NULL
    ORDER BY d.id${cmd.action==="recordDriveViewerRequests"?" FOR SHARE OF d,s":""}`,[JSON.stringify(keys)]);
  const byPosition=new Map(rows.filter(r=>driveItemId(r.locator)).map(r=>[r.position,r]));
  let inserted=0;
  if(cmd.action==="recordDriveViewerRequests") {
    if(byPosition.size!==requested.length) throw new InputError("A Drive reference or its source permission changed. Refresh the current source.",409);
    const records=cmd.requests.map((req,i)=>{
      const documentId=byPosition.get(i)!.id;
      const requesterHash=digest(req.requesterAccount.trim().toLowerCase());
      const result={documentId,provider:"drive",role:req.role,providerConfirmation:req.providerConfirmation,
        observedAt:new Date(req.observedAt).toISOString(),...(req.submittedAt?{submittedAt:new Date(req.submittedAt).toISOString()}:{}),
        sourceRevision:req.revision,locatorHash:req.locatorHash,fileHash:digest(driveItemId(byPosition.get(i)!.locator)!),requesterHash};
      return {key:documentId+":"+requesterHash,hash:digest(JSON.stringify(result)),result};
    });
    const saved=await sql.query(`INSERT INTO acq_receipts(actor,operation,request_key,request_hash,result)
      SELECT $1,$2,k.key,k.hash,k.result FROM jsonb_to_recordset($3::jsonb) k(key text,hash text,result jsonb) ORDER BY k.key
      ON CONFLICT(actor,operation,request_key) DO NOTHING RETURNING request_key`,[actor,operation,JSON.stringify(records)]);
    inserted=saved.rows.length;
  }
  const dates=await readDriveViewerRequestDates(sql,[...byPosition.values()].map(v=>v.id));
  // Only the custodian can recognize an existing request for the same reader and provider file across locator aliases or revisions.
  const prior=new Map<string,string>();
  if(cmd.action==="readDriveViewerRequests" && cmd.requesterAccount && byPosition.size) {
    const hashes=[...byPosition.values()].map(r=>digest(driveItemId(r.locator)!));
    const found=await sql.query<{file_hash:string;at:Date|string}>(`SELECT result->>'fileHash' AS file_hash,min((result->>'observedAt')::timestamptz) AS at
      FROM acq_receipts WHERE actor=$1 AND operation=$2 AND result->>'requesterHash'=$3 AND result->>'fileHash'=ANY($4::text[]) GROUP BY result->>'fileHash'`,
      [actor,operation,digest(cmd.requesterAccount.trim().toLowerCase()),hashes]);
    for(const row of found.rows) prior.set(row.file_hash,new Date(row.at).toISOString());
  }
  const documents=keys.map(({position})=>{
    const src=byPosition.get(position);
    if(!src) return {position,current:false};
    const observedAt=dates.get(src.id)??null;
    return {position,current:true,documentId:src.id,observedAt,status:src.status,
      ...(cmd.action==="readDriveViewerRequests" && cmd.requesterAccount?{sameFileRequestObservedAt:prior.get(digest(driveItemId(src.locator)!))??null}:{}),
      retrievedSinceRequest:!!observedAt && !!src.retrievedAt && new Date(src.retrievedAt).getTime()>=Date.parse(observedAt)};
  });
  return {documents,...(cmd.action==="recordDriveViewerRequests"?{inserted}:{})};
}
