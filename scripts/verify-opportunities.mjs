import { existsSync, readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import shortlist from "../lib/selection/acquisitionShortlist.ts";
import opportunity from "../lib/selection/opportunity.ts";
import { EditorReadError, editorProjectionsMatch } from "./verify-opportunity-editors.mjs";
import { fitProjectionMatches, nativeVisitsMatch, readCanonicalVisitFrames, visitReachMatches } from "./verify-visit-projection.mjs";
import { signedInReleaseReader } from "./verify-space-layouts.mjs";

const path = "data/generated/opportunity-reviews.json";
async function verifyOpportunities() {
  if (!existsSync(path)) throw Error("The generated opportunity register is missing.");
  let expected;
  try { expected = opportunity.parseOpportunities(JSON.parse(readFileSync(path, "utf8"))); }
  catch { throw Error("The opportunity register failed validation. Check roles, dates, ranks, review fields and site IDs."); }
  const count = Object.keys(expected.sites).length;
  if (process.argv.includes("--live")) {
    const areas = JSON.parse(readFileSync("data/generated/areas.geojson", "utf8"));
    const parcelsPath = "data/generated/parcels.geojson";
    const parcels = existsSync(parcelsPath) ? JSON.parse(readFileSync(parcelsPath, "utf8")) : undefined;
    const layoutPath = "data/generated/space-layouts.json";
    const layouts = existsSync(layoutPath) ? JSON.parse(readFileSync(layoutPath,"utf8")) : undefined;
    const read = await signedInReleaseReader(process.env.E2E_BASE_URL || "https://distributedsites.com", {
      username: process.env.E2E_USERNAME, password: process.env.E2E_PASSWORD,
    }, 45000, 90000);
    let verified = false;
    let coverage;
    for (let attempt = 0; attempt < 5 && !verified; attempt++) {
      if (attempt) await sleep(15000);
      const [portfolio, map, visitState] = await Promise.all([
        read("/api/data/selection-review"), read("/api/data/deals"), read("/api/actions/field-visits"),
      ]);
      if (!portfolio.ok || !map.ok || !visitState.ok) continue;
      const selection = await portfolio.json();
      const {rows, filed, registerUrl, visitRecommendations} = selection;
      const preferences = await visitState.json();
      const {features} = await map.json();
      const mapDeals = new Map(features.filter(f => f.properties?.kind === "pipeline").map(f => [f.properties.deal_id, f.properties]));
      const frames = await readCanonicalVisitFrames(rows,features,areas,parcels,expected,layouts,read);
      const visitsMatch = nativeVisitsMatch(selection, mapDeals, preferences) && visitReachMatches(rows, features, areas, parcels,frames);
      const projectionsMatch = rows.every(row => {
        const deal = mapDeals.get(row.id);
        const filed = row.review?.workingLayout, applied = row.charging?.workingLayout;
        if (filed && row.charging && (!applied ||
          !Object.entries(filed).every(([key, value]) => isDeepStrictEqual(applied[key],value)))) return false;
        if (!deal) return !row.hasRecord;
        return (row.pipelineTrack==="service") === (expected.sites[row.id]?.primary.disposition === "Service diligence")
          && row.pipelineTrack === deal.pipelineTrack
          && isDeepStrictEqual(row.review,deal.opportunityReview)
          && isDeepStrictEqual(row.charging?.preliminary,deal.charging?.preliminary)
          && isDeepStrictEqual(row.charging?.workingLayout,deal.charging?.workingLayout)
          && isDeepStrictEqual(row.charging?.offerCase,deal.charging?.offerCase)
          && isDeepStrictEqual(row.chargingSpace, deal.chargingSpace)
          && row.charging?.sourceRevision === deal.charging?.sourceRevision
          && row.charging?.selected === deal.charging?.selected
          && row.charging?.result?.siteCost === deal.charging?.result?.siteCost
          && row.pendingDrop === deal.pendingDrop;
      });
      const live=rows.filter(r=>r.pipelineTrack==="charging");
      const examples=new Map();
      for(const row of live.filter(r=>r.charging)){
        const lead=row.charging.preliminary?.layouts?.[0];
        const kind=row.charging.selected ? "selected" : lead?.ledger?.validation ? (lead.ledger.hypothetical ? "assumed fit" : "conditional terms") : lead ? "assessed" : "unpriced";
        if(!examples.has(kind)) examples.set(kind,row);
        const tier=row.charging.offerCase?.tier;
        if(tier && !examples.has(tier)) examples.set(tier,row);
      }
      const editorsMatch = await editorProjectionsMatch(examples.values(), read);
      const acquisitionShortlist = live.filter(row => row.review?.primary.disposition === "Shortlist");
      coverage = {
        currentVisitAreaByPin:rows.filter(row=>row.visitFacts?.serviceAreaMethod==="map-pin").length,
        currentVisitAreaByFrame:rows.filter(row=>row.visitFacts?.serviceAreaMethod==="reviewed-frame").length,
        currentVisitAreaMeasured: rows.filter(row=>row.visitFacts?.serviceAreaPolygon).length,
        currentVisitAreaUnmeasured: rows.filter(row=>row.financeVisible && !row.visitFacts?.serviceAreaPolygon).length,
        nativeVisitSites: visitRecommendations?.length ?? 0,
        nativeVisitAlternatives: visitRecommendations?.reduce((count, visit) => count + visit.alternatives.length, 0) ?? 0,
        drawnChargingSites:live.filter(r=>r.chargingSpace?.layouts?.some(l=>l.system)).length,
        pricedChargingSites:live.filter(r=>r.charging?.preliminary?.layouts?.length).length,
        conditionalChargingSites:live.filter(r=>r.charging?.preliminary?.layouts?.[0]?.ledger?.validation).length,
        assumedFitChargingSites:live.filter(r=>r.charging?.preliminary?.layouts?.[0]?.ledger?.hypothetical).length,
        systemChargingCombinations:live.reduce((n,r)=>n+(r.chargingSpace?.layouts?.filter(l=>l.system).length??0),0),
        editorCasesChecked:examples.size,
        activeWithEvidence: rows.filter(r => r.review?.coverage).length,
        footprintScenarios: rows.reduce((n, r) => n + (r.review?.coverage?.cases?.length || 0), 0),
        activeWithoutReview: rows.filter(r => !r.review).length,
        activeWithNextDecision: rows.filter(r => r.review?.primary.next?.trim()).length,
        activeSites: rows.filter(r=>r.pipelineTrack==="charging").length,
        activeShortlist: acquisitionShortlist.length,
        conditionalShortlist: acquisitionShortlist.filter(row => row.review.shortlistConcern).length,
        priceDependent: acquisitionShortlist.filter(row => row.charging?.offerCase?.tier === "negotiated").length,
        lowerUtilityDependent: acquisitionShortlist.filter(row => row.charging?.offerCase?.tier === "lower-utility").length,
        shortlistVisitPlans: acquisitionShortlist.filter(row => row.review.visitPlan).length,
        shortlistWithoutRecordedOwner: acquisitionShortlist.filter(row => !row.review.primary.owner).length,
        shortlistWithoutRevisitDate: acquisitionShortlist.filter(row => !row.review.primary.revisitOn).length,
        staleSelectedChargingCases: live.filter(row => row.charging?.selected && row.charging.stale).length,
        serviceDiligence: rows.filter(r => r.review?.primary.disposition === "Service diligence").length,
        recommendedDrops: rows.filter(r => r.review?.primary.disposition === "Suggest drop").length,
        filedOutsideActive: filed?.length,
      };
      const actual = new Map([...rows, ...(filed || [])].filter(r => r.review).map(r => [r.id, r]));
      const activeRows = new Map(rows.map(r => [r.id,r]));
      function projected(id, review, stage, reason) {
        const raw = opportunity.reviewAtStage(review, stage || "", reason);
        return activeRows.has(id) ? shortlist.acquisitionReview(raw,mapDeals.get(id) ?? activeRows.get(id)) : raw;
      }
      verified = live.every(r => !r.charging?.preliminary?.layouts?.some(l => l.ledger.hypothetical) &&
        fitProjectionMatches(r)) &&
        visitsMatch && projectionsMatch && editorsMatch && new Set(rows.map(r => r.id)).size === rows.length &&
        actual.size === count && registerUrl === expected.register &&
        Object.entries(expected.sites).every(([id, site]) => isDeepStrictEqual(projected(id, site, actual.get(id)?.stage, actual.get(id)?.decisionReason),actual.get(id)?.review)) &&
        features.every(({properties:p}) => p.kind !== "pipeline" || isDeepStrictEqual(projected(p.deal_id,expected.sites[p.deal_id], p.stage, p.decision_reason || p.chips?.find(c => c.family === "drop_reason")?.label),p.opportunityReview));
    }
    if (!verified) {
      process.exitCode = 46;
      throw Error("Signed-in acquisition or visit readback did not match the current register, native layouts and charging cases.");
    }
    console.log(JSON.stringify(coverage));
  }
  console.log("Verified opportunity register sites:", count);
}

try {
  await verifyOpportunities();
} catch (error) {
  process.exitCode = error instanceof EditorReadError ? 45 : (process.exitCode || 1);
  console.error(error);
}
