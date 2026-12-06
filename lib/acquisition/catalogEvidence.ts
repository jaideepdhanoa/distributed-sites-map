import { isProtectedId, omitProtectedSites } from "../protectedSite";
import { currentSnapshotMeta, readGeneratedOptional } from "../snapshot/read";
import { parcelOutline } from "./parcelOutline";
import { propertyEvidence } from "./propertyEvidence";
import type { PropertyLinkCatalog, PropertyLinkTarget } from "./propertyLinkCatalog";
import { effectivePhotoHolds } from "../spaces/groundLocationLoad";
import { withDeferredPhotos } from "../photos";

export function catalogEvidence(catalog:PropertyLinkCatalog, target:PropertyLinkTarget) {
  if (isProtectedId(target.siteId) || isProtectedId(target.universeId)) return null;
  const site=omitProtectedSites(catalog.sites).find(f=>f.properties.site_id===target.universeId && !f.properties.quarantine)?.properties;
  const deal=catalog.deals.find(f=>f.properties.deal_id===target.siteId)?.properties;
  if (isProtectedId(deal?.universe_id) || (!site && !deal)) return null;
  const parcels=[
    ...(deal?.apn ? [{id:deal.deal_id,apn:deal.apn}] : []),
    ...(site?.apn ? [{id:site.site_id,apn:site.apn}] : []),
  ];
  const outline=parcels.length ? parcelOutline(readGeneratedOptional("parcels.geojson"),parcels,currentSnapshotMeta()?.createdAt || null) : null;
  const held=effectivePhotoHolds(catalog.deals,catalog.sites).has(target.siteId);
  return propertyEvidence(target.siteId,deal && held ? withDeferredPhotos(deal) : deal ?? null,
    site && held ? withDeferredPhotos(site) : site ?? null,outline);
}
