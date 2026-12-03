import { readDeals } from "../changes/read";
import { loadMapSites } from "../api/handlers/data/sites";
import { isProtectedId } from "../protectedSite";
import type { DealProps } from "../types";
import { frontageOrientation, resolveFrontageMetadata } from "./frontage";

export async function publicFrontageForSite(id: string) {
  const valid = /^(?:PIPE-(?:PHX|LAS|MIA|SNA)-\d{4,}|(?:PHX|LAS|MIA|SNA)-U\d{1,6}|WB-(?:PHX|LAS|MIA|SNA)-\d+)$/.test(id);
  if (!valid || isProtectedId(id)) return frontageOrientation();
  const feature = id.startsWith("PIPE-")
    ? (await readDeals()).features?.find(f => f.properties?.deal_id === id)
    : (await loadMapSites(null)).features.find(f => f.properties.site_id === id);
  if (!feature) return frontageOrientation();
  const coordinates = feature.geometry?.coordinates;
  const base = frontageOrientation(feature.properties as Pick<DealProps,"photos"|"street_view_url">,coordinates);
  const key = process.env.GOOGLE_STREET_VIEW_METADATA_KEY;
  if (!key || !base.url) return base;
  return resolveFrontageMetadata(base, coordinates, async params => {
    params.set("key",key);
    try {
      const response = await fetch("https://maps.googleapis.com/maps/api/streetview/metadata?" + params.toString(),
        {cache:"no-store",signal:AbortSignal.timeout(3000),redirect:"error"});
      if (!response.ok) return null;
      return await response.json();
    } catch { return null; }
  });
}
