import { reviewLink } from "../reviewNavigation";

export function reviewedSpaceHref(site: string, origin: string) {
  return reviewLink("/space-review", {site, panel:"space-options"}, origin);
}

/** Open the signed-in map with the exact measured combination drawn on the parcel. */
export function workingDrawingHref(site: string, mixId: string, returnTo?: string, revision?: string | null) {
  const params = new URLSearchParams({spaces: "1", spaceSite: site, mix: mixId});
  const market = /^PIPE-([A-Z]{3})-/.exec(site)?.[1];
  if (market) { params.set("city", market); params.set("funnel", "pipeline"); }
  if (revision) params.set("spaceRevision",revision);
  if (returnTo) params.set("returnTo", returnTo);
  return "/?" + params;
}

