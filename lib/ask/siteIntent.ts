import { isProtectedId } from "../protectedSite";
import { spaceIdentity } from "../spaces/spaceIdentity";

type Deal = { deal_id:string; name?:string; kind?:string; universe_id?:string };
type Site = { site_id:string; name?:string; quarantine?:boolean; duplicate_of?:string|null; land_only?:boolean;
  linked_deal_id?:string; linked_deal_ids?:string[] };

// The handoff contains only native Distributed Sites identifiers. The composer
// gets the display name from the authorized, loaded site in Explorer.
export function siteAskHref(id:string):string|null {
  const identity=spaceIdentity(id);
  if (!identity) return null;
  const site=encodeURIComponent(id);
  return `/?site=${site}&city=${identity.market}&askSite=${site}`;
}

export function resolveSiteAsk(requested:string|null, routeId:string, deal:Deal|null, site:Site|null) {
  if (!requested || requested!==routeId) return null;
  const identity=spaceIdentity(requested);
  if (identity?.kind==="pipeline" && deal?.kind==="pipeline" && deal.deal_id===requested && !isProtectedId(deal.universe_id)) {
    return {id:requested,name:deal.name || requested};
  }
  if (identity?.kind==="universe" && site?.site_id===requested && !site.quarantine && !site.duplicate_of && !site.land_only &&
      !isProtectedId(site.linked_deal_id) && !site.linked_deal_ids?.some(isProtectedId)) {
    return {id:requested,name:site.name || requested};
  }
  return null;
}
