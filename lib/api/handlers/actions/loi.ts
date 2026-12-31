import { actionsEnabled } from "@/lib/actions/db";
import { isResponse, jsonError, jsonOk, openActions, runWrite } from "@/lib/actions/http";
import { InputError } from "@/lib/actions/text";
import { cookieWriteAllowed } from "@/lib/changes/csrf";
import { isSession, requireUser } from "@/lib/guard";
import type { LoiWorkspace } from "@/lib/loi/protocol";
import { loiAccess, loiSource, parseLoiSave, readLoi, saveLoi, validLoiSite } from "@/lib/loi/server";
import { PolicyError } from "@/lib/policy/banned";
import { previewPointsAtProduction } from "@/lib/preview/safety";
import { chargingSiteFor } from "./charging";

const denied = () => jsonError("Financial reviewer access required.",403);
const unavailable = () => jsonError("The internal draft is unavailable. Reload before saving.",503);
function failed(error: unknown) {
  if (error instanceof InputError) return jsonError(error.message,error.status);
  if (error instanceof PolicyError) return jsonError(error.message,400);
  return unavailable();
}

export async function GET(request: Request) {
  const session = await requireUser();
  if (!isSession(session)) return session;
  if (!loiAccess(session.actionRole)) return denied();
  const params = new URL(request.url).searchParams;
  const [site] = params.getAll("site");
  const versions = params.getAll("revision");
  if (params.getAll("site").length !== 1 || !validLoiSite(site)
    || versions.length > 1 || (versions.length && !/^[1-9]\d{0,8}$/.test(versions[0]))) {
    return jsonError("Choose a valid site and draft revision.",400);
  }
  const revision = versions.length ? Number(versions[0]) : undefined;
  try {
    // The same signed-in charging source as the property card. No acquisition-only record is loaded here.
    const deal = await chargingSiteFor(site,session.actionRole);
    if (!deal) return jsonError("Site unavailable.",404);
    const source = loiSource(deal);
    if (!actionsEnabled()) {
      if (revision !== undefined) return unavailable();
      const draft: LoiWorkspace = {site,canEdit:false,selectedCase:source.selectedCase,sourceRevision:source.basis,
        revision:0,data:null,stale:false,history:[]};
      return jsonOk(draft);
    }
    const draft = await runWrite(session,{action:"loi.read",targetId:site},
      sql => readLoi(sql,session.actionRole,source,revision));
    if (isResponse(draft)) return draft;
    return jsonOk({...draft,canEdit:draft.canEdit && !previewPointsAtProduction()});
  } catch (error) { return failed(error); }
}

export async function POST(request: Request) {
  if (!cookieWriteAllowed(request)) return jsonError("Use the signed-in site to save a draft.",403);
  const session = await openActions("reviewer");
  if (isResponse(session)) return session;
  if (!loiAccess(session.actionRole)) return denied();
  if (!request.headers.get("Idempotency-Key")) return jsonError("A save reference is required.",400);
  if (!/^application\/json\b/i.test(request.headers.get("content-type") || "")) return jsonError("Send a JSON draft.",415);
  if (Number(request.headers.get("content-length")) > 256000) return jsonError("Draft too large.",413);
  try {
    const command = parseLoiSave(await request.json().catch(()=>null));
    const deal = await chargingSiteFor(command.site,session.actionRole);
    if (!deal) return jsonError("Site unavailable.",404);
    const source = loiSource(deal);
    const saved = await runWrite(session,{action:"loi.draft",targetKind:"deal",targetId:command.site},
      sql => saveLoi(sql,request,session.u,session.actionRole,source,command));
    return isResponse(saved) ? saved : jsonOk(saved);
  } catch (error) { return failed(error); }
}
