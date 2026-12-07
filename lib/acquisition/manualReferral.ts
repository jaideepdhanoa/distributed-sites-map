import { mapPin } from "./location";
import { matchHint } from "./identityCandidates";
import { listingStreetAddress } from "./sourceStreetAddresses";
import type { AcquisitionSite } from "./serverTypes";

type ReferralFields = {
  name: string;
  address: string;
  market: string;
  uses: string;
  sourceUrl: string;
  documentUrl?: string;
  notes: string;
  fact: string;
  reading: string;
};

function listingUrl(value: string) {
  try {
    const url = new URL(value);
    if (/^https:\/\//i.test(value) && !/[\s\\]/.test(value) && url.protocol === "https:" && url.hostname && !url.username && !url.password) return url;
  } catch {}
  throw Error("Enter a complete HTTPS listing or source link without sign-in details.");
}

// Only infer an address from the mixed name/address field for an explicit numbered
// street. The dedicated address field accepts the submitter's local address format.
const numberedStreet = /^\d+[a-z]?(?:[-/]\d+)?\s+.+\b(?:street|st|road|rd|avenue|ave|boulevard|blvd|drive|dr|lane|ln|way|court|ct|terrace|ter|parkway|pkwy|place|pl|circle|cir|highway|hwy)\b/i;
const looksLikeLink = (value: string) => /^(?:[a-z][a-z\d+.-]*:|\/\/|www\.)/i.test(value);

export function manualReferral(fields: ReferralFields, site?: AcquisitionSite) {
  const nameLink = looksLikeLink(fields.name) ? listingUrl(fields.name) : null;
  const document = fields.documentUrl ? listingUrl(fields.documentUrl) : null;
  const source = fields.sourceUrl ? listingUrl(fields.sourceUrl) : (nameLink || document);
  if (nameLink && source?.href !== nameLink.href) throw Error("Enter one listing link per referral, or add the other link as evidence after saving.");
  if (looksLikeLink(fields.address)) throw Error("Enter a street address here and put the URL in the listing link field.");
  const reported = fields.address || site?.address || (!nameLink && numberedStreet.test(fields.name) ? fields.name : "");
  const linkAddress = source && listingStreetAddress(source.href);
  const address = reported || linkAddress || "";
  const point = source && mapPin(source.href);
  const canIdentify = !nameLink && Boolean(fields.name);
  if (!site && !canIdentify && !address && !source) throw Error("Enter a street address, property name or listing link.");
  if (Boolean(fields.fact) !== Boolean(fields.reading)) throw Error("Enter both a fact name and its observed value.");
  if (site && !fields.notes && !source && !fields.fact && !fields.address) throw Error("Add an evidence note, address, source link or observed fact.");

  const siteName = canIdentify ? fields.name : (site?.recordKind === "lead" && site.name) || address || site?.name || (point && `Map pin · ${point.latitude}, ${point.longitude}`) || `Listing from ${source!.hostname}`;
  if (siteName.length > 400) throw Error("Add a shorter property name. The full street address can stay in the address field.");
  const siteUses = site?.uses ?? [...new Set(fields.uses.split(",").map(use=>use.trim()).filter(Boolean))];
  const unresolved = !address && !point && !canIdentify && (!site || site.recordKind === "unresolved");
  const recordKind = site?.recordKind === "example" ? "example" : unresolved ? "unresolved" : "lead";
  const facts:Record<string,string> = fields.fact ? { [fields.fact]: fields.reading } : {};
  if (document) {
    const duplicateField = Object.keys(facts).find(field => field.toLowerCase() === "flyer / links");
    if (duplicateField && facts[duplicateField] !== fields.documentUrl) throw Error("Use the flyer field for the original and a different fact name for the other observation.");
    if (!duplicateField) facts["Flyer / Links"] = fields.documentUrl!;
  }
  if (!reported && linkAddress) facts["Address evidence"] = "Street address written in the submitted listing or map link. Verify against the original property source.";
  return {
    sourceSystem: "manual" as const,
    siteName, market: fields.market || site?.market || "Unassigned", ...(address && {address}),
    uses: siteUses, sourceText: fields.notes,
    ...(source && {sourceUrl: fields.sourceUrl || (nameLink ? fields.name : fields.documentUrl)}),
    facts,
    recordKind,
  };
}

function sourceIdentity(value: string) {
  try { return listingUrl(value).href; }
  catch { return ""; }
}

// Compare current authorized data only. A hint never changes the target of a save.
export function existingReferralMatches(sites: AcquisitionSite[], name: string, address: string, market: string, sourceUrl: string) {
  const known = (value: string) => value.trim().normalize("NFKC").toLowerCase();
  const link = sourceIdentity(sourceUrl || name);
  const location = known(address || (numberedStreet.test(name) ? name : "") || listingStreetAddress(link) || "");
  const siteName = known(name);
  if (!link && !location && (!market || siteName.length < 5)) return [];
  return sites.flatMap(site => {
    if (site.recordKind === "example") return [];
    if (link && site.sources.some(s => s.isCurrent && s.sourceUrl && sourceIdentity(s.sourceUrl) === link)) {
      return [{site, reason:"Same source link"}];
    }
    if (market) {
      const hint = matchHint({id:"",name,market,address:location || null,recordKind:"lead"},site);
      if (hint) return [{site,reason:hint}];
    } else if (location && known(site.address || "") === location) {
      return [{site,reason:"Same address"}];
    }
    return [];
  });
}
