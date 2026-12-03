import { viewpoint } from "@/lib/photos";
import { geodesicInverse } from "@/lib/spaces/measure";
import { worldPoint, type Aerial, type Point, type Zone } from "@/lib/spaces/options";

/** Only aim a known panorama. A parcel pin is a lookup, not a camera position. */
export function groundOrientation(source: string, image: Aerial | undefined, zone: Zone | undefined, edge: number | null) {
  if (!image?.bounds || !zone?.points.length) return null;
  let link: URL;
  try { link = new URL(source); } catch { return null; }
  if (link.protocol !== "https:" || !/^(?:www\.|maps\.)?google\.com$/.test(link.hostname)) return null;
  const value = link.searchParams.get("viewpoint") || viewpoint(source);
  if (!/^-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?$/.test(value)) return null;
  const [lat, lng] = value.split(",").map(Number);
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  const points = edge === null ? zone.points : [zone.points[edge], zone.points[(edge + 1) % zone.points.length]];
  if (points.some(p => !p)) return null;
  const target = points.reduce<Point>((sum, p) => [sum[0] + p[0] / points.length, sum[1] + p[1] / points.length], [0, 0]);
  const [endLng, endLat] = worldPoint(target, image.bounds);
  const bearing = geodesicInverse({lat, lng}, {lat: endLat, lng: endLng});
  if (!Number.isFinite(bearing.bearingDeg) || bearing.meters < 1) return null;
  const heading = String(Math.round((bearing.bearingDeg + 360) % 360) % 360);
  // Preserve pano= when supplied. Legacy links retain their filed camera on the original source link.
  if (link.searchParams.get("map_action") !== "pano") return { heading, url: null };
  link.searchParams.set("heading", heading);
  return { heading, url: link.toString() };
}
