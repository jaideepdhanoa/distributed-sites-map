import { serviceAreaChip, serviceAreaShort } from "./cardStatus";
import { measuredLayouts } from "./charging/fitEvidence";
import { spareTier } from "./filter";
import { displayAddress, folderHref, leadSourceLine, listingHref } from "./format";
import { capacitySummary, factsForDeal, factsForSite, listScoreText, spareLandSqft, vehiclesPerDay } from "./keyNumbers";
import { stageDetail, tierLabel } from "./labels";
import { countyCheck, UNIVERSE_STAGE_LABEL } from "./listLook";
import { ndaChip } from "./nda";
import type { StoredScoreInput } from "./scoreDisplay";
import { askingView } from "./selection/acquisitionPrice";
import type { SiteProps, DealProps, UnscreenedFeature } from "./types";

export type ListRow = {
  id: string;
  site: string;
  type: string;
  city: string;
  stage: string;
  score: string;
  county?: string;
  countyNote?: string;
  stageGroup?: string;
  stageDetail?: string;
  universeOnly?: boolean;
  landPaused?: boolean;
  scoreInput?: StoredScoreInput | null;
  tier: string;
  spare: string;
  parcel?: string;
  drawnStalls?: number | null;
  grade: string;
  zoning: string;
  traffic: string;
  listed: string;
  lead: string;
  nda?: string;
  ndaId?: string;
  near?: string;
  nearShort?: string;
  address?: string;
  listingUrl?: string;
  folderUrl?: string;
  packageUrl?: string;
  lng?: number;
  lat?: number;
};

type Point = [number, number] | null | undefined;
type ReachRecord = Pick<DealProps, "service_area_class" | "service_area_distance_mi">;

function nearLabels(record?: ReachRecord | null) {
  const nearby = record?.service_area_class === "near_0_5" || record?.service_area_class === "near_5_10";
  return nearby ? { near: serviceAreaChip(record), nearShort: serviceAreaShort(record) } : { near: "", nearShort: "" };
}

function pointOf(point: Point): { lng?: number; lat?: number } {
  if (!point || !Number.isFinite(point[0]) || !Number.isFinite(point[1])) return {};
  return { lng: point[0], lat: point[1] };
}

type SiteEvidence = {
  deal?: DealProps;
  // Workbook order determines the source label when several offers refer to one parcel.
  firstMatchingDeal?: DealProps;
  land: boolean;
  point: Point;
};

function siteTypeLabel(site: SiteProps, land: boolean, sourceDeal?: DealProps): string {
  if (!land) return site.business_type || "Car wash";
  const type = String(sourceDeal?.business_type || "").trim();
  return type && type.toLowerCase() !== "car wash" ? type : "Land";
}

function highestDrawnStalls(deal: DealProps) {
  const layouts = measuredLayouts(deal);
  return layouts.length ? Math.max(...layouts.map(layout => layout.stalls)) : null;
}

export function siteListRow(site: SiteProps, { deal, firstMatchingDeal, land, point }: SiteEvidence): ListRow {
  const price = site.listed && site.asking_price_display ? `${site.asking_price_display}${site.asking_price_source ? ` · ${site.asking_price_source}` : ""}` : "";
  const county = countyCheck(site);
  const pipeline = Boolean(deal && (deal.kind === "pipeline" || deal.kind === "land") && deal.stage_group);
  return {
    id: site.site_id,
    site: site.name && site.name.trim().toLowerCase() !== (site.address || "").trim().toLowerCase() ? site.name : displayAddress(site.address) || site.site_id,
    type: siteTypeLabel(site, land, firstMatchingDeal),
    city: site.city,
    stage: pipeline && deal ? (deal.stage || "") : UNIVERSE_STAGE_LABEL,
    stageGroup: pipeline && deal ? (deal.stage_group || "") : "",
    universeOnly: !pipeline,
    county: county.label,
    countyNote: county.note,
    landPaused: land || deal?.kind === "land",
    score: listScoreText(deal?.score),
    scoreInput: deal ? {
      score: deal.score,
      economics: deal.economics_points,
      land: deal.land_points,
      power: deal.power_points,
      location: deal.location_points,
      deal: deal.deal_points,
      naEconomics: deal.business_type === "Quick lube",
    } : null,
    tier: tierLabel(spareTier(site)) || "",
    drawnStalls: deal ? highestDrawnStalls(deal) : null,
    spare: spareLandSqft(deal?.open_land_sqft, site.spare_ac_own, deal?.open_land_basis).value,
    parcel: (site.parcel_acres ?? site.lot_ac) != null ? `${site.parcel_acres ?? site.lot_ac} ac` : "",
    grade: capacitySummary(factsForSite(site, deal)),
    zoning: site.zoning || "",
    traffic: vehiclesPerDay(site.aadt_count, site.aadt_year),
    listed: site.listed ? `Yes${price ? ` · ${price}` : ""}` : "No",
    lead: leadSourceLine(site, firstMatchingDeal),
    ...nearLabels(deal?.service_area_class ? deal : site),
    address: displayAddress(site.address),
    listingUrl: listingHref(deal?.listing_url || site.listing_url),
    folderUrl: folderHref(site.folder_url || deal?.folder_url),
    packageUrl: deal?.package_href || "",
    ...pointOf(point),
  };
}

export function dealListRow(deal: DealProps, linked: SiteProps | undefined, point: Point): ListRow {
  const price = askingView(deal).text;
  return {
    id: deal.deal_id,
    site: deal.name || deal.address || deal.deal_id,
    type: deal.business_type || "Other",
    city: deal.city,
    stage: stageDetail(deal.stage, deal.stage_group),
    score: listScoreText(deal.score),
    tier: linked ? tierLabel(spareTier(linked)) || "" : "",
    drawnStalls: highestDrawnStalls(deal),
    spare: spareLandSqft(deal.open_land_sqft, linked?.spare_ac_own, deal.open_land_basis).value,
    parcel: deal.land_acres != null ? `${deal.land_acres} ac` : "",
    grade: capacitySummary(factsForDeal(deal)),
    zoning: linked?.zoning || "",
    traffic: vehiclesPerDay(deal.trade_aadt) || vehiclesPerDay(linked?.aadt_count, linked?.aadt_year),
    listed: price || (deal.listed ? "Yes" : "No"),
    lead: [deal.broker, deal.firm].filter(Boolean).join(" · "),
    nda: ndaChip(deal),
    ndaId: deal.nda_id || "",
    ...nearLabels(deal.service_area_class ? deal : linked),
    address: displayAddress(deal.address || linked?.address),
    listingUrl: listingHref(deal.listing_url || linked?.listing_url),
    folderUrl: folderHref(deal.folder_url || linked?.folder_url),
    packageUrl: deal.package_href || "",
    ...pointOf(point),
  };
}

export function unscreenedListRow({ properties: row, geometry }: UnscreenedFeature): ListRow {
  const price = row.asking_price_display ? `${row.asking_price_display}${row.asking_price_source ? ` · ${row.asking_price_source}` : ""}` : "";
  return {
    id: row.listing_id,
    site: row.name || row.address || row.listing_id,
    type: row.kind,
    city: row.city,
    stage: row.approximate ? "Approximate location" : row.pinned ? "Listed" : "Address withheld",
    score: "—",
    tier: "",
    spare: "",
    parcel: row.acres_text || (row.acres != null ? `${row.acres} ac` : ""),
    grade: "—",
    zoning: "",
    traffic: "",
    listed: price || "Yes",
    lead: row.asking_price_source || "Listing",
    ...pointOf(geometry?.coordinates),
  };
}
