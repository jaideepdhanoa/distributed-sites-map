import { canReadFinancials } from "../agent/access";
import { layoutGroundBasis } from "../spaces/groundFitDisplay";
import { pipelineCost, pricedCaseContext, pricedCaseLabel } from "../charging/pipelineCost";
import type { DealProps } from "../types";
import type { PropertyEvidence } from "./propertyEvidence";
import { addResearchFinding, type LinkedCharging, type PropertyResearchResult } from "./propertyResearch";

export function canReadLinkedCharging(fullSources:boolean,role:string) {
  return fullSources && canReadFinancials(role);
}

export function linkedChargingResearch(site: DealProps | null): LinkedCharging | null {
  const charging = site?.charging;
  if (!site || !charging) return null;
  const fit = site.chargingSpace;
  const price = pipelineCost(charging);
  const context = pricedCaseContext(charging);
  // Publish an operating estimate only when its footprint is independently represented
  // in the current space model. Assumed, stale or hypothetical footprints stay in the simulator.
  const layout = context?.layout;
  const footprint = layout && !layout.ledger.hypothetical && layoutGroundBasis(layout)!=="hold" && (layout.mixId || layout.parcel) ? layout : null;
  const savedFit = context?.model === "saved" && !charging.stale && site.chargingSpace?.layouts?.find(option =>
    option.mixId && option.mixId === charging.selectedMix && option.stalls === context.stalls && option.groundFit?.status !== "hold");
  const usable = !charging.stale && !charging.parcelGap && !charging.fitReview && Boolean(footprint || savedFit);
  const costPerCharge = usable ? price.amount : null;
  const stalls = costPerCharge !== null ? context?.stalls ?? null :
    fit?.layouts?.length || fit?.groundFit || fit?.count===0 ? fit?.count ?? null : null;
  const basis = [costPerCharge!==null ? pricedCaseLabel(context) : fit?.basis, costPerCharge!==null ? price.basis : "",
    footprint?.condition || (savedFit ? savedFit.condition : "")].filter(Boolean).join(" · ");
  return {stalls,costPerCharge,basis:basis || "Current site layout and price required.",
    href:"/?"+new URLSearchParams({funnel:"pipeline",site:site.deal_id,city:site.city,sheet:"full"})};
}

export function addLinkedResearch(report: PropertyResearchResult, evidence: PropertyEvidence, premises: string) {
  const record = "/?"+new URLSearchParams({funnel:"pipeline",site:evidence.distributedSiteId});
  if (evidence.outline) {
    const parcel = report.categories.find(group=>group.key==="parcel")!;
    parcel.findings = parcel.findings.filter(row=>row.label!=="Candidate county parcel" && row.label!=="County parcel needs review");
    addResearchFinding(report,"parcel",{label:"Matched parcel outline",value:evidence.outline.apn,basis:"mapped",source:evidence.outline.county || "County parcel record",date:evidence.outline.snapshotAt,href:record,premises});
  }
  for (const row of evidence.parcel) addResearchFinding(report,"parcel",{...row,basis:"reported",date:row.date || null,href:row.href || record,premises});
  for (const row of evidence.power) addResearchFinding(report,"power",{...row,basis:evidence.powerConflict && /service|reading|broker/i.test(row.label) ? "disputed" :
    row.label==="Verified reading" || row.label==="Documented service" ? "verified" : /proximity|hosting/.test(row.label) ? "mapped" : "reported",
    date:row.date || null,href:row.href || record,premises});
  for (const photo of evidence.photos.photos) addResearchFinding(report,"imagery",{label:photo.role+" image",value:photo.caption || photo.role,
    basis:"reported",source:photo.attribution || photo.source || "Distributed Sites photos",date:photo.as_of || null,href:record,premises,
    ...(/^\/api\/data\/photos\/[a-z0-9._-]+$/i.test(photo.view_url || "") ? {thumbnail:photo.view_url} : {})});
  if (evidence.photos.frontageUrl) addResearchFinding(report,"imagery",{label:"Street-level view",value:"Existing frontage panorama",basis:"mapped",source:"Distributed Sites imagery",date:evidence.photosChecked || null,href:evidence.photos.frontageUrl,premises});
}
