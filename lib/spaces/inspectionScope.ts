import { isOperatingMarket } from "../selection/screen";
import { isProtectedId } from "../protectedSite";
import { frontageOrientation } from "./frontage";
import { credibleStreetPoint, groundLocationBlocker, photoReviewDeferred } from "./groundLocation";
import { spaceIdentity } from "./spaceIdentity";
import type { SpaceSite } from "./spacePortfolio";

export function browseLocation(site:SpaceSite) {
  const reason=groundLocationBlocker(site);
  if(/\b(?:confidential|withheld|undisclosed)\b/i.test([site.streetAddress,site.coordStatus].join(" ")) ||
    /(?:confidential|undisclosed|withheld) (?:location|site)|(?:address|location) (?:after|subject to|pending) (?:an? )?NDA/i.test(site.name)) return {reason:"The street address is withheld."};
  if(photoReviewDeferred(site)) return {reason:"Site imagery review is deferred."};
  if(reason==="The street address is withheld." || reason==="The site location needs confirmation.") return {reason};
  const point=credibleStreetPoint(site);
  const street=site.streetAddress?.trim();
  // A public street-number address can be searched before the parcel pin arrives. Omit city-only and range placeholders.
  const address=street && /^\d+[A-Za-z]?(?:[ -]+\d+)?\s+[^,]+/.test(street) &&
    !/\b(?:undisclosed|withheld|unknown|approximate|confidential|unconfirmed|NDA|placeholder|PO Box)\b/i.test(street) ? street : null;
  if(!address && !point) return {reason:reason || "A verified street address or parcel point is needed."};
  const pano=point ? frontageOrientation(site.source,[point.lng,point.lat]).url : null;
  const viewerUrl=pano || (address ? "https://www.google.com/maps/search/?"+new URLSearchParams({api:"1",query:address}) : null);
  return {address,point,viewerUrl,reason:null};
}

/** Only live acquisition offers schedule new work. Earlier evidence remains readable across the portfolio. */
export function eligibleInspectionSite(site:SpaceSite):boolean {
  const stage=site.stage?.trim();
  return !site.inspectionPaused && site.kind==="pipeline" && spaceIdentity(site.id)?.kind==="pipeline" && isOperatingMarket(site.city) &&
    Boolean(stage) && !/dropped|off[ -]?market|^(?:inactive|closed|withdrawn|sold|archived|paused|(?:on )?hold|held|unknown|pending stage|stage unavailable|n\/a|[-—])$/i.test(stage ?? "") &&
    !(site.source && "listing_removed" in site.source && site.source.listing_removed===true) &&
    site.cohort==="active" && site.pipelineTrack==="charging" &&
    !site.linkedSiteIds.some(isProtectedId) && !browseLocation(site).reason;
}
