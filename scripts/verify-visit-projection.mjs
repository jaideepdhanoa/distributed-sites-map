import { isDeepStrictEqual } from "node:util";
import * as nativeOffer from "../lib/charging/acquisitionOffer.ts";
import * as nativeLedger from "../lib/charging/screenLedger.ts";
import * as nativeUtility from "../lib/charging/utility.ts";
import * as nativeReach from "../lib/selection/visitServiceArea.ts";
import * as nativeRecommendations from "../lib/selection/visitRecommendations.ts";

const offerModel = nativeOffer.default ?? nativeOffer;
const ledgerModel = nativeLedger.default ?? nativeLedger;
const finite = n => Number.isFinite(n) ? n : null;
const reach = nativeReach.default ?? nativeReach;
const utility = nativeUtility.default ?? nativeUtility;
const recommendations = nativeRecommendations.default ?? nativeRecommendations;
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
    if (!footprint || footprint.groundFit?.status === "hold") return false;
    const supported = footprint.groundFit ? Math.min(footprint.stalls, footprint.groundFit.low) : null;
    if (alternative.condition !== footprint.condition || alternative.supportedStalls !== supported
      || alternative.conditionalStalls !== (supported === null ? null : footprint.stalls - supported)) return false;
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
  if (charging.result.siteCost != null || charging.offerCase) return false;
  if (!charging.utility) return true;
  return charging.fitReview.status === "unmeasured" && row.chargingSpace?.groundFit?.status === "conditional"
    && charging.utility.groundBasis === "conditional" && !charging.utility.qualifying && !charging.utility.higherQualifying
    && row.review?.primary.disposition !== "Shortlist";
}

export function nativeVisitsMatch(selection, mapDeals, preferences) {
  const {rows, filed, visitRecommendations: visits} = selection;
  if (!Array.isArray(visits) || "fieldVisitSource" in selection || "unmatchedFieldVisits" in selection) return false;
  const retired = entry => entry && "fieldVisit" in entry;
  if (rows.some(row => retired(row) || retired(row.review)) || filed?.some(row => retired(row.review))
    || [...mapDeals.values()].some(deal => retired(deal) || retired(deal.opportunityReview))) return false;
  if (!preferences?.visits || typeof preferences.visits !== "object" || Array.isArray(preferences.visits)
    || typeof preferences.canChoose !== "boolean" || typeof preferences.canCoordinate !== "boolean") return false;
  if (!Object.entries(preferences.visits).every(([id, record]) => record?.siteId === id
    && Number.isInteger(record.version) && record.version > 0 && (record.choice || record.booking)
    && [record.choice, record.booking].every(part => !part || (part.actor && Number.isFinite(Date.parse(part.updatedAt)))))) return false;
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

export function visitReachMatches(rows, mapFeatures, areas, parcels) {
  if (!areas?.features?.length) return false;
  const byId = new Map(mapFeatures.filter(f=>f.properties?.kind === "pipeline").map(f=>[f.properties.deal_id,f]));
  return rows.filter(row => row.financeVisible).every(row => {
    const map = byId.get(row.id);
    const measured = reach.measureVisitServiceArea(areas,row.city,map,parcels);
    const facts = row.visitFacts;
    if (!facts || (map && (facts.recordedServiceArea ?? null) !== (map.properties.service_area_class ?? null))) return false;
    if (!measured) return facts.serviceArea == null && facts.serviceAreaDistanceMi == null && facts.serviceAreaPolygon == null;
    return facts.serviceArea === measured.serviceArea && facts.serviceAreaPolygon === measured.serviceAreaPolygon
      && Number.isFinite(facts.serviceAreaDistanceMi) && Math.abs(facts.serviceAreaDistanceMi-measured.serviceAreaDistanceMi) < 0.000001;
  });
}
