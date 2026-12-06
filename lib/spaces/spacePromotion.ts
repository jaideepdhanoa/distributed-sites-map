import { photoReviewDeferred } from "./groundLocation";
import type { SitePhoto } from "@/lib/types";
import type { SpaceAssessment, SpaceSite } from "./spacePortfolio";

function parcel(value?: string) {
  const raw = value?.trim().toUpperCase();
  if (!raw || !/^[A-Z0-9]+(?:[. -][A-Z0-9]+)*$/.test(raw) || !/\d{2}/.test(raw)) return null;
  return raw.replace(/[. -]/g,"");
}
function photoKey(photo: SitePhoto) { return [photo.role,photo.file_id || photo.view_url].join("|"); }

/** Physical identity requires an unambiguous recorded link and matching parcel evidence.
 * Parcel geometry and photos may transfer; occupancy, use rights, and economic terms are offer-specific. */
export function linkSpaceSources(entries: Map<string,SpaceSite>) {
  for (const deal of entries.values()) {
    if (deal.kind !== "pipeline" || !deal.linkedSiteIds.length) continue;
    const peers = deal.linkedSiteIds.map(id => entries.get(id)).filter((p):p is SpaceSite => !!p);
    const origin = peers[0];
    let check = "";
    if (peers.length !== 1 || origin.linkedSiteIds.length !== 1) {
      check = "Multiple linked records. Identify the offered parcel and its boundaries before carrying forward a layout.";
    } else if (!parcel(deal.apn) || parcel(deal.apn) !== parcel(origin.apn)
        || deal.source?.parcel_match !== "parcel number" || origin.source?.parcel_match !== "parcel number") {
      check = "Confirm the same county parcel and offered footprint on both records before reusing geometry.";
    }
    if (check) {
      deal.linkCheck = check;
      for (const peer of peers) peer.linkCheck = check;
      continue;
    }
    origin.physicalSiteId = deal.physicalSiteId = origin.id;
    deal.inheritedFrom = origin.id;
    deal.yearBuilt ||= origin.yearBuilt;
    deal.operating ||= origin.operating;
    deal.serviceArea ||= origin.serviceArea;
    deal.businessType ||= origin.businessType;
    if (!deal.source || photoReviewDeferred(deal) || photoReviewDeferred(origin)) continue;
    // Direct records, including a rights withdrawal for the same photo, take precedence.
    const own = deal.source.photos ?? [];
    const seen = new Set(own.map(photoKey));
    const hasOwnAerial = own.some(p => p.role === "lot_aerial");
    const linked = (origin.source?.photos ?? []).filter(photo => {
      const key = photoKey(photo);
      if (seen.has(key) || (photo.role === "lot_aerial" && hasOwnAerial)) return false;
      seen.add(key);
      return true;
    });
    deal.source = {...deal.source,photos:[...own,...linked]};
  }
}

export function promotedAssessment(deal: SpaceSite, direct: SpaceAssessment|null, linked: SpaceAssessment|null) {
  if (!deal.inheritedFrom || !linked?.row.image || linked.row.status !== "reviewed") return {assessment:direct};
  const own = direct?.row.image, prior = linked.row.image;
  if (own && (own.id !== prior.id || own.src !== prior.src)) {
    return {assessment:direct,check:"The linked record uses a different aerial or plan. Align the parcel and re-trace the offered footprint."};
  }
  if (direct && direct.row.status !== "needs-image") return {assessment:direct};
  // A separately offered parcel on the same APN may have different access or tenant rights.
  // Retain physical operating obstructions and dated imagery. Confirmation and pricing are per offer.
  const recorded = direct?.row.recorded ?? deal.source?.bays_that_fit ?? null;
  const row: SpaceAssessment["row"] = {...linked.row,segment:deal.businessType || linked.row.segment,cohort:deal.cohort,
    recorded,baseline:direct?.row.baseline ?? (recorded === 0 ? "unconfirmed" : "recorded"),
    evidence:direct?.row.evidence,parcelCases:undefined,groundEvidence:direct?.row.groundEvidence,
    zones:linked.row.zones.map(({useRight,...zone}) => ({...zone,...(useRight?.status === "unavailable" ? {useRight} : {})})),
    summary:"The linked Universe parcel supplies the physical layout. Confirm that the offered property includes these areas and their vehicle access."};
  return {assessment:{row,reviewedOn:linked.reviewedOn},check:"Verify that the owner can deliver the mapped area and its drive aisle under this offer."};
}
