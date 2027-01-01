import { acquisitionReview } from "@/lib/selection/acquisitionShortlist";
import type { ActionRole } from "@/lib/actions/roles";
import { NextResponse } from "next/server";
import { catalogPowerRecords } from "@/lib/powerLinkIndex";
import type { DealProps, SiteProps } from "@/lib/types";
import { actionsEnabled, withSql } from "@/lib/actions/db";
import { createHash } from "node:crypto";
import { resolveSpaceAssessments } from "@/lib/spaces/portfolioLoad";
import { photoReviewDeferred } from "@/lib/spaces/groundLocation";
import { withDeferredPhotos } from "@/lib/photos";
import type { Assessment } from "@/lib/spaces/options";
import type { SpaceAssessment } from "@/lib/spaces/spacePortfolio";
import { triage } from "@/lib/spaces/triage";
import { chargingHold,screenSummary, type Inputs } from "@/lib/selection/screen";
import { readGeneratedOptional } from "@/lib/snapshot/read";
import { mapCatalog } from "@/lib/spaces/mapCatalogLoad";
import { canAssessDistributedDeal, operatingReviewEnabled } from "@/lib/selection/operatingReviewNote";
import { pipelineTrack } from "@/lib/selection/pipelineTrack";
import { reviewAtStage } from "@/lib/selection/opportunity";
import { opportunityRegister } from "@/lib/selection/opportunityLoad";
import { selectionResearch } from "@/lib/selection/researchLoad";
import { purchaseFile } from "@/lib/purchaseReviewLoad";
import { selectedCases,sourceRevision } from "@/lib/charging/source";
import { summarize } from "@/lib/charging/summary";
import { loadDecisionLayouts } from "@/lib/charging/decisionLayoutsLoad";
import { loadCommsSnapshot } from "@/lib/commsLoad";
import { brokerAskFromComms, brokerAsksFromComms, commsDateForAmount, contactFromComms } from "@/lib/visitDisplay";
import { loadFinancialPanel } from "@/lib/financialsLoad";
import { pipelineFit } from "@/lib/spaces/pipelineFit";
import { checkSpaceFit } from "@/lib/spaces/fitCheck";
import { canReadFinancials } from "@/lib/agent/access";
import { attachPackageHrefs } from "@/lib/financials";
import { packageHrefMap } from "@/lib/financialsLoad";
import { isSession, privateHeaders, requireUser } from "@/lib/guard";
import { overlayDeals } from "@/lib/nda";
import { loadNdaSnapshot } from "@/lib/ndaLoad";
import { withPricing } from "@/lib/pricingLoad";
import { overlayHeldStages } from "@/lib/changes/heldStage";
import { overlayComms, overlayDealStages, readDeals } from "@/lib/changes/read";
import { brokerContactFromSheet } from "@/lib/brokerSheet";
import { overlayStageFile } from "@/lib/stageOverlayLoad";
import { omitProtectedDeals, omitProtectedSites } from "@/lib/protectedSite";
import { workbookSizeReview } from "@/lib/charging/fitEvidence";
import { loadSuggestedDrops, withSuggestedDrops } from "@/lib/suggestedDrop";
import { redactGmailPayload } from "@/lib/displayText";
import { overlayDealChips } from "@/lib/tags/read";

export async function GET() {
  const session = await requireUser();
  if (!isSession(session)) return session;
  console.info(JSON.stringify({ event: "data", user: session.u, part: "deals" }));
  return NextResponse.json(await loadMapDeals(session.actionRole), { headers: privateHeaders });
}

async function readMapFeatures(role: ActionRole) {
  const deals = await readDeals();
  const staged = await overlayHeldStages(await overlayDealStages(await overlayStageFile(overlayDeals(deals, loadNdaSnapshot()), "deal")), "deal");
  const suggestions = loadSuggestedDrops();
  const workbookSizeIds = new Set(suggestions.filter(row => row.reason === "Lot too small").map(row => row.id));
  const dropped = withSuggestedDrops(staged, suggestions);
  const chipped = await overlayDealChips(dropped, true);
  const features = omitProtectedDeals(attachPackageHrefs(chipped.features || [], packageHrefMap(), canReadFinancials(role)).map((feature) => withPricing(feature)));
  return { features, dropped, workbookSizeIds };
}

export async function loadMapDeals(role: ActionRole, includePurchase = true, reviewedForVisits?: Map<string,SpaceAssessment>) {
  const purchase = includePurchase && canReadFinancials(role) ? purchaseFile() : null;
  const allowed = includePurchase && canReadFinancials(role);
  const [{ features, dropped, workbookSizeIds }, saved, pendingDrops, captured] = await Promise.all([
    readMapFeatures(role),
    allowed ? selectedCases() : null,
    allowed && actionsEnabled() ? withSql(async sql => {
      const {rows} = await sql.query<{target_kind:string; target_id:string; reason:string}>(
        `SELECT DISTINCT ON (target_kind, target_id) target_kind, target_id, reason FROM suggestions
         WHERE field_name = 'proposed_next_step' AND detail = 'knock_off'
           AND status = 'open' AND done_at IS NULL
         ORDER BY target_kind, target_id, created_at DESC, id DESC`);
      return new Map(rows.map(r => [r.target_kind + ":" + r.target_id, r.reason]));
    }).catch(() => undefined) : undefined,
    allowed && actionsEnabled() ? withSql(async sql => {
      const result = await sql.query<{site_id:string}>("SELECT DISTINCT site_id FROM pnl_lines WHERE deleted_at IS NULL AND amount IS NOT NULL AND updated_by <> 'fixture'");
      return new Set(result.rows.map(row => row.site_id));
    }).catch(() => null) : null,
  ]);
  const reviews = opportunityRegister()?.sites;
  const research = allowed ? selectionResearch() : null;
  // Use the reviewed outlines, including edits made on the main map. A changed
  // shape invalidates the scenario that referred to the previous footprint.
  const resolved = await resolveSpaceAssessments(features);
  const photoHolds = new Set(resolved.entries.filter(photoReviewDeferred).map(site=>site.id));
  const assessments = new Map<string,Assessment>(resolved.entries.flatMap(site => site.assessment && site.kind === "pipeline" ? [[site.id,site.assessment.row]] : []));
  if (allowed && reviewedForVisits) {
    for (const site of resolved.entries) {
      if (site.kind === "pipeline" && site.assessment) reviewedForVisits.set(site.id,site.assessment);
    }
  }
  const outlines = await mapCatalog(features, [...assessments]);
  const bySite = new Map(outlines.sites.map(site => [site.id,site]));
  const selection = readGeneratedOptional("selection-inputs.json") as Record<string,Inputs> | undefined;
  const layouts = new Map(outlines?.reviewsAvailable ? outlines.sites.map(site => {
    const zones = site.zones.filter(zone => zone.kind !== "clear");
    const revision = createHash("sha256").update(JSON.stringify([site.revision, site.frame.id,
      site.frame, site.zones])).digest("hex").slice(0,12);
    return [site.id, { revision, zones: zones.map(zone => zone.label), stalls:zones.map(zone=>{const fit=checkSpaceFit(zone,site.frame);return ["interior","footprint","measure"].includes(fit.check)?null:fit.inside?.[0]??null;}) }] as const;
  }) : []);
  const universe=allowed ? readGeneratedOptional("sites.geojson") as {features:{properties:SiteProps}[]}|undefined : undefined;
  const powerLinks=universe && catalogPowerRecords(omitProtectedSites(universe.features).map(f=>f.properties),features.map(f=>f.properties as DealProps));
  const comms = allowed ? await overlayComms(loadCommsSnapshot()) : null;
  const commsById = new Map((comms?.rows || []).map(row => [row.comms_id, row]));
  const enriched = await Promise.all(features.map(async feature => {
    const raw = feature.properties as DealProps;
    const d = photoHolds.has(raw.deal_id) ? withDeferredPhotos(raw) : raw;
    const inputs = purchase?.sites[d.deal_id];
    if (d.kind !== "pipeline") return feature;
    const row = assessments.get(d.deal_id);
    const current = bySite.get(d.deal_id);
    const physicalRow = row?.browserFindingsOnly ? undefined : row;
    const view = triage(current && physicalRow ? {...physicalRow,zones:current.zones} : physicalRow);
    if (current && !outlines.reviewsAvailable) view.fit = "Current outline needs verification";
    const active = d.stage_group !== "dropped" && !/off[ -]?market/i.test(d.stage || "");
    const screening = active && (physicalRow || selection?.[d.deal_id]) ? screenSummary(d.city,selection?.[d.deal_id],view,d) : undefined;
    const track=pipelineTrack(reviews?.[d.deal_id]?.primary.disposition);
    const pausedOperating = operatingReviewEnabled() && selection?.[d.deal_id]?.land ? {operatingReviewPaused: true as const} : {};
    if (!allowed) return {...feature, properties:{...d, ...pausedOperating, screening,pipelineTrack:track}};
    const statementCoverage = !captured ? "unavailable" : captured.has(d.deal_id) || captured.has(d.universe_id || "") ? "present" : "empty";
    const operatingApproaches: Record<string, string[]> = {};
    const showOperating = operatingReviewEnabled() && !selection?.[d.deal_id]?.land && canAssessDistributedDeal({...d, pipelineTrack: track});
    const chargingSpace = pipelineFit(current, row, outlines.reviewsAvailable && resolved.observationsAvailable, inputs?.fit ?? d.bays_that_fit,
      showOperating ? (layout, ids) => { if (ids.length) operatingApproaches[layout] = ids; } : undefined);
    chargingSpace.revision = layouts.get(d.deal_id)?.revision ?? physicalRow?.revision;
    chargingSpace.browserReview = resolved.browserReviews.get(d.deal_id);
    const pendingDropReason = active && pendingDrops
      ? pendingDrops.get("deal:" + d.deal_id) ?? pendingDrops.get("site:" + d.universe_id) : undefined;
    const pendingDrop = active && pendingDrops ? pendingDropReason !== undefined : undefined;
    const record:DealProps={...d,...pausedOperating,pipelineTrack:track,pendingDrop,pendingDropReason,chargingSpace,chargingHold:chargingHold(selection?.[d.deal_id]),screening,statementCoverage,opportunityReview:reviewAtStage(reviews?.[d.deal_id], d.stage, d.decision_reason || d.chips?.find(c => c.family === "drop_reason")?.label),selectionResearch:research?.get(d.deal_id),...(inputs && purchase ? {purchase:{inputs,assumptions:purchase.assumptions,
      layout:layouts.get(d.deal_id)}} : {})};
    if (active && ["MIA","PHX","LAS"].includes(d.city) && !selection?.[d.deal_id]?.land) {
      if (workbookSizeIds.has(d.deal_id)) Object.assign(record, workbookSizeReview(record));
      record.charging=summarize(record,sourceRevision(record,purchase?.assumptions),saved?.get(d.deal_id),purchase?.assumptions,powerLinks?.siteFor(record));
      const spaceSite = resolved.entries.find(site => site.id === d.deal_id);
      record.charging.decisionLayouts = loadDecisionLayouts(record, row, chargingSpace, spaceSite, outlines.reviewsAvailable && resolved.observationsAvailable, purchase?.assumptions);
    }
    if (active) record.opportunityReview = acquisitionReview(record.opportunityReview, record);
    if (active && !/^dropped/i.test(d.stage || "") && record.opportunityReview?.primary.disposition === "Suggest drop") {
      record.suggested_drop = record.opportunityReview.primary.rationale;
    }
    if (Object.keys(operatingApproaches).length) record.operatingApproaches = operatingApproaches;
    if (allowed && comms) {
      const ids = comms.sites[d.deal_id] || [];
      const rows = ids.map(id => commsById.get(id)).filter((row): row is NonNullable<typeof row> => Boolean(row));
      record.brokerAsks = brokerAsksFromComms(rows);
      record.brokerAsk = brokerAskFromComms(rows);
      record.brokerContact = contactFromComms(rows);
      const contactName = record.brokerContact?.name || d.broker || "";
      if (contactName && !record.brokerContact?.email) {
        const sheetContact = await brokerContactFromSheet(contactName);
        if (sheetContact) record.brokerContact = { name: contactName, email: sheetContact.email, phone: record.brokerContact?.phone || sheetContact.phone };
      }
      for (const input of record.opportunityReview?.planningInputs ?? []) {
        if (input.kind === "Price" && !input.asOf) {
          const dated = commsDateForAmount(rows, input.value);
          if (dated) input.asOf = dated;
        }
      }
      if (record.asking_price != null && !record.asking_price_as_of) {
        const dated = commsDateForAmount(rows, record.asking_price);
        if (dated) record.asking_price_as_of = dated;
      }
    }
    if (allowed && !record.stated_cash_flow && !record.stated_cash_flow_display) {
      const panel = loadFinancialPanel(record, true);
      const figure = panel?.figures.find(item => /ebitda|sde|cash flow|earnings/i.test(item.figure + " " + item.metric) && item.text);
      const cash = panel?.headline?.text || figure?.text;
      if (cash) record.statementCash = { text: cash, source: panel?.headline?.metric || figure?.metric || "Financial statement", period: figure?.periodLabel && !/^latest$/i.test(figure.periodLabel) ? figure.periodLabel : figure?.period || "" };
    }
    return {...feature,properties:record};
  }));
  // Live decisions can change while the published workbook snapshot stays the same.
  return redactGmailPayload({ ...dropped, features: enriched });
}
