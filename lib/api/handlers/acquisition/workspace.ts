import { actionsEnabled, withSql, type Sql } from "@/lib/actions/db";
import { jsonError, jsonOk } from "@/lib/actions/http";
import { InputError } from "@/lib/actions/text";
import { z } from "zod";
import { isSession } from "@/lib/guard";
import { cookieWriteAllowed } from "@/lib/changes/csrf";
import { assertEventsWritable, ProductionWriteRefused } from "@/lib/changes/guard";
import { previewDatabaseWriteResponse } from "@/lib/preview/block";
import { requireAcquisitionUser, canAddAcquisitionEvidence, canReadPrivateAcquisitionSources, canManageAcquisitionSources, canReviewAcquisition } from "@/lib/acquisition/serverAccess";
import { listAcquisitionSites, decideAcquisition, addAcquisitionEvidence, importAcquisitionRecords } from "@/lib/acquisition/serverStore";
import { listAcquisitionSummaries } from "@/lib/acquisition/serverSummary";
import { acquisitionProjectReview, qualifyProjectSummaries } from "@/lib/acquisition/serverProjectReview";
import { acquisitionDetail, boundedPage } from "@/lib/acquisition/serverRead";

import { approvedReferencePacket, importPlanningReferences, verifyPlanningReferences } from "@/lib/acquisition/referenceIngest";
import { importRag, verifyRag } from "@/lib/acquisition/ragIngest";
import { machineImportRole, scopedObservations } from "@/lib/acquisition/continuousIntake";
import { importSheetHistory, grantSummaries, verifyIngest, ingestCounts } from "@/lib/acquisition/serverIngest";
import { acquisitionEnrollmentCounts } from "@/lib/acquisition/serverEnrollment";
import { acquisitionPropertyStatus } from "@/lib/acquisition/propertyStatus";

const maxBodyBytes = 4 * 1024 * 1024;

export async function readBody(request: Request): Promise<unknown> {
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

function pageSize(params: URLSearchParams, fallback: number) {
  const value = params.get("pageSize");
  if (value == null) return fallback;
  if (!/^\d+$/.test(value) || Number(value)<1 || Number(value)>50) throw new InputError("Use a page size from 1 to 50.");
  return Number(value);
}

export async function GET(request: Request) {
  const session = await requireAcquisitionUser();
  if (!isSession(session)) return session;
  const canReadPrivateSources = canReadPrivateAcquisitionSources(session);
  return dataResponse(async sql => {
    const params = new URL(request.url).searchParams;
    const after = params.get("cursor");
    const siteId=params.get("siteId");
    if (siteId!==null && !z.uuid().safeParse(siteId).success) throw new InputError("Invalid property reference.");
    if (after !== null && !z.uuid().safeParse(after).success) throw new InputError("Invalid workspace cursor.");
    const limit = pageSize(params,25);
    const read = canReadPrivateSources ? listAcquisitionSites : listAcquisitionSummaries;
    const sites = await read(sql,{ after, limit:limit+1, siteId, actionable:canReadPrivateSources });
    const scope = !canReadPrivateSources ? acquisitionProjectReview(session) : null;
    const { items, hasMore } = boundedPage(scope ? await qualifyProjectSummaries(sql,sites,scope) : sites,limit);
    return {
      canReadPrivateSources, canManageSources:canManageAcquisitionSources(session), canDecide:canReviewAcquisition(session), canAddEvidence:canAddAcquisitionEvidence(session),
      sites:items, nextCursor:hasMore ? items[items.length-1].id : null,
    };
  });
}

export async function detail(request: Request) {
  const session = await requireAcquisitionUser();
  if (!isSession(session)) return session;
  const globalAccess = canReadPrivateAcquisitionSources(session);
  const scope = globalAccess ? null : acquisitionProjectReview(session);
  if (!globalAccess && !scope) return jsonError("Source access is required.",403);
  return dataResponse(sql => {
    const params = new URL(request.url).searchParams;
    const id = z.uuid().safeParse(params.get("siteId"));
    if (!id.success) throw new InputError("Choose a property.");
    const cursor = params.get("cursor");
    if (cursor !== null && (!/^\d+$/.test(cursor) || Number(cursor)<1 || Number(cursor)>2147483647)) {
      throw new InputError("Invalid source-history cursor.");
    }
    return acquisitionDetail(sql, id.data, cursor === null ? null : Number(cursor), pageSize(params,10),scope);
  });
}

export async function importStatus(request:Request) {
  const role = machineImportRole(request);
  if (!role) return jsonError("A workspace import credential is required.",403);
  const propertyStatus = new URL(request.url).searchParams.get("propertyStatus") === "1";
  if (role !== "baseline") {
    if (propertyStatus) return jsonError("A baseline operator credential is required.",403);
    return dataResponse(async sql => {
      await sql.query("SELECT current_revision FROM acq_sources LIMIT 0");
      return {ready:true, scope:role};
    });
  }
  if (propertyStatus) return dataResponse(async sql=>({
    environment:process.env.VERCEL_ENV??"local",release:process.env.VERCEL_GIT_COMMIT_SHA??null,
    propertyStatus:await acquisitionPropertyStatus(sql),
  }));
  return dataResponse(async sql=>({environment:process.env.VERCEL_ENV??"local",
    release:process.env.VERCEL_GIT_COMMIT_SHA??null,counts:await ingestCounts(sql),enrollment:acquisitionEnrollmentCounts()}));
}

export async function importRecords(request: Request) {
  const role = machineImportRole(request);
  if (!role) return jsonError("A workspace import credential is required.", 403);
  const suppliedHead=request.headers.get("X-Acquisition-Release");
  if (suppliedHead !== null && (!/^[a-f0-9]{40}$/.test(suppliedHead) || suppliedHead!==process.env.VERCEL_GIT_COMMIT_SHA))
    return jsonError("The deployed release changed.",409);
  const blocked = previewDatabaseWriteResponse();
  if (blocked) return blocked;
  return dataResponse<unknown>(async sql => {
    const body=await readBody(request);
    const action=body!==null && typeof body==="object" && "action" in body ? body.action : undefined;
    if (role !== "baseline") {
      if (action !== undefined) throw new InputError("This credential accepts source observations only.",403);
      const packet = scopedObservations(role,body);
      assertEventsWritable();
      const receipt = await importAcquisitionRecords(sql, "intake-"+role, request.headers.get("Idempotency-Key"), packet,role);
      return { imported:receipt.imported, unchanged:receipt.unchanged, replayed:receipt.replayed };
    }
    if (action!==undefined && !suppliedHead) throw new InputError("Supply the expected deployed release.",409);
    if(action==="verify") return verifyIngest(sql,body);
    if (action === "referenceImport" || action === "referenceVerify") {
      const packet = approvedReferencePacket(body);
      if (action === "referenceVerify") return packet.kind === "rag"
        ? verifyRag(sql,packet.records) : verifyPlanningReferences(sql,packet.records);
      assertEventsWritable();
      const key=request.headers.get("Idempotency-Key");
      return packet.kind === "rag" ? importRag(sql,key,packet.records) : importPlanningReferences(sql,key,packet.records);
    }
    assertEventsWritable();
    const key=request.headers.get("Idempotency-Key");
    if(action==="archive") return importSheetHistory(sql,key,body);
    if(action==="summaries") return grantSummaries(sql,key,body);
    return importAcquisitionRecords(sql, "acquisition-import", key, body);
  });
}

async function humanWrite(request: Request, decision: boolean) {
  const session = await requireAcquisitionUser();
  if (!isSession(session)) return session;
  if (!cookieWriteAllowed(request)) return jsonError("A same-origin request is required.", 403);
  const permitted = decision ? canReviewAcquisition(session) : canAddAcquisitionEvidence(session);
  const scope = decision && !permitted ? acquisitionProjectReview(session) : null;
  if (!permitted && !scope) return jsonError("This account cannot make this acquisition change.", 403);
  const blocked = previewDatabaseWriteResponse();
  if (blocked) return blocked;
  return dataResponse(async sql => {
    assertEventsWritable();
    const key = request.headers.get("Idempotency-Key");
    const body = await readBody(request);
    return decision ? decideAcquisition(sql,session.u,key,body,scope) : addAcquisitionEvidence(sql,session.u,key,body);
  });
}

export const review = (request: Request) => humanWrite(request, true);
export const evidence = (request: Request) => humanWrite(request, false);
