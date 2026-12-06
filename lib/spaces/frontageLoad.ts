import { frontageOrientation, resolveFrontageMetadata, siteFrontageOrientation } from "./frontage";
import { credibleStreetPoint } from "./groundLocation";
import { readSpaceInventory } from "./portfolioLoad";
import { spaceIdentity } from "./spaceIdentity";

export async function publicFrontageForSite(id: string) {
  if (!spaceIdentity(id)) return frontageOrientation();
  const site = (await readSpaceInventory()).find(item => item.id === id);
  const base = siteFrontageOrientation(site);
  const key = process.env.GOOGLE_STREET_VIEW_METADATA_KEY;
  if (!site || !key || !base.url) return base;
  const point = credibleStreetPoint(site);
  const coordinates = point && [point.lng, point.lat];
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
