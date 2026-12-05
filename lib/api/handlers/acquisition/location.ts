import { z } from "zod";
import { withSql } from "@/lib/actions/db";
import { jsonError, jsonOk } from "@/lib/actions/http";
import { InputError } from "@/lib/actions/text";
import { requireAcquisitionUser, canAddAcquisitionEvidence, canReadPrivateAcquisitionSources } from "@/lib/acquisition/serverAccess";
import { acquisitionProjectReview, authorizeProjectDecision } from "@/lib/acquisition/serverProjectReview";
import { withAcquisitionReceipt } from "@/lib/acquisition/serverStore";
import { queueLocation, readLocation, runLocationJobs } from "@/lib/acquisition/locationStore";
import { nearbyGrid } from "@/lib/acquisition/locationGrid";
import { acquisitionOnly } from "@/lib/acquisition/serverMembership";
import { currentSnapshotMeta, primeSnapshot, readGeneratedOptional } from "@/lib/snapshot/read";
import { cookieWriteAllowed } from "@/lib/changes/csrf";
import { assertEventsWritable } from "@/lib/changes/guard";
import { previewDatabaseWriteResponse, productionJobResponse } from "@/lib/preview/block";
import { isSession } from "@/lib/guard";
import { bearerMatchesSecret } from "@/lib/snapshot/auth";

export async function GET(request:Request) {
  const user = await requireAcquisitionUser();
  if (!isSession(user)) return user;
  const full = canReadPrivateAcquisitionSources(user);
  const project = full ? null : acquisitionProjectReview(user);
  if (!full && !project) return jsonError("Source access is required.",403);
  const id = z.uuid().safeParse(new URL(request.url).searchParams.get("siteId"));
  if (!id.success) return jsonError("Choose a property.",400);
  try {
    const dossier=await withSql(sql=>readLocation(sql,id.data,project,canAddAcquisitionEvidence(user) || Boolean(project)));
    if (dossier.point && !acquisitionOnly(user)) {
      try {
        await primeSnapshot();
        dossier.grid=nearbyGrid(dossier.point,readGeneratedOptional("grid.geojson"),currentSnapshotMeta()?.createdAt ?? null);
      } catch { dossier.grid=nearbyGrid(dossier.point,null,null); }
    }
    return jsonOk(dossier);
  }
  catch (err) { return err instanceof InputError ? jsonError(err.message,err.status) : jsonError("Location research is unavailable.",503); }
}

export async function POST(request:Request) {
  const user = await requireAcquisitionUser();
  if (!isSession(user)) return user;
  const contributor=canAddAcquisitionEvidence(user);
  const project=contributor ? null : acquisitionProjectReview(user);
  if (!cookieWriteAllowed(request) || (!contributor && !project)) return jsonError("This account cannot request location research.",403);
  const blocked=previewDatabaseWriteResponse();
  if (blocked) return blocked;
  const body=z.strictObject({siteId:z.uuid()}).safeParse(await request.json().catch(()=>null));
  if (!body.success) return jsonError("Choose a property.",400);
  try {
    assertEventsWritable();
    return jsonOk(await withSql(sql => withAcquisitionReceipt(sql,user.u,"location-request",
      request.headers.get("Idempotency-Key"),body.data,tx=>queueLocation(tx,body.data.siteId,project),
      project ? tx=>authorizeProjectDecision(tx,body.data.siteId,project) : undefined)));
  } catch (err) { return err instanceof InputError ? jsonError(err.message,err.status) : jsonError("Could not queue the location lookup.",503); }
}

export async function cron(request:Request) {
  if (!bearerMatchesSecret(request.headers.get("authorization")||"",process.env.CRON_SECRET?.trim()||"")) return jsonError("Unauthorized",401);
  const blocked=productionJobResponse();
  if (blocked) return blocked;
  const token=process.env.ARCGIS_STORED_GEOCODING_TOKEN?.trim();
  if (!token) return jsonOk({configured:false,inspected:0});
  try {
    assertEventsWritable();
    const results = await withSql(sql=>runLocationJobs(sql,token));
    return jsonOk({configured:true,...results},results.retry ? 503 : 200);
  } catch { return jsonError("Location research could not run.",503); }
}
