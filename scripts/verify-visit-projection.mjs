import { isDeepStrictEqual } from "node:util";
import * as nativeOffer from "../lib/charging/acquisitionOffer.ts";
import * as nativeLedger from "../lib/charging/screenLedger.ts";
import * as nativeWorking from "../lib/charging/workingLayout.ts";
import * as nativeUtility from "../lib/charging/utility.ts";
import * as nativeFrameEvidence from "../lib/selection/visitFrameEvidence.ts";
import * as nativeAssessments from "../lib/spaces/assessmentLoad.ts";
import * as nativeReach from "../lib/selection/visitServiceArea.ts";
import * as nativeRecommendations from "../lib/selection/visitRecommendations.ts";
import * as visitDecisions from "../lib/selection/nativeVisit.ts";

const offerModel = nativeOffer.default ?? nativeOffer;
const ledgerModel = nativeLedger.default ?? nativeLedger;
const workingModel = nativeWorking.default ?? nativeWorking;
const finite = n => Number.isFinite(n) ? n : null;
const evidence = nativeFrameEvidence.default ?? nativeFrameEvidence;
const assessment = nativeAssessments.default ?? nativeAssessments;
const reach = nativeReach.default ?? nativeReach;
const utility = nativeUtility.default ?? nativeUtility;
const recommendations = nativeRecommendations.default ?? nativeRecommendations;
const decisions = visitDecisions.default ?? visitDecisions;
const asJson = value => JSON.parse(JSON.stringify(value));

// Resolve each displayed scenario to its own physical footprint and ledger.
export function alternativesMatch(visit, row) {
  if (visit.sourceRevision !== (row.charging?.sourceRevision ?? null)
    || visit.layoutRevision !== (row.chargingSpace?.revision ?? null)) return false;
  const footprints = row.chargingSpace?.layouts ?? [];
  const estimate = row.charging?.preliminary;
  const priced = estimate?.layouts ?? [];
  const grid = row.charging?.grid;
  const scoped = grid && priced.length ? utility.compareUtility(utility.utilityLayouts(estimate), grid).rows : [];
  const priceRows = scoped.length ? scoped : offerModel.workbookOfferRows(estimate);
  const keys = new Set();
  return visit.alternatives.every(alternative => {
    if (keys.has(alternative.key)) return false;
    keys.add(alternative.key);
    const footprint = footprints.find(layout => layout.mixId === alternative.footprintId && layout.stalls === alternative.stalls);
    if (!footprint || footprint.accessConflict || footprint.groundFit?.status === "hold") return false;
    const supported = footprint.groundFit ? Math.min(footprint.stalls, footprint.groundFit.low) : null;
    if (alternative.supportedStalls !== supported
      || alternative.conditionalStalls !== (supported === null ? null : footprint.stalls - supported)) return false;
    // A shared comparison has its own signed terms and two budgets. It has
    // no preliminary screen index, even when another drawing has the same size.
    const working = row.charging?.workingLayout;
    if (alternative.working) {
      if (working?.status !== "priced" || !workingModel.verifyWorkingPair(working)
        || working.layoutRevision !== visit.layoutRevision || alternative.screenIndex !== undefined
        || working.mixId !== footprint.mixId || working.stalls !== footprint.stalls
        || !isDeepStrictEqual(working.parts, footprint.parts)) return false;
      const offer = row.charging.offerCase?.key === "working/" + working.mixId ? row.charging.offerCase : undefined;
      return alternative.terms === "purchase" && alternative.condition === working.condition
        && alternative.price === working.price && alternative.priceBasis === working.ledger.priceBasis
        && alternative.sourceUrl === working.source && alternative.priceDate === working.asOf
        && alternative.conversionCost === working.conversionCost && alternative.displacedIncome === working.annualDisplaced
        && alternative.retainedCash === working.retainedCash && alternative.netCashCredit === working.retainedCash - working.annualDisplaced
        && alternative.baseUtility === working.baseUtility && alternative.highUtility === (working.higherUtility ?? working.baseUtility * 1.5)
        && alternative.baseCost === working.baseCost && alternative.highCost === working.higherCost
        && alternative.benchmark === working.benchmark && alternative.offerTier === offer?.tier && alternative.offerPrice === offer?.offer
        && alternative.basePriceCeiling === offer?.central.ceiling && alternative.highPriceCeiling === offer?.high.ceiling;
    }
    if (working?.mixId === footprint.mixId || alternative.condition !== footprint.condition) return false;
    if (alternative.screenIndex === undefined) {
      return alternative.conversionCost === (footprint.conversionCost ?? null)
        && alternative.displacedIncome === (footprint.lostAnnualCash ?? null) && alternative.netCashCredit == null
        && [alternative.baseCost, alternative.highCost, alternative.price, alternative.benchmark,
        alternative.retainedCash, alternative.baseUtility, alternative.highUtility].every(amount => amount === null)
        && alternative.basePriceCeiling == null && alternative.highPriceCeiling == null && alternative.offerPrice == null && alternative.offerTier == null;
    }
    const index = alternative.screenIndex;
    const layout = priced[index];
    if (!Number.isInteger(index) || index < 0 || !layout || layout.mixId !== alternative.footprintId
      || layout.stalls !== alternative.stalls || layout.ledger.hypothetical) return false;
    const {ledger, base, downside} = layout;
    const costs = scoped[index];
    const priceRow = priceRows[index];
    if (!priceRow) return false;
    const missing = ledger.allocationNeeded ?? [];
    const modeledInput = (field, recorded, physical) => {
      const value = finite(ledger.inputs[field]);
      return missing.includes(field) || value == null ? null :
        value !== 0 || recorded === true || (recorded == null && physical === 0) ? value : null;
    };
    const accounting = ledgerModel.screenLedger(ledger).costs;
    const netCash = missing.length ? null : finite(-(accounting.cash + accounting.displaced));
    const baseCost = missing.length ? null : finite(costs ? costs.priceCentral : base.perCharge);
    const highCost = missing.length ? null : finite(costs ? costs.priceHigh : downside.perCharge);
    const offer = baseCost != null && highCost != null && row.charging?.offerCase?.key === String(index)
      ? row.charging.offerCase : undefined;
    if (alternative.offerPrice !== offer?.offer || alternative.offerTier !== offer?.tier) return false;
    return alternative.baseCost === baseCost && alternative.highCost === highCost
      && alternative.conversionCost === modeledInput("conversion", ledger.conversionRecorded, footprint.conversionCost)
      && alternative.displacedIncome === modeledInput("displaced", ledger.displacedRecorded, footprint.lostAnnualCash)
      && (alternative.netCashCredit ?? null) === netCash
      && alternative.price === ledger.inputs.price && alternative.terms === ledger.terms
      && alternative.priceBasis === (ledger.priceBasis ?? null) && alternative.retainedCash === finite(ledger.inputs.cash)
      && alternative.sourceUrl === (ledger.source ?? null) && alternative.priceDate === (ledger.date ?? null)
      && alternative.benchmark === (ledger.proxy ?? null)
      && alternative.basePriceCeiling === (baseCost == null ? null : offerModel.offerPointAtUtility(priceRow, priceRow.central)?.ceiling ?? null)
      && alternative.highPriceCeiling === (highCost == null ? null : offerModel.offerPointAtUtility(priceRow, priceRow.high)?.ceiling ?? null)
      && alternative.baseUtility === (costs?.central ?? base.upgrade)
      && alternative.highUtility === (costs?.high ?? downside.upgrade);
  });
}

// A conditional mix may carry a utility estimate while the supported result
// and acquisition offer remain unpriced.
export function fitProjectionMatches(row) {
  const charging = row.charging;
  if (!charging?.fitReview) return true;
  if (charging.result.siteCost != null || charging.offerCase || row.review?.primary.disposition === "Shortlist") return false;
  if (!charging.utility) return true;
  return charging.fitReview.status === "unmeasured" && row.chargingSpace?.groundFit?.status === "conditional"
    && charging.utility.groundBasis === "conditional" && !charging.utility.qualifying && !charging.utility.higherQualifying;
}

// Ranked stops retain their full per-market order. A human choice never creates a rank.
export function visitRanksMatch(visits) {
  const nextRank = new Map();
  for (const visit of visits) {
    if (visit.status === "recommended") {
      const expected = (nextRank.get(visit.city) ?? 0) + 1;
      if (visit.rank !== expected) return false;
      nextRank.set(visit.city, expected);
    } else if (!["evidence-needed", "hold"].includes(visit.status) || visit.rank !== null) {
      return false;
    }
  }
  return true;
}

function decisionsMatch(preferences) {
  if (!preferences?.visits || typeof preferences.visits !== "object" || Array.isArray(preferences.visits)
    || typeof preferences.canChoose !== "boolean" || typeof preferences.canCoordinate !== "boolean"
    || (preferences.canCoordinate && !preferences.canChoose)) return false;
  return Object.entries(preferences.visits).every(([siteId, record]) => {
    if (record?.siteId !== siteId || !Number.isSafeInteger(record.version) || record.version < 1 ||
        (!record.choice && !record.booking && !record.evidence)) return false;
    // A missing register entry is the untouched, version-zero default. Saved choices
    // and broker dates must retain their own actor and valid native command shape.
    return ["choice", "booking", "evidence"].every(section => {
      const part = record[section];
      if (section==="evidence" && part===undefined) return true;
      if (part === null) return section!=="evidence";
      if (typeof part !== "object" || !part) return false;
      const {actor, updatedAt, ...fields} = part;
      if (section==="evidence") {
        if (!Number.isSafeInteger(fields.version) || fields.version < 1 || fields.version > record.version) return false;
        delete fields.version;
      }
      if (section==="booking" && fields.evidenceVersion!==undefined) {
        if (!Number.isSafeInteger(fields.evidenceVersion) || fields.evidenceVersion<1 ||
          !record.evidence || fields.evidenceVersion>record.evidence.version) return false;
        delete fields.evidenceVersion;
      }
      return typeof actor === "string" && !!actor.trim() && Number.isFinite(Date.parse(updatedAt)) &&
        decisions.nativeVisitCommand.safeParse({siteId, expectedVersion:record.version-1, [section]:fields}).success;
    });
  });
}

export function nativeVisitsMatch(selection, mapDeals, preferences) {
  const {rows, filed, visitRecommendations: visits} = selection;
  if (!Array.isArray(visits) || "fieldVisitSource" in selection || "unmatchedFieldVisits" in selection) return false;
  const retired = entry => entry && "fieldVisit" in entry;
  if (rows.some(row => retired(row) || retired(row.review)) || filed?.some(row => retired(row.review))
    || [...mapDeals.values()].some(deal => retired(deal) || retired(deal.opportunityReview))) return false;
  if (!decisionsMatch(preferences) || !visitRanksMatch(visits)) return false;
  for (const row of rows) {
    const active=row.financeVisible && row.pipelineTrack==="charging" && ["PHX","MIA","LAS"].includes(row.city) && !row.visitFacts?.land;
    if (!isDeepStrictEqual(row.visitEvidence, active ? preferences.visits[row.id]?.evidence : undefined)) return false;
  }
  if (!isDeepStrictEqual(visits, asJson(recommendations.recommendVisits(rows)))) return false;
  const byId = new Map(rows.filter(row => row.financeVisible).map(row => [row.id, row]));
  const seen = new Set();
  for (const visit of visits) {
    const row = byId.get(visit.siteId);
    if (!row || seen.has(visit.siteId) || visit.city !== row.city || !alternativesMatch(visit, row)) return false;
    const deal = mapDeals.get(visit.siteId);
    if (deal && !alternativesMatch(visit, deal)) return false;
    seen.add(visit.siteId);
  }
  return seen.size === byId.size;
}

// The expected frame is derived from the private generated register and
// spatial snapshot, then bound to the independent current space-review API.
export async function readCanonicalVisitFrames(rows, features, areas, parcels, register, layouts, read) {
  const frames = new Map();
  if (layouts?.version !== 1 || !/^\d{4}-\d\d-\d\d$/.test(layouts.reviewedOn ?? "")) return frames;
  const byId = new Map(features.map(f=>[f.properties?.deal_id,f]));
  const candidates = rows.flatMap(row => {
    const coverage = register.sites[row.id]?.coverage;
    const site = byId.get(row.id);
    if (!row.financeVisible || coverage?.countyStatus !== "Address matched" || !coverage.countySource ||
      reach.measureVisitServiceArea(areas,row.city,site,parcels)) return [];
    const parsed = assessment.assessmentSchema.safeParse(layouts.sites?.[row.id]);
    if (!parsed.success || parsed.data.status !== "reviewed" || !parsed.data.image?.bounds) return [];
    return [{row, site, coverage, filed:{row:parsed.data, reviewedOn:parsed.data.reviewedOn ?? layouts.reviewedOn}}];
  });
  for (let offset=0; offset<candidates.length; offset+=4) {
    const checked = await Promise.all(candidates.slice(offset,offset+4).map(async ({row,site,coverage,filed}) => {
      const result = await read("/api/data/space-options?site="+encodeURIComponent(row.id));
      if (!result.ok) return false;
      const {assessment: current} = await result.json();
      const proof = evidence.reviewedVisitFrame(row.id,row.city,coverage,filed,current,site?.properties ?? {});
      if (proof) frames.set(row.id,proof);
      return true;
    }));
    if (checked.some(ok=>!ok)) return null;
  }
  return frames;
}

export function visitReachMatches(rows, mapFeatures, areas, parcels, frames=new Map()) {
  if (!areas?.features?.length || !frames) return false;
  const byId = new Map(mapFeatures.filter(f=>f.properties?.kind === "pipeline").map(f=>[f.properties.deal_id,f]));
  const near = (a,b) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a-b)<0.000001;
  return rows.filter(row => row.financeVisible).every(row => {
    const map = byId.get(row.id);
    const point = reach.measureVisitServiceArea(areas,row.city,map,parcels);
    const facts = row.visitFacts;
    if (!facts || (map && (facts.recordedServiceArea ?? null) !== (map.properties.service_area_class ?? null))) return false;
    if (point) return facts.serviceAreaMethod === "map-pin" && facts.serviceArea === point.serviceArea
      && facts.serviceAreaPolygon === point.serviceAreaPolygon && near(facts.serviceAreaDistanceMi,point.serviceAreaDistanceMi)
      && facts.serviceAreaDistanceRangeMi == null && facts.serviceAreaFrame == null;
    const proof = frames.get(row.id);
    const envelope = proof && reach.measureVisitFrameArea(areas,row.city,proof.bounds);
    if (!envelope) return facts.serviceArea == null && facts.serviceAreaDistanceMi == null && facts.serviceAreaPolygon == null
      && facts.serviceAreaMethod == null && facts.serviceAreaDistanceRangeMi == null && facts.serviceAreaFrame == null;
    const range = facts.serviceAreaDistanceRangeMi;
    return facts.serviceAreaMethod === "reviewed-frame" && facts.serviceAreaDistanceMi == null && Array.isArray(range) && range.length === 2
      && isDeepStrictEqual(facts.serviceAreaFrame,asJson(proof)) && facts.serviceArea === envelope.serviceArea
      && facts.serviceAreaPolygon === envelope.serviceAreaPolygon && range.every((v,i)=>near(v,envelope.serviceAreaDistanceRangeMi[i]));
  });
}
