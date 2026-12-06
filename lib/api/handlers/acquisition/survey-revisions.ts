import { z } from "zod";
import { withSql, type Sql } from "@/lib/actions/db";
import { jsonError, jsonOk } from "@/lib/actions/http";
import { InputError } from "@/lib/actions/text";
import { isSession } from "@/lib/guard";
import { cookieWriteAllowed } from "@/lib/changes/csrf";
import { assertEventsWritable, ProductionWriteRefused } from "@/lib/changes/guard";
import { previewDatabaseWriteResponse } from "@/lib/preview/block";
import { requireAcquisitionUser, canReviewAcquisition, canReadPrivateAcquisitionSources } from "@/lib/acquisition/serverAccess";
import { withAcquisitionReceipt } from "@/lib/acquisition/serverStore";
import { previewPageRow, surveyReadPage } from "@/lib/acquisition/surveyReadPage";
import { previewSurveyOptions, reviewSurveyBatch, surveyCommand, surveyOptionHistory, surveySchemaReady, withdrawSurveyReview } from "@/lib/acquisition/surveyRevisions";

function failure(error:unknown) {
  if (error instanceof InputError) return jsonError(error.message,error.status);
  if (error instanceof ProductionWriteRefused) return jsonError("The database is unavailable for this change.",403);
  return jsonError("Survey option review is temporarily unavailable.",503);
}
async function requireSchema(sql:Sql) {
  if (!await surveySchemaReady(sql)) throw new InputError("Survey option review is awaiting its database update.",503);
}
export async function GET(request:Request) {
  const user=await requireAcquisitionUser();
  if (!isSession(user)) return user;
  if (!canReadPrivateAcquisitionSources(user)) return jsonError("Private source access is required.",403);
  const params=new URL(request.url).searchParams, site=idParam("siteId"), primary=idParam("primaryId"), incoming=idParam("incomingId");
  function idParam(key:string) {return z.uuid().safeParse(params.get(key));}
  try {
    return await withSql(async sql=>{
      await requireSchema(sql);
      const cursor=params.get("cursor"), limit=params.get("limit");
      if (site.success && !params.has("primaryId") && !params.has("incomingId")) {
        const {entries,...history}=await surveyOptionHistory(sql,site.data);
        const {items,...page}=surveyReadPage(entries,"history:"+site.data+":"+history.primaryVersion,cursor,limit);
        return jsonOk({...history,entries:items,...page});
      }
      if (!params.has("siteId") && primary.success && incoming.success) {
        const {options}=await previewSurveyOptions(sql,primary.data,incoming.data);
        const {items,...page}=surveyReadPage(options.map(previewPageRow),"preview:"+primary.data+":"+incoming.data,cursor,limit);
        return jsonOk({options:items,...page});
      }
      return jsonError("Choose a survey option or two received surveys.",400);
    });
  } catch (error) {return failure(error);}
}
export async function POST(request:Request) {
  const blocked=previewDatabaseWriteResponse();
  if (blocked) return blocked;
  if (!cookieWriteAllowed(request)) return jsonError("A same-origin review is required.",403);
  const user=await requireAcquisitionUser();
  if (!isSession(user)) return user;
  if (!canReadPrivateAcquisitionSources(user) || !canReviewAcquisition(user)) return jsonError("Private reviewer access is required.",403);
  const parsed=surveyCommand.safeParse(await request.json().catch(()=>null));
  if (!parsed.success) return jsonError("Verify the offer and suite, choose the exact sources and provide a review reason.",400);
  try {
    assertEventsWritable();
    return await withSql(async sql=>{
      await requireSchema(sql);
      const cmd=parsed.data, key=request.headers.get("idempotency-key");
      if ("withdraw" in cmd) return jsonOk(await withAcquisitionReceipt(sql,user.u,"survey-option-withdraw",key,cmd,
        tx=>withdrawSurveyReview(tx,user.u,cmd.withdraw)));
      return jsonOk(await withAcquisitionReceipt(sql,user.u,"survey-option-review",key,cmd,tx=>reviewSurveyBatch(tx,user.u,cmd.options)));
    });
  } catch (error) {return failure(error);}
}
