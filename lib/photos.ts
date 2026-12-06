import type { SitePhoto } from "./types";
import { streetViewHref } from "./aerial";

export const LISTING_THUMB_CAP = 6;

const ROLE_ORDER = [
  "spare_land_annotated",
  "lot_aerial",
  "access_spare",
  "building",
  "street_level",
  "electrical",
  "listing",
] as const;

export const ROLE_LABEL: Record<string, string> = {
  spare_land_annotated: "Spare land",
  lot_aerial: "Aerial",
  access_spare: "Access",
  building: "Building",
  street_level: "Street level",
  electrical: "Electrical",
  listing: "Listing",
  street_frontage: "Street View",
};

const STILL = /streetviewpixels|maps\/api\/streetview|streetview|ggpht\.com|geo\d\.ggpht/i;
const PANO_AT = /@-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?,[^/\s]*3a/i;

export type PhotoCarrier = {
  photos?: SitePhoto[] | null;
  photo_status?: string | null;
  photo_diligence_count?: number | null;
  photo_listing_count?: number | null;
  street_view_url?: string | null;
};

export type PhotoCard = {
  photos: SitePhoto[];
  status: string;
  diligenceCount: number | null;
  listingCount: number | null;
  frontageUrl: string;
};

export type GalleryModel = {
  visible: boolean;
  statusLine: string;
  showGallery: boolean;
  diligence: SitePhoto[];
  listingThumbs: SitePhoto[];
  hiddenListing: number;
  slides: SitePhoto[];
  frontageUrl: string;
};

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

export function isPhotoDeferred(status: unknown) {
  return text(status).toLowerCase() === "deferred";
}

export function withDeferredPhotos<T>(properties: T) {
  return {...properties, photos: [], photo_status: "Deferred", street_view_url: ""};
}

export function isPanoUrl(url: string) {
  const value = text(url);
  if (!value.toLowerCase().startsWith("https://")) return false;
  let host = "";
  try {
    host = new URL(value).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return false;
  }
  if (host !== "google.com" && host !== "maps.google.com") return false;
  const lowered = value.toLowerCase();
  if (lowered.includes("map_action=pano") || lowered.includes("viewpoint=")) return true;
  if (lowered.includes("layer=c") && lowered.includes("cbll=")) return true;
  return PANO_AT.test(value);
}

export function isStreetViewStill(url: string) {
  return STILL.test(text(url));
}

export function isDirectImageUrl(url: string) {
  const value = text(url);
  if (!value.toLowerCase().startsWith("https://")) return false;
  if (isPanoUrl(value) || isStreetViewStill(value)) return false;
  const lowered = value.toLowerCase();
  if (lowered.includes("/drive/folders/") || lowered.includes("/file/d/")) return false;
  if (lowered.includes("drive.google.com/uc?") || lowered.includes("export=download") || lowered.includes("export=view")) {
    return false;
  }
  return true;
}

const LOCAL_PHOTO = /^\/api\/data\/photos\/[a-f0-9]{20}\.(?:jpe?g|png|webp|gif)$/;

export function isDriveHost(url: string) {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
    return host === "drive.google.com" || host === "docs.google.com" || host.endsWith("googleusercontent.com");
  } catch {
    return false;
  }
}

/** Same-origin cached image, or a non-Drive https image. Drive hosts sign the visitor out of the picture. */
export function imageCandidates(photo: SitePhoto, _size: "thumb" | "full"): string[] {
  if (photo.role === "street_frontage" || photo.visibility === "drive_only") return [];
  const view = text(photo.view_url);
  if (LOCAL_PHOTO.test(view)) return [view];
  if (view && isDirectImageUrl(view) && !isDriveHost(view)) return [view];
  return [];
}

export function viewpoint(url: string) {
  if (!isPanoUrl(url)) return "";
  const source = new URL(url);
  const value = source.searchParams.get("viewpoint") || source.searchParams.get("cbll")
    || source.pathname.match(/@(-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?)/)?.[1];
  if (!value || !/^-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?$/.test(value)) return "";
  const [lat,lng] = value.split(",").map(Number);
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? value : "";
}

export function streetViewEmbedSrc(url: string) {
  const point = viewpoint(url);
  if (!point) return "";
  const source = new URL(url);
  const candidate = source.searchParams.get("heading") || source.pathname.match(/,(-?\d+(?:\.\d+)?)h(?:,|\/|$)/)?.[1];
  const degrees = candidate && Number.isFinite(Number(candidate)) ? ((Number(candidate) % 360) + 360) % 360 : 0;
  return `https://www.google.com/maps?layer=c&cbll=${point}&cbp=12,${degrees},0,0,0&output=svembed`;
}

export function frontageUrl(photos: SitePhoto[] | null | undefined) {
  for (const photo of photos || []) {
    if (photo.visibility === "drive_only") continue;
    const url = text(photo.view_url);
    if (photo.role === "street_frontage" && isPanoUrl(url)) return url;
  }
  return "";
}

function countOf(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function orderedImages(photos: SitePhoto[]) {
  const rank = new Map<string, number>(ROLE_ORDER.map((role, index) => [role, index]));
  return photos
    .filter((photo) => photo.visibility !== "drive_only" && photo.role !== "street_frontage" && rank.has(photo.role))
    .filter((photo) => imageCandidates(photo, "full").length > 0)
    .map((photo, index) => ({ photo, index }))
    .sort((a, b) => (rank.get(a.photo.role) ?? 99) - (rank.get(b.photo.role) ?? 99) || a.index - b.index)
    .map((item) => item.photo);
}

function photoCount(count: number, kind: "site" | "listing") {
  return `${count} ${kind} photo${count === 1 ? "" : "s"}`;
}

/** Photo-set status: whether the expected photos are on file, then site photos and listing photos. */
export function photoStatusLine(status: string, diligenceCount: number | null, listingCount: number | null) {
  const label = text(status);
  if (isPhotoDeferred(label)) return "Photo set: deferred";
  const known = label === "Complete" || label === "Partial";
  const bits: string[] = [];
  if (diligenceCount != null && (diligenceCount > 0 || known)) bits.push(photoCount(diligenceCount, "site"));
  if (listingCount != null && (listingCount > 0 || known)) bits.push(photoCount(listingCount, "listing"));
  const counts = bits.join(" · ");
  if (label === "Complete" || label === "Partial") {
    const word = label.toLowerCase();
    return counts ? `Photo set: ${word} · ${counts}` : `Photo set: ${word}`;
  }
  return counts;
}

/** Counts the tiles the gallery actually shows, including a spare-land image the workbook total leaves out. */
export function photoSetSummary(status: string, slides: { role: string }[]) {
  let site = 0;
  let listing = 0;
  for (const slide of slides) {
    if (slide.role === "listing") listing += 1;
    else site += 1;
  }
  return photoStatusLine(status, site > 0 ? site : null, listing > 0 ? listing : null);
}

export function cardPhotos(primary?: PhotoCarrier | null, secondary?: PhotoCarrier | null): PhotoCard {
  const primaryPhotos = primary?.photos || [];
  const photos = primaryPhotos.length ? primaryPhotos : secondary?.photos || [];
  const deferred = isPhotoDeferred(primary?.photo_status) || isPhotoDeferred(secondary?.photo_status);
  const status = deferred ? "Deferred" : text(primary?.photo_status) || text(secondary?.photo_status);
  const diligenceCount = countOf(primary?.photo_diligence_count) ?? countOf(secondary?.photo_diligence_count);
  const listingCount = countOf(primary?.photo_listing_count) ?? countOf(secondary?.photo_listing_count);
  return {
    photos: deferred ? [] : photos,
    status,
    diligenceCount,
    listingCount,
    frontageUrl: deferred ? "" : frontageUrl(photos),
  };
}

export function withCardFrontage(card: PhotoCard, lat?:number|null, lng?:number|null, filed?:string|null):PhotoCard {
  if (isPhotoDeferred(card.status)) return {...card, frontageUrl:""};
  if (card.frontageUrl) return card;
  const frontageUrl=filed && isPanoUrl(filed) ? filed : streetViewHref(lat,lng);
  return frontageUrl ? {...card,frontageUrl} : card;
}

export function galleryModel(card: PhotoCard): GalleryModel {
  const deferred = isPhotoDeferred(card.status);
  const slides = deferred ? [] : orderedImages(card.photos);
  const statusLine = photoSetSummary(card.status, slides);
  const diligence = slides.filter((photo) => photo.role !== "listing");
  const listing = slides.filter((photo) => photo.role === "listing");
  const listingThumbs = listing.slice(0, LISTING_THUMB_CAP);
  const frontage = deferred ? "" : card.frontageUrl;
  const showGallery = slides.length > 0;
  return {
    visible: Boolean(statusLine || showGallery || frontage),
    statusLine,
    showGallery,
    diligence,
    listingThumbs,
    hiddenListing: listing.length - listingThumbs.length,
    slides,
    frontageUrl: frontage,
  };
}

export function roleLabel(role: string) {
  return ROLE_LABEL[role] || "Photo";
}

export function esriCredit(photo: SitePhoto) {
  if (photo.source !== "esri_world_imagery") return "";
  return text(photo.attribution) || "Esri";
}
