import { actionsEnabled,withSql } from "@/lib/actions/db";
import { jsonError,jsonOk } from "@/lib/actions/http";
import { InputError } from "@/lib/actions/text";
import { requireAcquisitionUser,canReviewAcquisition } from "@/lib/acquisition/serverAccess";
import { marketCapacity,updateCapacity } from "@/lib/acquisition/capacityStore";
import { capacityCsvStream } from "@/lib/acquisition/capacityCsv";
import { cookieWriteAllowed } from "@/lib/changes/csrf";
import { assertEventsWritable,ProductionWriteRefused } from "@/lib/changes/guard";
import { isSession,privateHeaders } from "@/lib/guard";
import { previewDatabaseWriteResponse } from "@/lib/preview/block";

async function reviewer() {
  const user=await requireAcquisitionUser();
  if(!isSession(user)) return user;
  if(!canReviewAcquisition(user)) return jsonError("Full acquisition reviewer access is required.",403);
  if(!actionsEnabled()) return jsonError("The acquisition database is unavailable.",503);
  return user;
}
function failure(e:unknown) {
  if(e instanceof InputError) return jsonError(e.message,e.status);
  if(e instanceof ProductionWriteRefused) return jsonError("This database is unavailable for changes.",403);
  return jsonError("The capacity register is unavailable.",503);
}
export async function GET(request:Request) {
  const user=await reviewer();
  if(!isSession(user)) return user;
  const params=new URL(request.url).searchParams;
  try {
    const format=params.get("format")||"json";
    if(format!=="json" && format!=="csv" && format!=="reference-csv") throw new InputError("Choose JSON or CSV.");
    const r=await withSql(sql=>marketCapacity(sql,{asOf:params.get("asOf")||new Date().toISOString().slice(0,10),
      start:params.get("start")||"",end:params.get("end")||""}));
    if(format==="json") return jsonOk(r);
    return new Response(capacityCsvStream(r,format==="reference-csv"),{headers:{...privateHeaders,"Content-Type":"text/csv; charset=utf-8",
      "Content-Disposition":'attachment; filename="acquisition-'+(format==="reference-csv"?"planning-reference-":"market-capacity-")+r.asOf+'.csv"'}});
  } catch(e){return failure(e);}
}
export async function POST(request:Request) {
  const user=await reviewer();
  if(!isSession(user)) return user;
  if(!cookieWriteAllowed(request)) return jsonError("A same-origin update is required.",403);
  const block=previewDatabaseWriteResponse();if(block)return block;
  try {
    assertEventsWritable();
    const body=await request.json().catch(()=>null);
    return jsonOk(await withSql(sql=>updateCapacity(sql,user.u,request.headers.get("Idempotency-Key"),body)));
  } catch(e){return failure(e);}
}
