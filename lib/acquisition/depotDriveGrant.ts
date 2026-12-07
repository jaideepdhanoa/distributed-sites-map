import {createHash} from "node:crypto";
import type {Sql} from "../actions/db";
import {InputError} from "../actions/text";
import type {DepotJobCommand} from "./depotDocumentInput";

const sha=(s:string)=>createHash("sha256").update(s).digest("hex");
type Grant=Extract<DepotJobCommand,{action:"completeDriveGrant"}>;
type Completion=Extract<DepotJobCommand,{action:"complete"}>;
export const privateGrantReason="A named reader verified the original. Permission to reuse findings within the team is unconfirmed.";
const copyrightHold="Source restricts use or disclosure without written consent.";

function googleFileId(locator:string) {
  if(!URL.canParse(locator)) return null;
  const u=new URL(locator);
  if(u.protocol!=="https:" || !["drive.google.com","docs.google.com"].includes(u.hostname) || u.username || u.password || u.port) return null;
  const pathId=u.pathname.match(/^\/(?:file|document|presentation|drawings)\/d\/([a-zA-Z0-9_-]{8,180})(?:\/|$)/)?.[1];
  if(pathId) return pathId;
  return ["/open","/uc"].includes(u.pathname) && u.searchParams.getAll("id").length===1?u.searchParams.get("id"):null;
}

// Invoked inside the normal job transaction by an authenticated source custodian.
// The connected reader attests the fresh native metadata; a viewer grant alone
// carries no permission to publish text, page counts, images or annotations.
export async function completeDriveGrant(sql:Sql,c:Grant,complete:(sql:Sql,cmd:Completion)=>Promise<object>) {
  const stale=()=>new InputError("The provider proof, source permission or work lease changed.",409);
  if(c.result.reason===copyrightHold && (c.result.status!=="needs_review" || c.result.sha256!==c.sha256 || c.result.pages.length)) throw stale();
  if(!c.internalFactsPermission && c.result.reason!==copyrightHold &&
      (c.result.reason!==privateGrantReason || c.result.status!=="needs_review" || c.result.sha256 || c.result.pageCount || c.result.pages.length)) throw stale();
  if(c.internalFactsPermission && c.result.status==="extracted" && c.result.sha256!==c.sha256) throw stale();
  const {rows:[d]}=await sql.query<{locator:string;rights_basis:string;blocked_sha256:string|null;last_complete_token:string|null}>(`
    SELECT d.locator,d.rights_basis,d.blocked_sha256,d.last_complete_token
    FROM acq_depot_documents d JOIN acq_current_depot_documents v ON v.id=d.id
    WHERE d.id=$1 AND d.source_revision=$2 AND d.locator_hash=$3 AND d.registered AND d.access_mode='registered'
      AND d.source_system='sheets' AND d.origin IN ('source','archive') AND d.status<>'revoked' AND d.rights_basis IS NOT NULL
      AND NOT d.allow_page_images AND NOT d.allow_project AND NOT d.allow_shared_property FOR UPDATE OF d`,
    [c.jobId,c.revision,c.locatorHash]);
  if(!d || sha(d.rights_basis)!==c.rightsBasisHash || googleFileId(d.locator)!==c.providerFileId || sha(d.locator)!==c.locatorHash) throw stale();
  const attestationHash=sha(JSON.stringify(c));
  const {rows:[prior]}=await sql.query<{request_hash:string}>(`
    SELECT request_hash FROM acq_receipts WHERE actor='depot-source-custodian'
    AND operation='named-drive-grant' AND request_key=$1`,[c.leaseToken]);
  if(prior) {
    if(attestationHash!==prior.request_hash || d.last_complete_token!==c.leaseToken) throw stale();
    return {completed:1,replayed:true};
  }
  if(d.blocked_sha256 || Date.now()-Date.parse(c.checkedAt)>600_000 || Date.parse(c.checkedAt)>Date.now()+30_000) throw stale();
  const out=await complete(sql,{action:"complete",jobId:c.jobId,leaseToken:c.leaseToken,revision:c.revision,locatorHash:c.locatorHash,result:c.result});
  const {action,providerFileId,result,...proof}=c;
  const receipt={...proof,providerFileIdHash:sha(providerFileId),scope:c.internalFactsPermission?"internal-facts":"individual-reader"};
  await sql.query(`INSERT INTO acq_receipts(actor,operation,request_key,request_hash,result)
    VALUES('depot-source-custodian','named-drive-grant',$1,$2,$3::jsonb)`,[c.leaseToken,attestationHash,JSON.stringify(receipt)]);
  return out;
}
