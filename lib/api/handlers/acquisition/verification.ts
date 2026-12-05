import { z } from "zod";
import { withSql } from "@/lib/actions/db";
import { jsonError,jsonOk } from "@/lib/actions/http";
import { InputError } from "@/lib/actions/text";
import { cookieWriteAllowed } from "@/lib/changes/csrf";
import { assertEventsWritable,ProductionWriteRefused } from "@/lib/changes/guard";
import { previewDatabaseWriteResponse } from "@/lib/preview/block";
import { isSession } from "@/lib/guard";
import { canReadPrivateAcquisitionSources,canReviewAcquisition,requireAcquisitionUser } from "@/lib/acquisition/serverAccess";
import { acquisitionProjectReview } from "@/lib/acquisition/serverProjectReview";
import { verificationChecklist } from "@/lib/acquisition/screening";
import { verificationCommand,verificationUse } from "@/lib/acquisition/verification";
import { readVerifications,saveVerification } from "@/lib/acquisition/verificationStore";

function failure(e:unknown) {
  if(e instanceof InputError) return jsonError(e.message,e.status);
  if(e instanceof ProductionWriteRefused) return jsonError("The database is unavailable for this change.",403);
  return jsonError("Property verification is unavailable.",503);
}

export async function GET(request:Request) {
  const user=await requireAcquisitionUser();
  if(!isSession(user)) return user;
  const full=canReadPrivateAcquisitionSources(user);
  const project=full ? null : acquisitionProjectReview(user);
  if(!full && !project) return jsonError("Source access is required.",403);
  const p=new URL(request.url).searchParams;
  const site=z.uuid().safeParse(p.get("siteId")),use=verificationUse.safeParse(p.get("use"));
  const criterion=p.get("criterion"),before=p.get("before");
  if(!site.success || !use.success || (criterion!==null && !verificationChecklist(use.data).some(r=>r.id===criterion)) ||
    (before!==null && (!criterion || !/^\d{1,19}$/.test(before) || BigInt(before)>BigInt("9223372036854775807"))))
    return jsonError("Choose a valid property, use and check.",400);
  try {
    const rows=await withSql(sql=>readVerifications(sql,site.data,use.data,criterion,before,project));
    return jsonOk({...rows,canEdit:canReviewAcquisition(user)||Boolean(project),ownScope:project?"project":"private"});
  } catch(e) {return failure(e);}
}

export async function POST(request:Request) {
  const blocked=previewDatabaseWriteResponse();
  if(blocked) return blocked;
  if(!cookieWriteAllowed(request)) return jsonError("A same-origin request is required.",403);
  const user=await requireAcquisitionUser();
  if(!isSession(user)) return user;
  const full=canReviewAcquisition(user);
  const project=full ? null : !canReadPrivateAcquisitionSources(user) ? acquisitionProjectReview(user) : null;
  if(!full && !project) return jsonError("Reviewer access is required.",403);
  const data=verificationCommand.safeParse(await request.json().catch(()=>null));
  if(!data.success) return jsonError(data.error.issues[0].message,400);
  try {
    assertEventsWritable();
    return jsonOk(await withSql(sql=>saveVerification(sql,user.u,request.headers.get("idempotency-key"),data.data,project)));
  } catch(e) {return failure(e);}
}
