import { createHash } from "node:crypto";
import type { DealProps, SiteProps } from "@/lib/types";
import { omitProtectedSites } from "@/lib/protectedSite";
import type { Assessment } from "./options";
import type { GenerationDeal } from "./generateOptions";
import type { Inputs } from "../selection/screen";
import { pipelineTrack, type PipelineTrack } from "../selection/pipelineTrack";
import type { GroundObservation } from "./groundEvidence";
import { spaceIdentity } from "./spaceIdentity";
import { deferredPhotoSiteIds } from "./groundLocation";
import { inspectionPaused } from "./inspectionPause";
import { linkSpaceSources } from "./spacePromotion";

export type SpaceAssessment = { row: Assessment; reviewedOn: string };
export type SpaceSite = {
  id: string; name: string; city: string; stage: string; cohort: Assessment["cohort"];
  pipelineTrack?:PipelineTrack;
  inspectionPaused?:boolean; imageryDeferred?:boolean; streetAddress?:string; yearBuilt?:string; coordStatus?:string;
  apn?: string; serviceArea?:string; operating?:string; businessType?:string; physicalSiteId?:string; linkCheck?:string; inheritedFrom?:string;
  kind: "pipeline" | "universe"; mapped: boolean; geometry?: {type?:string; coordinates?:unknown}|null; linkedSiteIds: string[]; source?: GenerationDeal;
};
export type DealFeature = { properties?: Record<string, unknown>; geometry?: {type?:string; coordinates?:unknown}|null };
type SiteFeature = { properties: SiteProps; geometry?: DealFeature["geometry"] };

function cohort(stage: string, dropped: boolean): Assessment["cohort"] {
  return dropped || /^dropped/i.test(stage) ? "dropped" : /off[ -]?market/i.test(stage) ? "off-market" : "active";
}

export function inventorySpaceSites(deals: DealFeature[], universe: SiteFeature[], filed: [string, Assessment][], selection: Record<string,Inputs> = {},
  heldImagery:ReadonlySet<string> = deferredPhotoSiteIds(deals,universe),
  reviews?:Readonly<Record<string,{primary:{disposition:string;next?:string}}>>): SpaceSite[] {
  const entries = new Map<string, SpaceSite>();
  const blocked = new Set(Object.entries(selection).filter(([,input]) => input.land).map(([id]) => id));
  const links: [string, string][] = [];
  for (const {properties: raw, geometry} of deals) {
    const deal = raw as DealProps | undefined;
    if (!deal || deal.kind !== "pipeline" || spaceIdentity(deal.deal_id)?.kind !== "pipeline") continue;
    const {deal_id: id, stage, city} = deal;
    if (raw?.land_only === true || raw?.quarantine === true) blocked.add(id);
    if (blocked.has(id)) continue;
    entries.set(id, {id, kind:"pipeline", city, name:deal.name || deal.address || id,
      pipelineTrack:reviews?.[id] ? pipelineTrack(reviews[id].primary.disposition) :
        deal.pipelineTrack ?? pipelineTrack(deal.opportunityReview?.primary.disposition),
      stage, streetAddress:deal.address, coordStatus:deal.coord_status, apn:deal.apn, serviceArea:deal.service_area_class ?? (deal.in_area ? "inside-or-near" : undefined),businessType:deal.business_type,
      cohort:cohort(stage || "", deal.stage_group === "dropped"), mapped:Boolean(geometry), geometry, source:deal, linkedSiteIds:[]});
    if (deal.universe_id) links.push([id, deal.universe_id]);
  }
  const safeSites = new Set(omitProtectedSites(universe));
  for (const feature of universe) {
    const {properties: site, geometry} = feature;
    const id = site.site_id;
    if (!safeSites.has(feature) || site.quarantine || site.land_only) { blocked.add(id); continue; }
    if (spaceIdentity(id)?.kind !== "universe") continue;
    const stage = site.pipeline_stage || "Off-market";
    const source: GenerationDeal = {deal_id:id, kind:"universe", stage, photos:site.photos, photo_status:site.photo_status, street_view_url:site.street_view_url,
      parcel_match:site.parcel_match, business_type:site.business_type || site.site_class,
      stage_group:/^dropped/i.test(stage) ? "dropped" : undefined};
    entries.set(id, {id, kind:"universe", city:site.city, name:site.name || site.address || id,
      stage, streetAddress:site.address, coordStatus:site.coord_status, yearBuilt:site.year_built, apn:site.apn, serviceArea:site.service_area_class ?? (site.in_area ? "inside-or-near" : undefined),operating:site.operating,
      businessType:site.business_type || site.site_class, cohort:cohort(stage, false), mapped:Boolean(geometry), geometry, source, linkedSiteIds:[]});
    for (const deal of new Set([site.linked_deal_id, ...(site.linked_deal_ids ?? [])])) if (deal) links.push([deal,id]);
  }
  for (const [id, row] of filed) {
    const identity = spaceIdentity(id);
    if (!identity || entries.has(id) || blocked.has(id)) continue;
    entries.set(id, {id,kind:identity.kind,city:identity.market,name:row.segment ? row.segment+" · "+id : id,
      stage:"Assessment cohort",cohort:row.cohort,mapped:false,linkedSiteIds:[]});
  }
  // A private selection input can exist before a map feature, photograph or layout.
  for (const [id,input] of Object.entries(selection)) {
    const identity = spaceIdentity(id);
    if (identity?.kind !== "pipeline" || input.land || blocked.has(id)) continue;
    const found = entries.get(id);
    const operating = typeof input.operating === "boolean" ? (input.operating ? "operating" : "closed") : undefined;
    if (found) {
      found.operating ||= operating;
      found.businessType ||= input.segment;
      if (input.outside && !found.serviceArea) found.serviceArea = "outside";
    } else {
      entries.set(id,{id,kind:"pipeline",city:identity.market,name:id,stage:input.stage,cohort:cohort(input.stage,false),
        businessType:input.segment,operating,serviceArea:input.outside ? "outside" : undefined,linkedSiteIds:[],mapped:false});
    }
  }
  for (const [dealId, siteId] of links) {
    const deal = entries.get(dealId), site = entries.get(siteId);
    if (deal?.kind !== "pipeline" || site?.kind !== "universe" || deal.city !== site.city) continue;
    if (!deal.linkedSiteIds.includes(siteId)) deal.linkedSiteIds.push(siteId);
    if (!site.linkedSiteIds.includes(dealId)) site.linkedSiteIds.push(dealId);
  }
  for (const entry of entries.values()) {
    if (entry.kind!=="pipeline") continue;
    const current=reviews?.[entry.id]?.primary ?? (entry.source as DealProps|undefined)?.opportunityReview?.primary;
    if (inspectionPaused(current,selection[entry.id]?.unavailable)) entry.inspectionPaused=true;
  }
  for (const id of heldImagery) {
    const site=entries.get(id);
    if (site) site.imageryDeferred=true;
  }
  linkSpaceSources(entries);
  return [...entries.values()].map(entry => ({...entry,linkedSiteIds:entry.linkedSiteIds.sort()}))
    .sort((a,b) => a.id.localeCompare(b.id));
}

export function mergeSpaceAssessment(site: SpaceSite, filed: SpaceAssessment | null, draft: SpaceAssessment | null,
  captured: GroundObservation[]): SpaceAssessment | null {
  let selected = filed;
  if (draft && (!filed || filed.row.status === "needs-image")) {
    selected = { ...draft, row: { ...filed?.row, ...draft.row,
      ...(filed ? {recorded:filed.row.recorded,baseline:filed.row.baseline,evidence:filed.row.evidence} : {}) } };
  } else if (draft && filed && draft.row.groundReview) {
    const oldImage = filed.row.image, fresh = draft.row.image;
    const sameFrame = oldImage && fresh && oldImage.src === fresh.src && oldImage.id === fresh.id;
    if (sameFrame) {
      // Keep every saved outline, existing case, numeric baseline and its revision. Add only new,
      // registered alternatives. Alternate footprints still require the existing overlap/aisle tests.
      const names = new Set(filed.row.zones.map(z => z.label.toLowerCase()));
      const added = draft.row.zones.filter(z => {
        const key = z.label.toLowerCase();
        if (names.has(key)) return false;
        names.add(key);
        return true;
      });
      selected = {...filed,row:{...filed.row, groundReview:draft.row.groundReview,
        zones:filed.row.status === "reviewed" ? [...filed.row.zones,...added] : filed.row.zones}};
    }
  }
  if (!selected && captured.length) {
    // There is evidence to retain, but no dated or measured overhead assessment.
    const revision = createHash("sha256").update("unregistered:"+site.id).digest("hex").slice(0,12);
    selected = {reviewedOn:"",row:{status:"needs-image",summary:"Locate the observed area on a parcel-matched aerial or plan.",
      segment:site.source?.business_type || "", cohort:site.cohort,baseline:"recorded",recorded:null,revision,zones:[]}};
  }
  if (!selected) return null;
  const observations = new Map((filed?.row.groundEvidence?.observations ?? []).map(o => [o.id,o]));
  for (const o of selected.row.groundEvidence?.observations ?? []) observations.set(o.id,o);
  for (const o of captured) observations.set(o.id,o);
  return observations.size ? {...selected,row:{...selected.row,groundEvidence:{observations:[...observations.values()]}}} : selected;
}
