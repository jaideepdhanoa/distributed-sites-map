import { serviceAreaLabel } from "../cardStatus";
import { stripGmailIds } from "../displayText";
import { mapPower } from "../mapPower";
import type { ChargingFootprint } from "../spaces/pipelineFit";
import type { DealProps, SiteProps } from "../types";

import type { OperatingCriterion, OperatingFinding } from "./operatingReviewNote";
export * from "./operatingReviewNote";

export function layoutName(row: ChargingFootprint) {
  return row.stalls + (row.stalls === 1 ? " stall" : " stalls") + " · " + row.condition;
}

export function layoutApproaches(row: ChargingFootprint, routes?: DealProps["operatingApproaches"]) {
  return (row.mixId && routes?.[row.mixId]) || Object.values(row.approachesByArea ?? {}).flat();
}

export function scopeApplies(scope: OperatingFinding["scope"], row: ChargingFootprint, routes?: DealProps["operatingApproaches"]) {
  if (scope.kind === "site") return true;
  if (scope.kind === "layout") return scope.id === row.mixId;
  return layoutApproaches(row, routes).includes(scope.id);
}

export type OperatingFact = { value: string; source?: string; date?: string; checks?: string[] };

function layoutOperatingFacts(layout: ChargingFootprint): OperatingFact[] {
  const {rights,groundFit} = layout;
  if (!rights && !groundFit) return [];
  const evidence = [layoutName(layout)];
  if (rights) evidence.push(`${rights.documented} with documented use rights · ${rights.pending} pending rights`);
  if (groundFit) {
    if (groundFit.status==="hold") evidence.push("Operating access needs a field check");
    else {
      evidence.push(`${groundFit.low} supported for all-hours operation`);
      if (groundFit.period && groundFit.windowLow!==undefined)
        evidence.push(`${groundFit.windowLow} supported for the recorded window (${groundFit.period})`);
    }
  }
  const checks = [...new Set([...(rights?.checks ?? []),...(groundFit?.checks ?? [])].map(stripGmailIds).filter(Boolean))];
  return [{value:evidence.join(" · "),source:"Spaces layout assessment",...(checks.length && {checks})}];
}
export function operatingFacts(deal: DealProps, site?: SiteProps | null): Record<OperatingCriterion, OperatingFact[]> {
  const power = mapPower(deal, site);
  const facts: OperatingFact[] = [];
  for (const d of power.distances) {
    if (d.line !== null) facts.push({value: d.line + " ft to mapped distribution line", source: d.source.href || d.source.label, date: d.date});
    if (d.sub !== null) facts.push({value: d.sub + " mi to mapped substation", source: d.source.href || d.source.label, date: d.date});
  }
  for (const r of power.street) {
    if (r.nearby !== null) facts.push({value: r.nearby + " MW forecast nearby" + (r.horizon ? " · " + r.horizon : ""), source: r.evidence.href || r.evidence.label, date: r.date});
    if (r.frontage !== null) facts.push({value: r.frontage + " MW forecast at street" + (r.horizon ? " · " + r.horizon : ""), source: r.evidence.href || r.evidence.label, date: r.date});
  }
  for (const r of power.service) facts.push({value: r.status + " · " + r.facts, source: r.evidence.href || r.evidence.label, date: r.date});
  const area = serviceAreaLabel(deal) ? deal : site;
  const land = site?.fields ?? {};
  return {
    route: deal.access_notes ? [{value: stripGmailIds(deal.access_notes), source: "Acquisition access notes"}] : [],
    separation: (deal.chargingSpace?.layouts ?? []).flatMap(layoutOperatingFacts),
    flood: site?.flood_zone ? [{value: site.flood_zone, source: land.flood_zone?.source || "Recorded parcel flood zone", date: land.flood_zone?.date}] : [],
    power: facts,
    permission: [
      ...(site?.zoning ? [{value: site.zoning, source: site.zoning_source || land.zoning?.source || "Recorded parcel zoning", date: land.zoning?.date}] : []),
      ...(site?.land_control ? [{value: site.land_control, source: land.land_control?.source || "Recorded land control", date: land.land_control?.date}] : []),
    ],
    market: area && serviceAreaLabel(area) ? [{value: serviceAreaLabel(area), source: area.service_area_polygon || "Recorded service-area class"}] : [],
  };
}
