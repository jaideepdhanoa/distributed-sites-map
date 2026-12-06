import { frontageUrl, isPanoUrl, isPhotoDeferred, viewpoint, type PhotoCarrier } from "../photos";
import { credibleStreetPoint, photoReviewDeferred } from "./groundLocation";
import type { SpaceSite } from "./spacePortfolio";

export type FrontageOrientation = {
  status: "filed" | "available" | "lookup" | "unavailable" | "unknown";
  url: string | null;
  captured: string | null;
  label: string;
};

function coordinatePair(value: unknown): [number, number] | null {
  if (!Array.isArray(value) || value.length !== 2) return null;
  const [lng, lat] = value;
  if (typeof lat !== "number" || !Number.isFinite(lat) || Math.abs(lat) > 90 ||
      typeof lng !== "number" || !Number.isFinite(lng) || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) return null;
  return [lng, lat];
}

function captureDate(value: unknown): string | null {
  return typeof value === "string" && /^\d{4}(?:-(?:0[1-9]|1[0-2]))?$/.test(value) ? value : null;
}

function fallbackUrl(coords: [number, number]) {
  return "https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=" + coords[1] + "," + coords[0];
}

export function frontageOrientation(site?: PhotoCarrier, coordinates?: unknown): FrontageOrientation {
  if (isPhotoDeferred(site?.photo_status))
    return {status:"unknown", url:null, captured:null, label:"Photo review is deferred on the site record."};
  const link = site?.street_view_url?.trim();
  const filed = (link && isPanoUrl(link) && link) || frontageUrl(site?.photos);
  if (filed) return {status:"filed", url:filed, captured:null, label:"Filed Street View link · capture date unverified"};
  const point = coordinatePair(coordinates);
  if (point) return {status:"lookup", url:fallbackUrl(point), captured:null, label:"Look up street imagery at the site"};
  return {status:"unknown", url:null, captured:null, label:"Street View location unavailable"};
}

export function siteFrontageOrientation(site?: SpaceSite) {
  if (!site) return frontageOrientation();
  if (photoReviewDeferred(site)) return frontageOrientation({photo_status:"Deferred"});
  const point = credibleStreetPoint(site);
  return frontageOrientation(site.source, point && [point.lng, point.lat]);
}

type Metadata = {status?: string; pano_id?: string; date?: string; location?: {lat?: number; lng?: number}};
type RequestMetadata = (params: URLSearchParams) => Promise<Metadata | null>;

/** Availability applies to the nearby panorama; area visibility and stall counts are assessed separately. */
export async function resolveFrontageMetadata(base: FrontageOrientation, coordinates: unknown, request: RequestMetadata): Promise<FrontageOrientation> {
  if (!base.url) return base;
  const filed = new URL(base.url);
  const candidate = filed.searchParams.get("pano") || filed.pathname.match(/!1s([\w-]+)!/)?.[1];
  const id = candidate && /^[\w-]{1,160}$/.test(candidate) ? candidate : null;
  const point = coordinatePair(coordinates);
  const location = viewpoint(base.url) || (point ? point[1] + "," + point[0] : "");
  let meta = id ? await request(new URLSearchParams({pano:id})) : null;
  if (id && (!meta || !["OK","NOT_FOUND","ZERO_RESULTS"].includes(meta.status || ""))) return base;
  if (meta?.status !== "OK" && location)
    meta = await request(new URLSearchParams({location, radius:"50", source:"outdoor"}));
  if (!meta) return base;
  if (meta.status === "ZERO_RESULTS" || meta.status === "NOT_FOUND")
    return {...base, status:"unavailable", label:"No panorama found at this location"};
  if (meta.status !== "OK" || !meta.pano_id || !/^[\w-]{1,160}$/.test(meta.pano_id)) return base;
  const url = new URL("https://www.google.com/maps/@");
  url.searchParams.set("api","1");
  url.searchParams.set("map_action","pano");
  url.searchParams.set("pano",meta.pano_id);
  const camera = coordinatePair([meta.location?.lng,meta.location?.lat]);
  if (camera) url.searchParams.set("viewpoint",camera[1] + "," + camera[0]);
  else if (location) url.searchParams.set("viewpoint",location);
  // A saved heading applies to its own camera position only.
  if (id === meta.pano_id) for (const field of ["heading","pitch","fov"]) {
    const v = filed.searchParams.get(field);
    if (v && /^-?\d+(?:\.\d+)?$/.test(v)) url.searchParams.set(field,v);
  }
  const captured = captureDate(meta.date);
  return {status:"available",url:url.toString(),captured,label:captured ? "Nearby panorama · " + captured : "Nearby panorama · capture date unavailable"};
}
