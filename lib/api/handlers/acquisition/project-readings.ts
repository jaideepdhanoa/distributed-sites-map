import { z } from "zod";
import { withSql } from "@/lib/actions/db";
import { jsonError,jsonOk } from "@/lib/actions/http";
import { InputError } from "@/lib/actions/text";
import { canAccessPropertyLinks,requirePropertyLinkAccess } from "@/lib/acquisition/propertyLinkAccess";
import { loadPropertyLinkCatalog } from "@/lib/acquisition/propertyLinkCatalog";
import { readingCommand } from "@/lib/acquisition/projectReadings";
import { canReadProjectReadings,readProjectReadings,saveProjectReadings } from "@/lib/acquisition/projectReadingStore";
import { requireAcquisitionUser } from "@/lib/acquisition/serverAccess";
import { acquisitionProjectReview,configuredReviewProject } from "@/lib/acquisition/serverProjectReview";
import { cookieWriteAllowed } from "@/lib/changes/csrf";
import { assertEventsWritable,ProductionWriteRefused } from "@/lib/changes/guard";
import { isSession } from "@/lib/guard";
import { previewDatabaseWriteResponse } from "@/lib/preview/block";

function failure(e:unknown) {
  if(e instanceof InputError) return jsonError(e.message,e.status);
  if(e instanceof ProductionWriteRefused) return jsonError("Writing is unavailable.",403);
  return jsonError("Project readings are unavailable.",503);
}

export async function GET(request:Request) {
  const user=await requireAcquisitionUser();
  if(!isSession(user)) return user;
  const editor=canAccessPropertyLinks(user,true);
  const scope=editor?configuredReviewProject():acquisitionProjectReview(user);
  if(!scope) return jsonError("Project referral was not found.",404);
  const id=z.uuid().safeParse(new URL(request.url).searchParams.get("siteId"));
  if(!id.success) return jsonError("Choose a valid referral.",400);
  try {
    const needed=await withSql(sql=>canReadProjectReadings(sql,id.data,scope,editor));
    if(!needed) return jsonOk({published:[],sharedAt:null});
    const catalog=await loadPropertyLinkCatalog();
    return jsonOk(await withSql(sql=>readProjectReadings(sql,id.data,scope,editor,catalog)));
  } catch(e){return failure(e);}
}

export async function POST(request:Request) {
  const user=await requirePropertyLinkAccess(true);
  if(!isSession(user)) return user;
  if(!cookieWriteAllowed(request)) return jsonError("A same-origin request is required.",403);
  const blocked=previewDatabaseWriteResponse();
  if(blocked) return blocked;
  const scope=configuredReviewProject();
  if(!scope) return jsonError("Project referral was not found.",404);
  const parsed=readingCommand.safeParse(await request.json().catch(()=>null));
  if(!parsed.success) return jsonError("Choose current readings to share.",400);
  try {
    assertEventsWritable();
    await withSql(sql=>canReadProjectReadings(sql,parsed.data.siteId,scope,true));
    const catalog=await loadPropertyLinkCatalog();
    return jsonOk(await withSql(sql=>saveProjectReadings(sql,user.u,request.headers.get("idempotency-key"),parsed.data,scope,catalog)));
  } catch(e){return failure(e);}
}
