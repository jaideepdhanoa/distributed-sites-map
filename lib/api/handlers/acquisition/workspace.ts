import { actionsEnabled, withSql, type Sql } from "@/lib/actions/db";
import { jsonError, jsonOk } from "@/lib/actions/http";
import { InputError } from "@/lib/actions/text";
import { isSession } from "@/lib/guard";
import { cookieWriteAllowed } from "@/lib/changes/csrf";
import { assertEventsWritable, ProductionWriteRefused } from "@/lib/changes/guard";
import { previewDatabaseWriteResponse } from "@/lib/preview/block";
import { requireAcquisitionUser, canAddAcquisitionEvidence, canReadPrivateAcquisitionSources, canReviewAcquisition, acquisitionImportAuthorized } from "@/lib/acquisition/serverAccess";
import { listAcquisitionSites, decideAcquisition, addAcquisitionEvidence, importAcquisitionRecords } from "@/lib/acquisition/serverStore";
import { listAcquisitionSummaries } from "@/lib/acquisition/serverSummary";

const maxBodyBytes = 4 * 1024 * 1024;

async function readBody(request: Request): Promise<unknown> {
  const reader = request.body?.getReader();
  if (!reader) throw new InputError("Provide a JSON body.");
  let bytes = 0;
  const decoder = new TextDecoder();
  let text = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > maxBodyBytes) {
        await reader.cancel();
        throw new InputError("Split this request into smaller batches.", 413);
      }
      text += decoder.decode(chunk.value, { stream:true });
    }
    return JSON.parse(text + decoder.decode());
  } catch (error) {
    if (error instanceof InputError) throw error;
    throw new InputError("Provide valid JSON.");
  } finally {
    reader.releaseLock();
  }
}

async function dataResponse<T>(work: (sql: Sql) => Promise<T>) {
  if (!actionsEnabled()) return jsonError("The acquisition workspace database is unavailable.", 503);
  try {
    return jsonOk(await withSql(work));
  } catch (error) {
    if (error instanceof InputError) return jsonError(error.message, error.status);
    if (error instanceof ProductionWriteRefused) return jsonError("This database is unavailable for acquisition changes.", 403);
    // Database and validation errors may include confidential source values.
    return jsonError("The acquisition workspace could not complete this request.", 503);
  }
}

export async function GET() {
  const session = await requireAcquisitionUser();
  if (!isSession(session)) return session;
  const canReadPrivateSources = canReadPrivateAcquisitionSources(session);
  return dataResponse(async sql => ({
    canReadPrivateSources, canDecide:canReviewAcquisition(session), canAddEvidence:canAddAcquisitionEvidence(session),
    sites:canReadPrivateSources ? await listAcquisitionSites(sql) : await listAcquisitionSummaries(sql),
  }));
}

export async function importRecords(request: Request) {
  if (!acquisitionImportAuthorized(request)) return jsonError("A workspace import credential is required.", 403);
  const blocked = previewDatabaseWriteResponse();
  if (blocked) return blocked;
  return dataResponse(async sql => {
    assertEventsWritable();
    return importAcquisitionRecords(sql, "acquisition-import", request.headers.get("Idempotency-Key"), await readBody(request));
  });
}

async function humanWrite(request: Request, decision: boolean) {
  const session = await requireAcquisitionUser();
  if (!isSession(session)) return session;
  if (!cookieWriteAllowed(request)) return jsonError("A same-origin request is required.", 403);
  const permitted = decision ? canReviewAcquisition(session) : canAddAcquisitionEvidence(session);
  if (!permitted) return jsonError("This account cannot make this acquisition change.", 403);
  const blocked = previewDatabaseWriteResponse();
  if (blocked) return blocked;
  const save = decision ? decideAcquisition : addAcquisitionEvidence;
  return dataResponse(async sql => {
    assertEventsWritable();
    return save(sql, session.u, request.headers.get("Idempotency-Key"), await readBody(request));
  });
}

export const review = (request: Request) => humanWrite(request, true);
export const evidence = (request: Request) => humanWrite(request, false);
