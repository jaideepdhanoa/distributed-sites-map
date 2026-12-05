import { amounts } from "./charging/model";
import { counted, displayedDepot, displayedFit, displayedPriceDelta, pipelineCost } from "./charging/pipelineCost";
import type { LayoutCost } from "./charging/preliminary";
import type { ChargingSummary } from "./charging/summary";
import { marketColors, missingColor, readMarketMetric, type MarketMetric } from "./marketContext";
import type { ChargingFootprint } from "./spaces/pipelineFit";
import type { DealProps } from "./types";

/** Signed-in map measures. They stay inside Market context and do not recolor ordinary pins. */
export type SiteMeasure = "cost" | "spaces";
export type MapMeasure = MarketMetric;
export type PinMark = "solid" | "ring";

export const costBands = [
  { id: "both", label: "Below both", color: "#1f6f8a" },
  { id: "base", label: "Base only", color: "#c9a227" },
  { id: "above", label: "At or above", color: "#8c4a55" },
] as const;

export const spaceBands = [
  { id: "under4", label: "Under 4", color: marketColors[0], max: 3 },
  { id: "mid", label: "4–6", color: marketColors[1], max: 6 },
  { id: "wide", label: "7–20", color: marketColors[2], max: 20 },
  { id: "over", label: "Over 20", color: marketColors[3], max: Infinity },
] as const;

const firmUtility = new Set(["Written net quote", "Routed estimate", "Existing service"]);

export type SitePin = {
  sort: number | null;
  known: boolean;
  pin: string;
  label: string;
  detail: string;
  basis: string;
  color: string;
  mark: PinMark;
  estimate: boolean;
  /** Gray or a ring. A solid colored pin is a firm figure and stays off this list. */
  needsPerson: boolean;
  band: string;
};

export type SiteReadings = { cost: SitePin; spaces: SitePin };

export function isSiteMeasure(metric: string | null | undefined): metric is SiteMeasure {
  return metric === "cost" || metric === "spaces";
}

export function readMapMeasure(params: { get(name: string): string | null }, _signedIn: boolean): MapMeasure | null {
  const value = params.get("marketMetric");
  if (value === "cost" || value === "spaces") return null;
  return readMarketMetric(params);
}

function headlineLayout(charging?: ChargingSummary): LayoutCost | undefined {
  const estimate = charging?.preliminary;
  if (!estimate || !("layouts" in estimate) || !estimate.layouts.length) return;
  const index = Number(charging?.utility?.key);
  return estimate.layouts[Number.isInteger(index) ? index : 0] ?? estimate.layouts[0];
}

type StallKind = "missing" | "assumed" | "system" | "workbook" | "outline" | "map" | "verified" | "estimate";

function stallReading(deal?: DealProps | null) {
  const charging = deal?.charging;
  const fit = displayedFit(deal?.chargingSpace, charging);
  const count = fit?.count ?? null;
  const basis = fit?.basis || deal?.chargingSpace?.basis || "";
  if (fit?.groundFit) {
    const status = fit.groundFit.status;
    const solid = status === "verified" && !fit.groundFit.openArea;
    return {count, kind: (solid ? "verified" : status === "hold" ? "missing" : "estimate") as StallKind,
      value:fit.value, solid, basis:fit.basis, reason:fit.basis};
  }
  const layout = headlineLayout(charging);
  const matched = (deal?.chargingSpace?.layouts ?? []).find(item => item.stalls === (layout?.stalls ?? count));
  const source: ChargingFootprint | undefined = layout ?? matched;
  const assumed = Boolean(charging?.utility?.assumed || layout?.ledger?.hypothetical || /assumed/i.test(`${fit?.value || ""} ${basis}`));
  const system = Boolean(source?.system || /^System estimate\b/i.test(basis));
  const workbook = /workbook estimate/i.test(basis);
  const outline = /outline estimate/i.test(basis);
  const mapDrawn = Boolean(source?.parcel && !source.system && !assumed && !layout?.ledger?.hypothetical);
  const verifiedCount = charging?.fitReview?.status === "insufficient" && count != null;
  const verifiedCase = Boolean(!mapDrawn && !assumed && !system && !workbook && !outline && charging?.selected && !charging.stale && charging.selectedStalls === count && count != null);
  let kind: StallKind = "missing";
  if (count != null) {
    if (verifiedCount) kind = "verified";
    else if (assumed) kind = "assumed";
    else if (system) kind = "system";
    else if (workbook) kind = "workbook";
    else if (mapDrawn) kind = "map";
    else if (verifiedCase) kind = "verified";
    else if (outline) kind = "outline";
    else kind = "estimate";
  }
  const solid = kind === "map" || kind === "verified";
  const value = count == null
    ? (fit?.value && !/^0(?:\s|–|-|$)/.test(fit.value) ? fit.value : "Needs measurement")
    : (fit?.value || String(count));
  const reason = charging?.fitReview?.next || deal?.screening?.fit || basis || deal?.screening?.instruction || "";
  return { count, kind, solid, value, basis, reason };
}

function stallDetail(kind: StallKind) {
  if (kind === "assumed") return "Assumed count";
  if (kind === "system") return "System estimate";
  if (kind === "workbook") return "Workbook estimate";
  if (kind === "outline") return "Outline estimate";
  if (kind === "estimate") return "Estimated stalls";
  return "";
}

function spaceBand(count: number) {
  return spaceBands.find(band => count <= band.max) ?? spaceBands[spaceBands.length - 1];
}

/** Pin text for the Layers choices. A missing figure stays an em dash, same as the card. */
export function sitePinFeatures<T extends { geometry: { type: string; coordinates: number[] } | null; properties: DealProps }>(
  deals: T[],
  mode: SiteMeasure,
) {
  return deals.flatMap((feature) => {
    if (!feature.geometry) return [];
    return [{
      type: "Feature" as const,
      properties: { pill: siteReadings(feature.properties)[mode].pin },
      geometry: feature.geometry,
    }];
  });
}

/** The pin shows the headline dollar, not the base-to-higher range. */
export function chargePin(amount: number) {
  return amounts(amount, 2);
}

/** A count on the pin. A range stays short when the full phrase would crowd its neighbors. */
export function spacePin(count: number, value: string) {
  const range = value.match(/\d+\s*–\s*\d+/)?.[0]?.replace(/\s/g, "");
  if (range) return range.length <= 5 ? range + " spaces" : range;
  return counted(count, "space", "spaces");
}

function blankPin(label: string, basis = ""): SitePin {
  return { sort: null, known: false, pin: "—", label, detail: "", basis, color: missingColor, mark: "solid", estimate: false, needsPerson: true, band: "Missing" };
}

/** Firm pins are solid and colored. Gray and rings need a person. */
export function pinNeedsPerson(pin?: { mark: PinMark; color: string; needsPerson?: boolean }) {
  if (!pin) return true;
  if (pin.needsPerson != null) return pin.needsPerson;
  return pin.mark === "ring" || pin.color === missingColor;
}

export function siteReadings(deal?: DealProps | null): SiteReadings {
  const charging = deal?.charging;
  const stalls = stallReading(deal);
  const cost = pipelineCost(charging);
  const depot = charging ? displayedDepot(charging).amount : null;
  const layout = headlineLayout(charging);
  const higher = charging?.utility ? charging.utility.highPrice : layout?.downside?.perCharge ?? null;
  const planning = Boolean(charging?.utility && !firmUtility.has(charging.utility.basis));
  const spaces: SitePin = stalls.count == null ? { ...blankPin(stalls.value, stalls.reason), band: "Needs measurement" } : (() => {
    const band = spaceBand(stalls.count);
    const qualifier = stallDetail(stalls.kind);
    const next = stalls.reason && stalls.reason !== stalls.value && stalls.reason !== stalls.basis ? stalls.reason : "";
    return {
      sort: stalls.count, known: true,
      pin: deal?.chargingSpace?.groundFit && deal.chargingSpace.groundFit.high > deal.chargingSpace.groundFit.low
        ? spacePin(stalls.count, deal.chargingSpace.groundFit.low+"–"+deal.chargingSpace.groundFit.high)
        : spacePin(stalls.count, stalls.value),
      label: stalls.value,
      detail: [qualifier, next].filter(Boolean).join(" · ") || (stalls.reason !== stalls.value ? stalls.reason : ""),
      basis: stalls.reason,
      color: band.color,
      mark: stalls.solid ? "solid" : "ring",
      estimate: !stalls.solid,
      needsPerson: !stalls.solid,
      band: band.label,
    };
  })();
  if (cost.amount == null || depot == null) {
    const priced = cost.amount != null;
    return {
      cost: priced ? {
        sort: cost.amount, known: true, pin: chargePin(cost.amount), label: cost.value,
        detail: "Depot benchmark needed", basis: cost.basis, color: missingColor,
        mark: "ring", estimate: true, needsPerson: true, band: "No depot benchmark",
      } : { ...blankPin(cost.value || "No charging case", cost.basis), band: "No figure" },
      spaces,
    };
  }
  const baseBelow = displayedPriceDelta(cost.amount, depot) < 0;
  const higherBelow = higher != null && displayedPriceDelta(higher, depot) < 0;
  const band = baseBelow && higherBelow ? costBands[0] : baseBelow ? costBands[1] : costBands[2];
  const firm = !planning && stalls.solid && charging?.utility?.groundBasis !== "conditional" && layout?.groundFit?.status !== "conditional";
  const qualifier = planning ? "Utility estimated" : stallDetail(stalls.kind);
  return {
    cost: {
      sort: cost.amount, known: true, pin: chargePin(cost.amount), label: cost.value,
      detail: qualifier, basis: cost.basis, color: band.color,
      mark: firm ? "solid" : "ring", estimate: !firm, needsPerson: !firm, band: band.label,
    },
    spaces,
  };
}

export function sortSiteRows<T extends { id: string; site?: SiteReadings }>(rows: T[], metric: SiteMeasure, descending: boolean) {
  return [...rows].sort((a, b) => {
    const x = a.site?.[metric].sort ?? null;
    const y = b.site?.[metric].sort ?? null;
    if (x == null && y != null) return 1;
    if (x != null && y == null) return -1;
    return (descending ? -1 : 1) * ((x ?? 0) - (y ?? 0)) || a.id.localeCompare(b.id);
  });
}
