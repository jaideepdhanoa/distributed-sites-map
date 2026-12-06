import type { SpaceSite } from "./spacePortfolio";

type SiteLocation = Pick<SpaceSite, "geometry" | "streetAddress" | "coordStatus" | "name" | "operating">;

export function groundLocationBlocker(site: SiteLocation): string | null {
  const description = [site.streetAddress, site.name, site.operating].join(" ");
  if (/address (?:to come|after NDA|(?:is )?(?:withheld|undisclosed))|(?:withheld|undisclosed) (?:street )?address/i.test(description)) {
    return "The street address is withheld.";
  }
  if (/^(?:unknown|unlocated|failed|missing|unverified|city(?: only)?|approximate)$/i.test(site.coordStatus?.trim() || "") ||
      /address (?:is )?(?:unknown|unconfirmed)/i.test(description)) {
    return "The site location needs confirmation.";
  }
  const point = site.geometry?.coordinates;
  if (site.geometry?.type !== "Point" || !Array.isArray(point)) return "Site coordinates are missing.";
  const [lng, lat] = point;
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (!lat && !lng)) {
    return "The site coordinates are invalid.";
  }
  return null;
}

export function credibleStreetPoint(site: SiteLocation): { lat: number; lng: number } | null {
  if (groundLocationBlocker(site)) return null;
  const [lng, lat] = site.geometry!.coordinates as number[];
  return { lat, lng };
}
