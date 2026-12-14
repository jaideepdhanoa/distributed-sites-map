import { acquisitionPrice, askingView } from "@/lib/selection/acquisitionPrice";
import { acquisitionReview } from "@/lib/selection/acquisitionShortlist";
import { sharedAcquisitionCsv } from "@/lib/selection/sharedAcquisition";
import { measureVisitFrameArea, measureVisitServiceArea, type VisitGeometryLayer } from "@/lib/selection/visitServiceArea";
import { reviewedVisitFrame } from "@/lib/selection/visitFrameEvidence";
import type { SpaceAssessment } from "@/lib/spaces/spacePortfolio";
import { recommendVisits, type VisitSourceFacts } from "@/lib/selection/visitRecommendations";
import { NextResponse } from "next/server";
import { isSession, privateHeaders, requireUser } from "@/lib/guard";
import { canReadFinancials } from "@/lib/agent/access";
import { actionsEnabled, withSql } from "@/lib/actions/db";
import { readNativeVisits } from "@/lib/actions/nativeVisits";
import type { NativeVisit } from "@/lib/selection/nativeVisit";
import { isActiveChargingVisit } from "@/lib/selection/visitShortlist";
import { isExcludedSite } from "@/lib/alerts/excluded";
import { overlayHeldStages } from "@/lib/changes/heldStage";
import { overlayDealStages } from "@/lib/changes/read";
import { overlayStageFile } from "@/lib/stageOverlayLoad";
import { readGeneratedOptional } from "@/lib/snapshot/read";
import { assessedSiteIds, layoutAssessment } from "@/lib/spaces/assessmentLoad";
import { resolveSpaceAssessments } from "@/lib/spaces/portfolioLoad";
import { spaceIdentity } from "@/lib/spaces/spaceIdentity";
import { mapCatalog } from "@/lib/spaces/mapCatalogLoad";
import { purchaseFile } from "@/lib/purchaseReviewLoad";
import { triage } from "@/lib/spaces/triage";
import { pipelineTrack } from "@/lib/selection/pipelineTrack";
import { reviewAtStage } from "@/lib/selection/opportunity";
import { opportunityRegister } from "@/lib/selection/opportunityLoad";
import { selectionResearch } from "@/lib/selection/researchLoad";
import { chargingHold, investmentScreen, isOperatingMarket, screenSummary, type ScreenSummary, type Inputs, type SelectionRow } from "@/lib/selection/screen";
import { selectedCases,sourceRevision } from "@/lib/charging/source";
import { summarize } from "@/lib/charging/summary";
import { unmappedChargingSite } from "@/lib/charging/unmapped";
import type { DealProps } from "@/lib/types";
import { loadMapDeals } from "./deals";

import type { ActionRole } from "@/lib/actions/roles";

export async function GET(request: Request) {
  const session = await requireUser();
  if (!isSession(session)) return session;
  const url = new URL(request.url);
  if (url.searchParams.get("format") === "shared-csv") {
    if (!canReadFinancials(session.actionRole)) {
      return NextResponse.json({error:"Financial access required"}, {status:403, headers:privateHeaders});
    }
    const {rows} = await loadSelectionReview(session.actionRole);
    return new Response(sharedAcquisitionCsv(rows,url), {headers:{
      ...privateHeaders, "Content-Type":"text/csv; charset=utf-8",
      "Content-Disposition":'attachment; filename="shared-acquisition-review.csv"',
    }});
  }
  return NextResponse.json(await loadSelectionReview(session.actionRole), {headers:privateHeaders});
}
export async function loadSelectionReview(role:ActionRole, visitSnapshot?:Record<string,NativeVisit>) {
  const raw = readGeneratedOptional("selection-inputs.json") as Record<string,Inputs> | undefined;
  const financeVisible = canReadFinancials(role);
  const mappedReviews = financeVisible ? new Map<string,SpaceAssessment>() : undefined;
  const current = await loadMapDeals(role,true,mappedReviews);
  const mapped = new Map(current.features.filter(f => f.properties?.kind === "pipeline").map(f => [String(f.properties?.deal_id), f]));
  const missing = (raw ? Object.keys(raw) : assessedSiteIds()).filter(id => !mapped.has(id) && spaceIdentity(id)?.kind === "pipeline");
  const features = missing.map(id => {
    const cohort = raw ? undefined : layoutAssessment(id)?.row.cohort;
    const stage = raw?.[id]?.stage || (cohort === "active" ? "Active assessment cohort" : cohort || "");
    return { properties: {deal_id:id, stage, stage_group:""} };
  });
  const offMap = await overlayHeldStages(await overlayDealStages(await overlayStageFile({features}, "deal")), "deal");
  const all = [...mapped.values(), ...offMap.features];
  const rows: SelectionRow[] = [];
  let mismatches = 0;
  const areas = financeVisible ? readGeneratedOptional("areas.geojson") as VisitGeometryLayer | undefined : undefined;
  const parcels = financeVisible ? readGeneratedOptional("parcels.geojson") as VisitGeometryLayer | undefined : undefined;
  const opportunities = opportunityRegister();
  const register = financeVisible ? opportunities : undefined;
  const stages = new Map<string,string>();
  const reasons = new Map<string,string>();
  const evidence = financeVisible ? selectionResearch() : null;
  const active=financeVisible && missing.length ? await selectedCases():null;
  const resolved = missing.length ? await resolveSpaceAssessments(undefined,new Set(missing)) : undefined;
  const offMapRows = new Map(resolved?.entries.flatMap(s => s.assessment ? [[s.id,s.assessment] as const] : []));
  const offMapCatalog=financeVisible && offMapRows.size ? await mapCatalog([],Array.from(offMapRows,([id,a])=>[id,a.row])) : undefined;
  const assumptions=financeVisible ? purchaseFile()?.assumptions : undefined;
  for (const feature of all) {
    const p: Record<string,unknown> = feature.properties || {};
    const id = String(p.deal_id);
    if (isExcludedSite(id)) continue;
    const input = raw?.[id];
    const stage = String(p.stage || "");
    stages.set(id,stage);
    const deal = p as unknown as DealProps;
    const reason = deal.decision_reason || deal.chips?.find(c => c.family === "drop_reason")?.label;
    if (reason) reasons.set(id, reason);
    if (input?.stage && stage !== input.stage) mismatches++;
    if (!stage || /dropped|off[ -]?market/i.test(stage) || p.stage_group === "dropped") continue;
    const city = String(p.city || id.split("-")[1]);
    const a = offMapRows.get(id) ?? layoutAssessment(id);
    const view = triage(a?.row);
    const summary = (p.screening as ScreenSummary | undefined) || screenSummary(city,input,view,p);
    const {priority,instruction} = summary;
    const extra=financeVisible && !mapped.has(id)?await unmappedChargingSite(id,stage,offMapCatalog,{row:a?.row,current:resolved?.observationsAvailable ?? false,browserReview:resolved?.browserReviews.get(id)}):null;
    const charging=financeVisible ? (p as unknown as DealProps).charging ?? (extra?summarize(extra,sourceRevision(extra,assumptions),active?.get(id),assumptions):undefined) : undefined;
    const priced = mapped.has(id) ? deal : extra;
    const asking = financeVisible && priced ? askingView(priced).text : undefined;
    const registered = register?.sites[id];
    const visitPrice = financeVisible && priced ? acquisitionPrice(priced) : undefined;
    const price = visitPrice?.primary;
    const point = financeVisible ? measureVisitServiceArea(areas,city,mapped.get(id),parcels) : undefined;
    const frame = financeVisible && !point ? reviewedVisitFrame(id,city,registered?.coverage,layoutAssessment(id),
      mapped.has(id) ? mappedReviews?.get(id) : offMapRows.get(id),deal) : undefined;
    const envelope = frame ? measureVisitFrameArea(areas,city,frame.bounds) : undefined;
    const measured = point ?? envelope;
    const outside = measured ? measured.serviceArea === "outside" : undefined;
    const visitFacts: VisitSourceFacts | undefined = financeVisible ? {
      serviceArea: measured?.serviceArea, recordedServiceArea: deal.service_area_class,
      serviceAreaMethod: point ? "map-pin" : envelope ? "reviewed-frame" : undefined,
      serviceAreaDistanceMi: point?.serviceAreaDistanceMi, serviceAreaDistanceRangeMi: envelope?.serviceAreaDistanceRangeMi,
      serviceAreaFrame: envelope ? frame : undefined, serviceAreaPolygon: measured?.serviceAreaPolygon,
      insideOrNear: measured ? !outside : undefined, businessType: deal.business_type || a?.row.segment || input?.segment,
      land: input?.land ?? (deal.kind === "land" ? true : undefined), operating: input?.operating, listed: deal.listed,
      listingRemoved: deal.listing_removed, unavailable: input?.unavailable, controlBlocked: input?.control,
      outside, priceKind: price?.kind, priceConflict: visitPrice?.conflict, comparableAsk: visitPrice?.comparable,
      recordedBlocker: summary.origin === "Recorded blocker" ? instruction : undefined, sourceUrl: price?.source ?? undefined,
      currentOffer: !visitPrice?.conflict && !deal.listing_removed && !input?.unavailable &&
        (deal.listed === true || Boolean(price?.date && price.source && price.kind === "property")) ? true : undefined,
    } : undefined;
    const filedDisposition = registered?.primary.disposition;
    const visitHold = financeVisible ? (
      (deal.listing_removed && "Confirm the offering is available before requesting a visit.") ||
      (input?.land && "Land acquisitions are paused.") ||
      (!isOperatingMarket(city) && "Confirm a documented market exception.") ||
      (deal.pendingDrop && "Resolve the pending drop proposal before booking.") ||
      (filedDisposition === "Suggest drop" && "Resolve the filed drop recommendation before booking.") ||
      (filedDisposition === "Hold" && (registered?.primary.next || "Resolve the filed hold before booking.")) ||
      (visitPrice?.conflict && "Resolve the conflicting seller quotes before booking.") ||
      (["withdrawn", "historical"].includes(visitPrice?.primary?.kind ?? "") && "Verify the active offering with the seller before booking.") ||
      (deal.chargingHold && deal.chargingHold !== chargingHold(input) ? deal.chargingHold : undefined) ||
      chargingHold(input ? {...input, outside:false} : undefined)
    ) : undefined;
    const visitContact = financeVisible ? [deal.broker, deal.firm].filter(Boolean).join(" · ") || undefined : undefined;
    rows.push({id,visitFacts,visitHold,visitContact,pipelineTrack:pipelineTrack(opportunities?.sites[id]?.primary.disposition),charging,asking,chargingSpace:financeVisible ? priced?.chargingSpace : undefined,
      pendingDrop:financeVisible ? deal.pendingDrop : undefined,review:deal.opportunityReview ?? acquisitionReview(register?.sites[id], {...extra, stage, charging}),city,name:String(p.name || p.address || register?.sites[id]?.name || id),mapped:Boolean(mapped.get(id)?.geometry),hasRecord:mapped.has(id),stage,mirrorStage:input?.stage || "",
      research:evidence?.get(id),priority,instruction,geometry:!a && typeof input?.recorded === "number" ? input.recorded+" stalls in the workbook" : view.baseline,option:summary.fit || view.finding || view.focus,assessed:Boolean(a),evidenceDate:a?.reviewedOn || "",
      section:input?.section || (input ? "Missing section" : "Workbook input unavailable"),amount:financeVisible && !charging?.fitReview ? input?.screen ?? null : null,
      readiness:charging?.fitReview ? charging.fitReview.status==="insufficient" ? "Too little space" : "Stall count unverified" : investmentScreen(input,financeVisible),financeVisible,quickLube:(input?.segment || a?.row.segment || "").toLowerCase().includes("lube") });
  }
  const activeIds = new Set(rows.map(r => r.id));
  if (financeVisible && actionsEnabled()) {
    // A failed read leaves the checks unverified. Keep the visitor's choice and booking out of the ranking.
    const visits = visitSnapshot ?? await withSql(sql => readNativeVisits(sql)).catch(() => undefined);
    for (const row of rows) {
      const evidence = visits?.[row.id]?.evidence;
      if (evidence && isActiveChargingVisit(row)) row.visitEvidence = evidence;
    }
  }
  const filed = Object.entries(register?.sites ?? {}).filter(([id]) => !activeIds.has(id))
    .map(([id,review]) => {
      const stage = stages.get(id) || "Stage unavailable";
      return {id, city:id.split("-")[1], stage, review:reviewAtStage(review, stage, reasons.get(id))!,
        decisionReason:reasons.get(id), hasRecord:mapped.has(id)};
    });
  return {rows,filed,visitRecommendations:financeVisible ? recommendVisits(rows) : undefined,
    registerUrl:register?.register,mismatches,hasInputs:Boolean(raw)};
}
