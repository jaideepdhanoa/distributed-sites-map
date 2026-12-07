import {createHash,createHmac,timingSafeEqual} from "node:crypto";
import {z} from "zod";
import {withSql} from "@/lib/actions/db";
import {jsonError,jsonOk} from "@/lib/actions/http";
import {InputError} from "@/lib/actions/text";
import {isSession,privateHeaders} from "@/lib/guard";
import {assertEventsWritable,ProductionWriteRefused} from "@/lib/changes/guard";
import {previewDatabaseWriteResponse} from "@/lib/preview/block";
import {machineImportRole} from "@/lib/acquisition/continuousIntake";
import {requireAcquisitionUser,canReadPrivateAcquisitionSources} from "@/lib/acquisition/serverAccess";
import {acquisitionProjectReview} from "@/lib/acquisition/serverProjectReview";
import {isDistributedTargetId,loadPropertyLinkCatalog} from "@/lib/acquisition/propertyLinkCatalog";
import {depotDocumentRead,depotDocumentStatus,type DepotSelection} from "@/lib/acquisition/depotDocumentRead";
import {depotJobCommand} from "@/lib/acquisition/depotDocumentInput";
import {runDepotDocumentCommand} from "@/lib/acquisition/depotDocumentJobs";
import {readBody} from "./workspace";

function errorResponse(error:unknown) {
  if(error instanceof InputError) return jsonError(error.message,error.status);
  if(error instanceof ProductionWriteRefused) return jsonError("The current database is unavailable for changes.",403);
  return jsonError("Document evidence is temporarily unavailable.",503);
}
async function read(request:Request,wantsAsset:boolean) {
  const user=await requireAcquisitionUser();
  if(!isSession(user)) return user;
  const full=canReadPrivateAcquisitionSources(user);
  const scope=full?null:acquisitionProjectReview(user);
  if(!full && !scope) return jsonError("Source access is required.",403);
  const p=new URL(request.url).searchParams,siteId=p.get("siteId"),distributedSiteId=p.get("distributedSiteId");
  if(!!siteId===!!distributedSiteId || siteId && !z.uuid().safeParse(siteId).success || distributedSiteId && !isDistributedTargetId(distributedSiteId)) return jsonError("Choose a property.",400);
  if(distributedSiteId && !full) return jsonError("Source access is required.",403);
  const selection:DepotSelection=siteId?{siteId}:{distributedSiteId:distributedSiteId!};
  const asset=wantsAsset?z.object({jobId:z.uuid(),version:z.uuid(),page:z.coerce.number().int().min(1).max(5000)}).safeParse(Object.fromEntries(p)):null;
  if(asset && !asset.success) return jsonError("Choose a document page.",400);
  try {
    // Native evidence can still be inspected when a distribution snapshot is unavailable.
    const catalog=distributedSiteId?await loadPropertyLinkCatalog():full?await loadPropertyLinkCatalog().catch(()=>null):null;
    const result=await withSql(sql=>depotDocumentRead(sql,selection,scope,catalog,asset?.data));
    if(Buffer.isBuffer(result)) return new Response(new Uint8Array(result),{headers:{...privateHeaders,"Content-Type":"image/jpeg","X-Content-Type-Options":"nosniff"}});
    return jsonOk(result);
  } catch(e) {return errorResponse(e);}
}
export const GET=(request:Request)=>read(request,false);
export const page=(request:Request)=>read(request,true);
export function workerCredential(request:Request) {
  const bearer=request.headers.get("authorization")?.match(/^Bearer ([A-Za-z0-9_-]{32,200})$/)?.[1];
  if(!bearer) return false;
  const digest=(s:string)=>createHash("sha256").update(s).digest("hex"),received=Buffer.from(digest(bearer),"hex");
  const expected=[process.env.ACQUISITION_DOCUMENT_WORKER_TOKEN_SHA256];
  const cron=process.env.CRON_SECRET?.trim();
  if(cron) expected.push(digest(createHmac("sha256",cron).update("moove:depot-document-worker:v1").digest("hex")));
  return expected.some(v=>v && /^[a-f0-9]{64}$/i.test(v) && timingSafeEqual(received,Buffer.from(v,"hex")));
}
function operator(request:Request) {
  const baseline=machineImportRole(request)==="baseline";
  if(!baseline && !workerCredential(request)) return jsonError("Document worker access is required.",403);
  const head=request.headers.get("X-Acquisition-Release");
  if(!head || !/^[a-f0-9]{40}$/.test(head) || head!==process.env.VERCEL_GIT_COMMIT_SHA) return jsonError("The deployed release changed.",409);
  return {baseline};
}
export async function status(request:Request) {
  const role=operator(request);
  if(role instanceof Response) return role;
  try {return jsonOk(await withSql(depotDocumentStatus));} catch(e) {return errorResponse(e);}
}
export async function jobs(request:Request) {
  const role=operator(request);
  if(role instanceof Response) return role;
  const blocked=previewDatabaseWriteResponse();if(blocked) return blocked;
  try {
    const cmd=depotJobCommand.safeParse(await readBody(request));
    if(!cmd.success) return jsonError("The document request is invalid.",400);
    if(!["claim","complete"].includes(cmd.data.action) && !role.baseline) return jsonError("A source custodian is required.",403);
    if(!["resolve","inspect","progress","sourceProgress","readDriveViewerRequests"].includes(cmd.data.action)) assertEventsWritable();
    return jsonOk(await withSql(sql=>runDepotDocumentCommand(sql,cmd.data)));
  } catch(e) {return errorResponse(e);}
}
