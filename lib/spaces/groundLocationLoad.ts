import { readGeneratedOptional } from "../snapshot/read";
import { deferredPhotoSiteIds } from "./groundLocation";

type Features=Parameters<typeof deferredPhotoSiteIds>[0];

/** Keep the workbook hold and its recorded aliases when a live overlay omits a relationship. */
export function effectivePhotoHolds(deals:Features,sites:Features) {
  const rawDeals=readGeneratedOptional("deals.geojson") as {features?:Features}|undefined;
  const rawSites=readGeneratedOptional("sites.geojson") as {features?:Features}|undefined;
  return deferredPhotoSiteIds([...(rawDeals?.features ?? []),...deals],[...(rawSites?.features ?? []),...sites]);
}
