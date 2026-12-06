import { isExcludedSite } from "../alerts/excluded";
import { positionInMappedPolygon } from "../selection/visitServiceArea";
import type { LocationPoint } from "./location";

export type CachedParcelScreen = {
  status: "candidate" | "ambiguous" | "no-match" | "unavailable";
  parcel?: { apn: string; county: string };
  snapshotAt: string | null;
};

const counties = new Map([
  ["PHX", ["Maricopa", "Pinal"]], ["LAS", ["Clark"]], ["MIA", ["Miami-Dade", "Broward", "Orange"]],
]);

/** The snapshot covers selected properties. A hit locates the pin on a county polygon;
 * it cannot identify the offered unit or establish parcel control. */
export function screenCachedParcels(point: LocationPoint, market: string | undefined, raw: unknown, snapshotAt: string | null): CachedParcelScreen {
  const eligible = counties.get(market || "");
  const unavailable: CachedParcelScreen = { status: "unavailable", snapshotAt };
  if (!eligible || !Number.isFinite(point.latitude) || !Number.isFinite(point.longitude) ||
      Math.abs(point.latitude) > 90 || Math.abs(point.longitude) > 180 ||
      !raw || typeof raw !== "object" || !("features" in raw) || !Array.isArray(raw.features)) return unavailable;

  let hasCoverage = false;
  const hits = new Map<string, { apn: string; county: string }>();
  for (const feature of raw.features) {
    const p = feature?.properties;
    if (!p || p.city !== market || p.role !== "parcel" || p.quarantine || isExcludedSite(p.site_id) || isExcludedSite(p.deal_id)) continue;
    const name = typeof p.county === "string" ? p.county.trim().replace(/ County$/i, "").toLowerCase() : "";
    const county = eligible.find(c => c.toLowerCase() === name);
    if (!county) continue;
    const position = positionInMappedPolygon(feature.geometry, [point.longitude, point.latitude]);
    if (!position) continue;
    hasCoverage = true;
    if (position === "outside") continue;
    const apn = typeof p.county_apn === "string" ? p.county_apn.trim() : "";
    if (position === "boundary" || !/^[\da-z][\da-z. -]{0,39}$/i.test(apn) || !/\d/.test(apn)) return { status: "ambiguous", snapshotAt };
    hits.set(county + "/" + apn.toUpperCase().replace(/[^A-Z0-9]/g, ""), { county, apn });
    if (hits.size > 1) return { status: "ambiguous", snapshotAt };
  }
  const [parcel] = hits.values();
  if (parcel) return { status: "candidate", parcel, snapshotAt };
  return hasCoverage ? { status: "no-match", snapshotAt } : unavailable;
}
