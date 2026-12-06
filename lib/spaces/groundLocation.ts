import { isPhotoDeferred } from "../photos";
import type { SpaceSite } from "./spacePortfolio";

type MediaFeature = {properties?:{
  deal_id?:unknown; site_id?:unknown; photo_status?:unknown; universe_id?:unknown;
  linked_deal_id?:unknown; linked_deal_ids?:unknown;
}};

/** A held record can be recorded from either side of the pipeline–Universe relationship. */
export function deferredPhotoSiteIds(deals:readonly MediaFeature[],sites:readonly MediaFeature[]) {
  const direct=new Set<string>();
  const links:[string,string][]=[];
  for (const {properties:p} of deals) {
    if (!p || typeof p.deal_id!=="string") continue;
    if (isPhotoDeferred(p.photo_status)) direct.add(p.deal_id);
    if (typeof p.universe_id==="string" && p.universe_id) links.push([p.deal_id,p.universe_id]);
  }
  for (const {properties:p} of sites) {
    if (!p || typeof p.site_id!=="string") continue;
    if (isPhotoDeferred(p.photo_status)) direct.add(p.site_id);
    const related=Array.isArray(p.linked_deal_ids) ? p.linked_deal_ids : [];
    for (const id of [p.linked_deal_id,...related]) {
      if (typeof id==="string" && id) links.push([id,p.site_id]);
    }
  }
  const held=new Set(direct);
  for (const [deal,site] of links) {
    if (direct.has(deal)) held.add(site);
    if (direct.has(site)) held.add(deal);
  }
  return held;
}

export function photoReviewDeferred(site:Pick<SpaceSite,"source"|"imageryDeferred">) {
  return site.imageryDeferred===true || isPhotoDeferred(site.source?.photo_status);
}

type SiteLocation = Pick<SpaceSite, "geometry" | "streetAddress" | "coordStatus" | "name" | "operating">;

export function groundLocationBlocker(site: SiteLocation): string | null {
  const description = [site.streetAddress, site.name, site.operating].join(" ");
  if (/address (?:to come|after NDA|(?:is )?(?:withheld|undisclosed))|(?:withheld|undisclosed) (?:street )?address/i.test(description)) {
    return "The street address is withheld.";
  }
  if (/^(?:unknown|unlocated|failed|missing|unverified|city(?: only)?|approximate)$/i.test(site.coordStatus?.trim() || "") ||
      /address (?:is )?(?:unknown|unconfirmed)/i.test(description)) {
    return "The site location needs confirmation.";
  }
  const point = site.geometry?.coordinates;
  if (site.geometry?.type !== "Point" || !Array.isArray(point)) return "Site coordinates are missing.";
  const [lng, lat] = point;
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (!lat && !lng)) {
    return "The site coordinates are invalid.";
  }
  return null;
}

export function credibleStreetPoint(site: SiteLocation): { lat: number; lng: number } | null {
  if (groundLocationBlocker(site)) return null;
  const [lng, lat] = site.geometry!.coordinates as number[];
  return { lat, lng };
}
