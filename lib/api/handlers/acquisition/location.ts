import { z } from "zod";
import { withSql } from "@/lib/actions/db";
import { jsonError, jsonOk } from "@/lib/actions/http";
import { InputError } from "@/lib/actions/text";
import { requireAcquisitionUser, canAddAcquisitionEvidence, canReadPrivateAcquisitionSources } from "@/lib/acquisition/serverAccess";
import { acquisitionProjectReview, authorizeProjectDecision } from "@/lib/acquisition/serverProjectReview";
import { withAcquisitionReceipt } from "@/lib/acquisition/serverStore";
import { automaticCensus, enrollLocationLookups, queueLocation, readLocation, runLocationJobs } from "@/lib/acquisition/locationStore";
import { canAccessPropertyLinks } from "@/lib/acquisition/propertyLinkAccess";
import { loadPropertyLinkCatalog } from "@/lib/acquisition/propertyLinkCatalog";
import { verifiedLinkedPins } from "@/lib/acquisition/propertyLink";
import { applyDossierLink } from "@/lib/acquisition/locationPortfolio";
import { measureOperatingAreaAtPin, type VisitGeometryLayer } from "@/lib/selection/visitServiceArea";
import { nearbyGrid } from "@/lib/acquisition/locationGrid";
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
    const result=await withSql(async sql=>{
      const dossier=await readLocation(sql,id.data,project,canAddAcquisitionEvidence(user) || Boolean(project));
      const linked=canAccessPropertyLinks(user) && (await sql.query(
        "SELECT 1 FROM acq_property_links WHERE acquisition_site_id=$1 LIMIT 1",[id.data])).rows.length>0;
      return {dossier,linked};
    });
    let dossier=result.dossier;
    if (result.linked) {
      try {
        const catalog=await loadPropertyLinkCatalog();
        const pins=await withSql(sql=>verifiedLinkedPins(sql,[id.data],catalog));
        const linkedPoint=pins.get(id.data);
        if (linkedPoint) dossier=applyDossierLink(dossier,linkedPoint);
      } catch { /* Native location evidence remains available if the snapshot is offline. */ }
    }
    if (dossier.point) {
      try {
        await primeSnapshot();
        const snapshotAt=currentSnapshotMeta()?.createdAt ?? null;
        dossier.grid=nearbyGrid(dossier.point,readGeneratedOptional("grid.geojson"),snapshotAt);
        if (dossier.operatingMarket) {
          const areas=readGeneratedOptional("areas.geojson") as VisitGeometryLayer | undefined;
          const check=measureOperatingAreaAtPin(areas,dossier.operatingMarket,[dossier.point.longitude,dossier.point.latitude],true);
          if (check) dossier.operatingArea={
            status:check.serviceArea === "inside" ? "inside" : "outside",
            distanceMiles:check.serviceAreaDistanceMi, boundary:check.serviceAreaPolygon, snapshotAt, diagram:check.diagram,
            pointBasis:dossier.status === "official-pin" ? "official-parcel" : dossier.status === "linked-pin" ? "reviewed-link" : dossier.status === "geocoded" || dossier.status === "market-city" ? "address-range" : dossier.status === "postcode-area" ? "postcode-area" : "source-pin",
          };
        }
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
  const body=z.strictObject({siteId:z.uuid(),provider:z.literal("us-census"),addressHash:z.string().regex(/^[a-f0-9]{64}$/)}).safeParse(await request.json().catch(()=>null));
  if (!body.success) return jsonError("Choose a property.",400);
  try {
    assertEventsWritable();
    return jsonOk(await withSql(sql => withAcquisitionReceipt(sql,user.u,"location-request",
      request.headers.get("Idempotency-Key"),body.data,tx=>queueLocation(tx,body.data.siteId,project,body.data.addressHash),
      project ? tx=>authorizeProjectDecision(tx,body.data.siteId,project) : undefined)));
  } catch (err) { return err instanceof InputError ? jsonError(err.message,err.status) : jsonError("Could not queue the location lookup.",503); }
}

export async function cron(request:Request) {
  if (!bearerMatchesSecret(request.headers.get("authorization")||"",process.env.CRON_SECRET?.trim()||"")) return jsonError("Unauthorized",401);
  const blocked=productionJobResponse();
  if (blocked) return blocked;
  const release=request.headers.get("X-Acquisition-Release");
  if (release!==null && (!/^[a-f0-9]{40}$/.test(release) || release!==process.env.VERCEL_GIT_COMMIT_SHA))
    return jsonError("The deployed acquisition release changed.",409);
  const automatic=automaticCensus();
  try {
    assertEventsWritable();
    const results = await withSql(async sql=>({enrolled:await enrollLocationLookups(sql,automatic),...await runLocationJobs(sql,automatic)}));
    return jsonOk({automatic,...results},results.retry ? 503 : 200);
  } catch { return jsonError("Location research could not run.",503); }
}
