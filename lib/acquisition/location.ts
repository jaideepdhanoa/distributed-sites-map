import type { AcquisitionSource } from "./serverTypes";

export type LocationPoint = { latitude: number; longitude: number };
export type LocationSource = { label: string; observedAt: string; url: string };
export type LocationDossier = {
  status: "source-pin" | "geocoded" | "pending" | "available" | "needs-review" | "no-address" | "outside-coverage";
  address: string | null;
  point: LocationPoint | null;
  source: LocationSource | null;
  parcels: { value: string; source: LocationSource }[];
  message: string;
  canRequest: boolean;
  conflictingSources?: true;
  grid?: import("./locationGrid").LocalGrid;
};
export type LocationObservation = Pick<AcquisitionSource, "sourceSystem"|"address"|"recordKind"|"market"|"facts"|"observedAt"|"sourceUrl"|"sourceUpdatedAt">;
export type StreetQuery = { street: string; city: string; state: string; zip: string };
const sourceNames = {sheets: "Regional tracker", asana: "Asana referral", gmail: "Accepted property forward", manual: "Submitted evidence"};
const clean = (s: string) => s.trim().toLowerCase().replaceAll(".", "").replace(/\s+/g," ");
const factKey = (key: string) => clean(key).replace(/[_-]/g, " ");
const cityPattern = "[A-Za-z][A-Za-z.' -]{0,42}";
const addressPattern = new RegExp(
  "^([0-9]{1,7}[A-Za-z]? (?:[A-Za-z0-9.'-]+ ){1,8}(?:St(?:reet)?|Ave(?:nue)?|Rd|Road|Dr(?:ive)?|Ln|Lane|Blvd|Boulevard|Way|Ct|Court|Pl(?:ace)?|Ter(?:race)?|Cir(?:cle)?|Pkwy|Parkway|Hwy|Highway|Trl|Trail)(?:\\.)?(?: (?:N|NE|NW|E|S|SE|SW|W))?)" +
  "(?:,? (?:Unit|Ste|Suite|#) *[A-Za-z0-9-]{1,8})?, (" + cityPattern + "),? (AZ|NV|FL)(?: (\\d{5})(?:-\\d{4})?)?(?:,? (?:US|USA|United States))?$", "i"
);
const stateByMarket = new Map([
  ["phx","AZ"],["phoenix","AZ"],["pinal","AZ"],["las","NV"],["las vegas","NV"],
  ["mia","FL"],["miami","FL"],["miami-dade","FL"],["broward","FL"],["orange (fl)","FL"],["orlando","FL"]
]);

export function streetQuery(value: string, market: string, facts: Record<string,string>): StreetQuery | null {
  const state = stateByMarket.get(clean(market));
  const unassigned = ["","unknown","unassigned","pending review"].includes(clean(market));
  if ((!state && !unassigned) || value.length > 180 || /[\r\n\t]/.test(value)) return null;
  const entries = Object.entries(facts);
  if (entries.some(([k,v]) => ["country","referral country","site country"].includes(factKey(k)) &&
      !["us","usa","united states","united states of america"].includes(clean(v)))) return null;
  const city = entries.find(([k])=>["municipality","site city","city"].includes(factKey(k)))?.[1];
  let address = value.trim().replace(/\s*,\s*/g, ", ").replace(/ +/g, " ");
  if (!address.includes(",") && state && city && new RegExp("^"+cityPattern+"$").test(city)) address += ", "+city+", "+state;
  const match = addressPattern.exec(address);
  if (!match || (state && match[3].toUpperCase() !== state)) return null;
  return {street:match[1], city:match[2], state:match[3].toUpperCase(), zip:match[4] ?? ""};
}

export function locationPoint(lat: unknown, lng: unknown): LocationPoint | null {
  const decimal = (value: unknown) => typeof value === "number" ? value :
    typeof value === "string" && /^-?\d{1,3}(\.\d+)?$/.test(value.trim()) ? Number(value) : NaN;
  const latitude = decimal(lat), longitude = decimal(lng);
  return Number.isFinite(latitude) && Number.isFinite(longitude) &&
    Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180 && (latitude !== 0 || longitude !== 0)
    ? {latitude,longitude} : null;
}
function pair(value: string) {
  const parts = value.trim().split(/\s*,\s*/);
  return parts.length === 2 ? locationPoint(parts[0], parts[1]) : null;
}

export function mapPin(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || !["maps.google.com","www.google.com","google.com"].includes(url.hostname) ||
        (url.hostname !== "maps.google.com" && !/^\/maps(?:\/|$)/.test(url.pathname))) return null;
    // A /@ map camera may be blocks away. Accept only an explicitly pinned
    // numeric query or a single place-marker coordinate pair.
    const pin = pair(url.searchParams.get("query") ?? url.searchParams.get("q") ?? "");
    if (pin || !url.pathname.startsWith("/maps/place/")) return pin;
    const markers = [...url.pathname.matchAll(/!3d(-?\d{1,2}(?:\.\d+)?)!4d(-?\d{1,3}(?:\.\d+)?)(?=!|\/|$)/g)];
    return markers.length === 1 ? locationPoint(markers[0][1],markers[0][2]) : null;
  } catch { return null; }
}

function reportedPoints(facts: Record<string,string>) {
  const fields = new Map(Object.entries(facts).map(([k,v]) => [factKey(k),v]));
  const result = [locationPoint(fields.get("latitude") ?? fields.get("lat"), fields.get("longitude") ?? fields.get("lng") ?? fields.get("lon"))];
  for (const [k,v] of fields) {
    if (["coordinates","gps coordinates","site coordinates","lat/lng","lat/lon"].includes(k)) result.push(pair(v));
    if (["map link","google map link","google maps link","google maps","google maps url"].includes(k)) {
      result.push(mapPin(v));
    }
  }
  return result.filter((p): p is LocationPoint => p !== null);
}

export function locationInputs(rows: LocationObservation[]): {dossier:LocationDossier; query: StreetQuery|null} {
  const base:LocationDossier = {status:"no-address", address:null, point:null, source:null, parcels:[], message:"Add a street address or source coordinates to locate this property.", canRequest:false};
  const addresses = new Map<string,{address:string; source:LocationSource; query:StreetQuery|null}>();
  const points: {point:LocationPoint; source:LocationSource}[] = [];
  const seenParcels = new Set<string>();
  let eligible = false;
  for (const row of rows) {
    if (row.recordKind === "example") continue;
    const source = {label:sourceNames[row.sourceSystem], observedAt:row.sourceUpdatedAt ?? row.observedAt, url:row.sourceUrl || ""};
    const pin = mapPin(row.sourceUrl || "");
    if (pin) points.push({point:pin,source});
    if (row.recordKind !== "lead") continue;
    const query = row.address ? streetQuery(row.address,row.market,row.facts) : null;
    if (row.address) addresses.set(clean(row.address),{address:row.address,source,query});
    if (query || stateByMarket.has(clean(row.market))) eligible = true;
    for (const point of reportedPoints(row.facts)) points.push({point,source});
    for (const [key,value] of Object.entries(row.facts)) {
      if (!["apn","parcel id","parcel number","assessor parcel number","assessor's parcel number","folio number"].includes(factKey(key))) continue;
      if (!/^(?=.*\d)[a-z\d][a-z\d /.-]{1,59}$/i.test(value) || seenParcels.has(clean(value))) continue;
      base.parcels.push({value,source});
      seenParcels.add(clean(value));
    }
  }
  const located = [...addresses.values()];
  if (located.length === 1) { base.address = located[0].address; base.source = located[0].source; }
  if (located.length > 1 || points.some(a => Math.abs(a.point.latitude-points[0].point.latitude)>0.0001 ||
      Math.abs(a.point.longitude-points[0].point.longitude)>0.0001)) {
    return {dossier:{...base,status:"needs-review",conflictingSources:true,message:"Current sources disagree on the address or pin. Reconcile the property location."},query:null};
  }
  if (points[0]) return {dossier:{...base,...points[0],status:"source-pin",message:"Coordinates reported by a current source. Confirm the parcel and access on site."},query:null};
  if (!located.length) return {dossier:base,query:null};
  const {query} = located[0];
  if (!eligible) return {dossier:{...base,status:"outside-coverage",message:"Address lookup is available in the supported Arizona, Nevada and Florida markets. Add source coordinates for this market."},query:null};
  if (!query) return {dossier:{...base,status:"needs-review",message:"Provide a numbered street, municipality and state for a precise address lookup."},query:null};
  return {dossier:{...base,status:"available",message:"This address is ready for a location lookup."},query};
}
