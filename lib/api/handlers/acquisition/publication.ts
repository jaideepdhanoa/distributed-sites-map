import { actionsEnabled, withSql } from "@/lib/actions/db";
import { jsonError, jsonOk } from "@/lib/actions/http";
import { InputError } from "@/lib/actions/text";
import { requireAcquisitionUser, canManageAcquisitionSources } from "@/lib/acquisition/serverAccess";
import { currentPublication, reviewPublication } from "@/lib/acquisition/serverPublication";
import { cookieWriteAllowed } from "@/lib/changes/csrf";
import { assertEventsWritable, ProductionWriteRefused } from "@/lib/changes/guard";
import { isSession } from "@/lib/guard";
import { previewDatabaseWriteResponse } from "@/lib/preview/block";

async function reviewer() {
  const user = await requireAcquisitionUser();
  if (!isSession(user)) return user;
  if (!canManageAcquisitionSources(user)) return jsonError("A source custodian is required.",403);
  if (!actionsEnabled()) return jsonError("The workspace database is unavailable.",503);
  return user;
}

function failure(e:unknown) {
  if (e instanceof InputError) return jsonError(e.message,e.status);
  if (e instanceof ProductionWriteRefused) return jsonError("This database is unavailable for publication changes.",403);
  return jsonError("The team summary could not be retrieved or saved.",503);
}

export async function GET(request:Request) {
  const user = await reviewer();
  if (!isSession(user)) return user;
  try {
    const ref=Object.fromEntries(new URL(request.url).searchParams);
    return jsonOk(await withSql(sql=>currentPublication(sql,ref)));
  } catch(e) { return failure(e); }
}

export async function POST(request:Request) {
  const user = await reviewer();
  if (!isSession(user)) return user;
  if (!cookieWriteAllowed(request)) return jsonError("A same-origin request is required.",403);
  const blocked=previewDatabaseWriteResponse();
  if(blocked) return blocked;
  try {
    assertEventsWritable();
    const input=await request.json().catch(()=>null);
    return jsonOk(await withSql(sql=>reviewPublication(sql,user.u,request.headers.get("Idempotency-Key"),input)));
  } catch(e) { return failure(e); }
}
