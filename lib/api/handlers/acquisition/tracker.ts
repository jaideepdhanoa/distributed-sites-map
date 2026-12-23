import { actionsEnabled, withSql } from "@/lib/actions/db";
import { jsonError, jsonOk } from "@/lib/actions/http";
import { InputError } from "@/lib/actions/text";
import { cookieWriteAllowed } from "@/lib/changes/csrf";
import { assertEventsWritable, ProductionWriteRefused } from "@/lib/changes/guard";
import { requireUser, isSession } from "@/lib/guard";
import { previewDatabaseWriteResponse } from "@/lib/preview/block";
import { trackerUser, saveTracker, trackerHistory, trackerSnapshot, trackerConnections } from "@/lib/tracker/store";

function failure(error: unknown) {
  if (error instanceof InputError) return jsonError(error.message,error.status);
  if (error instanceof ProductionWriteRefused) return jsonError("The tracker is not writable in this environment.",403);
  if (error && typeof error === "object" && "code" in error && error.code === "42P01") {
    return jsonError("The tracker has not been activated.",403);
  }
  return jsonError("The tracker database is unavailable.",503);
}

const maxBytes = 2 * 1024 * 1024;
async function readSave(request: Request): Promise<unknown> {
  if (Number(request.headers.get("content-length")) > maxBytes) throw new InputError("Save a smaller batch.",413);
  if (!request.body) throw new InputError("Missing tracker save.");
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0, body = "";
  for (;;) {
    const {done,value} = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new InputError("Save a smaller batch.",413);
    }
    body += decoder.decode(value,{stream:true});
  }
  try { return JSON.parse(body + decoder.decode()); }
  catch { throw new InputError("Invalid JSON save."); }
}

export async function GET(request: Request) {
  const session = await requireUser();
  if (!isSession(session)) return session;
  const block = previewDatabaseWriteResponse();
  if (block) return block;
  if (!actionsEnabled()) return jsonError("The tracker database is unavailable.",503);
  const user = trackerUser(session);
  const params = new URL(request.url).searchParams;
  const history = params.get("history"), since = params.get("since");
  try {
    if (params.has("connections")) {
      if (params.get("connections") !== "1" || params.size !== 1) throw new InputError("Invalid tracker comparison request.");
      return jsonOk(await withSql(sql => trackerConnections(sql,user)));
    }
    if (history !== null) {
      if (!history || history.length > 160) throw new InputError("Invalid history key.");
      return jsonOk(await withSql(sql => trackerHistory(sql,user,history)));
    }
    if (since !== null && !/^\d{1,10}$/.test(since)) throw new InputError("Invalid tracker revision.");
    return jsonOk(await withSql(sql => trackerSnapshot(sql,user,since === null ? undefined : Number(since))));
  } catch (error) { return failure(error); }
}

export async function POST(request: Request) {
  const session = await requireUser();
  if (!isSession(session)) return session;
  if (!cookieWriteAllowed(request)) return jsonError("A same-origin update is required.",403);
  const block = previewDatabaseWriteResponse();
  if (block) return block;
  if (!actionsEnabled()) return jsonError("The tracker database is unavailable.",503);
  try {
    assertEventsWritable();
    const body = await readSave(request);
    const user = trackerUser(session);
    return jsonOk(await withSql(sql => saveTracker(sql,user,request.headers.get("Idempotency-Key"),body)));
  } catch (error) { return failure(error); }
}
