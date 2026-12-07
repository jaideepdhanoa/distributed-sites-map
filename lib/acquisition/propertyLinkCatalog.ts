import { locationPoint, mapPin, type LocationPoint } from "./location";
import { createHash } from "node:crypto";
import { overlayQuickLubeCensus, readDeals } from "../changes/read";
import { EXCLUDED_SITE_ID } from "../alerts/excluded";
import { primeSnapshot, readGenerated } from "../snapshot/read";
import { inventorySpaceSites } from "../spaces/spacePortfolio";
import { spaceIdentity } from "../spaces/spaceIdentity";
import type { DealFeature, SiteFeature } from "../types";
import { overlayUniverseMedia } from "../universeMedia";

export type PropertyLinkTarget = {
  siteId: string; name: string; address: string; market: string; version: number; parcelNumber?: string;
  universeId: string | null; latitude: number | null; longitude: number | null;
};
export type CatalogTarget = { target: PropertyLinkTarget; anchor: string; identityDigest: string };
export type PropertyLinkCatalog = { targets: Map<string, CatalogTarget>; deals: DealFeature[]; sites: SiteFeature[] };

// Land and off-market map identities can support a premises review even when
// they have no charging-space assessment.
const physicalMapId = /^(?:OFF|LAND)-(?:PHX|LAS|MIA|SNA)-\d{4,}$/;
const parcelKey = (value:string|undefined) => (value || "").replace(/[^a-z0-9]/gi,"").toUpperCase();

function catalogTarget(siteId:string, name:string, address:string, market:string, parcelNumber:string,
  universeId:string|null, point:LocationPoint|null): CatalogTarget {
  const coordinates=point ? [point.longitude,point.latitude] : null;
  const identityDigest=createHash("sha256").update(JSON.stringify([
    siteId,market,address,parcelNumber,universeId,coordinates,
  ])).digest("hex");
  const target={siteId,name,address,market,parcelNumber,universeId,
    version:(parseInt(identityDigest.slice(0,8),16) % 2147483646) + 1,
    latitude:point?.latitude ?? null,longitude:point?.longitude ?? null};
  return {target,anchor:universeId ?? siteId,identityDigest};
}

function snapshotPoint(geometry: {type?:string;coordinates?:unknown}|null|undefined) {
  if (geometry?.type!=="Point" || !Array.isArray(geometry.coordinates) || geometry.coordinates.length!==2 ||
    !geometry.coordinates.every(Number.isFinite)) return null;
  return locationPoint(geometry.coordinates[1],geometry.coordinates[0]);
}
const trustedStatus=(status?:string)=>/^(known|geocoded|verified)$/i.test(status ?? "");
function samePoint(a:LocationPoint,b:LocationPoint) {
  return Math.abs(a.latitude-b.latitude)<0.000001 && Math.abs(a.longitude-b.longitude)<0.000001;
}

export function buildPropertyLinkCatalog(deals: DealFeature[], sites: SiteFeature[]): PropertyLinkCatalog {
  const targets = new Map<string, CatalogTarget>();
  const blocked = new Set([EXCLUDED_SITE_ID]);
  const aliases = new Map<string, Set<string>>();
  function connect(id: string, other: string | null | undefined) {
    if (!id || !other) return;
    if (!aliases.has(id)) aliases.set(id,new Set());
    if (!aliases.has(other)) aliases.set(other,new Set());
    aliases.get(id)!.add(other);
    aliases.get(other)!.add(id);
  }
  for (const {properties:d} of deals) {
    if ("quarantine" in d && d.quarantine) blocked.add(d.deal_id);
    connect(d.deal_id,d.universe_id);
  }
  for (const {properties:s} of sites) {
    if (s.quarantine) blocked.add(s.site_id);
    for (const id of [s.linked_deal_id,...(s.linked_deal_ids ?? [])]) connect(s.site_id,id);
  }
  for (const id of blocked) for (const peer of aliases.get(id) ?? []) blocked.add(peer);
  const eligibleSites = sites.filter(s => !blocked.has(s.properties.site_id) && !s.properties.duplicate_of);
  const eligibleDeals = deals.filter(d => !blocked.has(d.properties.deal_id));
  const universeById=new Map(eligibleSites.map(site=>[site.properties.site_id,site]));
  const listings=new Map(eligibleDeals.map(deal=>[deal.properties.deal_id,deal.properties.listing_url]));
  for (const row of inventorySpaceSites(eligibleDeals, eligibleSites, [])) {
    const native=snapshotPoint(row.geometry);
    let point=trustedStatus(row.coordStatus) ? native : null;
    const universeId = row.kind === "universe" ? row.id : row.physicalSiteId ?? null;
    if (row.kind==="pipeline" && row.coordStatus==="listing") {
      // Older deal snapshots can use a Maps camera as their geometry. Only a
      // genuine marker in the recorded listing supplies a property pin here.
      point=mapPin(listings.get(row.id) ?? "");
    } else if (row.kind==="pipeline" && row.coordStatus==="linked site" && universeId && native) {
      // physicalSiteId requires a reciprocal, unambiguous parcel-number match.
      // The copied pipeline geometry must agree with its current source.
      const linked=universeById.get(universeId);
      const linkedPoint=trustedStatus(linked?.properties.coord_status) ? snapshotPoint(linked?.geometry) : null;
      if (linkedPoint && samePoint(linkedPoint,native)) point=linkedPoint;
    }
    targets.set(row.id,catalogTarget(row.id,row.name,row.streetAddress || "",row.city,row.apn || "",universeId,point));
  }

  // OFF ids are assigned while rebuilding the map. Bind the full identity to
  // the review so a later row at the same id invalidates the association.
  for (const {properties:s} of eligibleSites) {
    if (!physicalMapId.test(s.site_id) || !s.address || !parcelKey(s.apn)) continue;
    targets.set(s.site_id,catalogTarget(s.site_id,s.name || s.address,s.address,s.city,s.apn,s.site_id,null));
  }
  for (const {properties:d} of eligibleDeals) {
    if (d.kind!=="land" || !d.deal_id.startsWith("LAND-") || !physicalMapId.test(d.deal_id)) continue;
    const site=universeById.get(d.deal_id)?.properties;
    if (site && parcelKey(site.apn)!==parcelKey(d.apn)) {
      targets.delete(d.deal_id);
      continue;
    }
    if (!d.address || !d.apn || !parcelKey(d.apn)) continue;
    targets.set(d.deal_id,catalogTarget(d.deal_id,d.name || d.address,d.address,d.city,d.apn,site ? d.deal_id : null,null));
  }
  return { targets, deals: eligibleDeals.filter(d=>d.properties.kind==="pipeline" || targets.has(d.properties.deal_id)), sites: eligibleSites.filter(s => !!targets.get(s.properties.site_id)) };
}

export async function loadPropertyLinkCatalog() {
  await primeSnapshot();
  const siteFile = readGenerated("sites.geojson") as { features: SiteFeature[] };
  const [deals, sites] = await Promise.all([
    readDeals(), overlayQuickLubeCensus(siteFile).then(overlayUniverseMedia),
  ]);
  return buildPropertyLinkCatalog((deals.features ?? []) as DealFeature[], sites.features);
}

export function isDistributedTargetId(id: string) {
  return id.length <= 80 && (Boolean(spaceIdentity(id)) || physicalMapId.test(id));
}
