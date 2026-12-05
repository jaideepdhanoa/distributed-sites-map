import { createHash } from "node:crypto";
import { overlayQuickLubeCensus, readDeals } from "../changes/read";
import { EXCLUDED_SITE_ID } from "../alerts/excluded";
import { primeSnapshot, readGenerated } from "../snapshot/read";
import { inventorySpaceSites } from "../spaces/spacePortfolio";
import { spaceIdentity } from "../spaces/spaceIdentity";
import type { DealFeature, SiteFeature } from "../types";
import { overlayUniverseMedia } from "../universeMedia";

export type PropertyLinkTarget = {
  siteId: string; name: string; address: string; market: string; version: number;
  universeId: string | null; latitude: number | null; longitude: number | null;
};
export type CatalogTarget = { target: PropertyLinkTarget; anchor: string; identityDigest: string };
export type PropertyLinkCatalog = { targets: Map<string, CatalogTarget>; deals: DealFeature[]; sites: SiteFeature[] };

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
  for (const {properties:d} of deals) connect(d.deal_id,d.universe_id);
  for (const {properties:s} of sites) {
    if (s.quarantine) blocked.add(s.site_id);
    for (const id of [s.linked_deal_id,...(s.linked_deal_ids ?? [])]) connect(s.site_id,id);
  }
  for (const id of blocked) for (const peer of aliases.get(id) ?? []) blocked.add(peer);
  const eligibleSites = sites.filter(s => !blocked.has(s.properties.site_id) && !s.properties.duplicate_of);
  const eligibleDeals = deals.filter(d => !blocked.has(d.properties.deal_id) && d.properties.kind==="pipeline");
  for (const row of inventorySpaceSites(eligibleDeals, eligibleSites, [])) {
    const coordinates = row.geometry?.coordinates;
    const knownPoint = /^(known|geocoded|verified)$/i.test(row.coordStatus ?? "") &&
      Array.isArray(coordinates) && coordinates.length === 2 && coordinates.every(Number.isFinite) &&
      Math.abs(coordinates[0]) <= 180 && Math.abs(coordinates[1]) <= 90;
    // Only the verified parcel link accepted by Distributed Sites can supply a
    // different record's imagery and physical evidence.
    const universeId = row.kind === "universe" ? row.id : row.physicalSiteId ?? null;
    const identityDigest = createHash("sha256").update(JSON.stringify([
      row.id, row.city, row.streetAddress || "", row.apn || "", universeId, knownPoint ? coordinates : null,
    ])).digest("hex");
    const target: PropertyLinkTarget = {
      siteId: row.id, name: row.name, address: row.streetAddress || "", market: row.city,
      version: (parseInt(identityDigest.slice(0,8),16) % 2147483646) + 1,
      universeId, latitude: knownPoint ? coordinates[1] : null, longitude: knownPoint ? coordinates[0] : null,
    };
    targets.set(row.id, { target, anchor: universeId ?? row.id, identityDigest });
  }
  return { targets, deals: eligibleDeals, sites: eligibleSites.filter(s => !!targets.get(s.properties.site_id)) };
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
  return id.length <= 80 && Boolean(spaceIdentity(id));
}
