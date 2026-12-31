import type { VerificationFinding } from "./verification";
import { sourceStreetAddresses } from "./sourceStreetAddresses";
import type { AcquisitionSource } from "./serverTypes";

export type LocationPoint = { latitude: number; longitude: number };
export type LocationSource = { label: string; observedAt: string; url: string };
export type LocationDossier = {
  status: "source-pin" | "official-pin" | "linked-pin" | "geocoded" | "market-city" | "postcode-area" | "pending" | "available" | "needs-review" | "no-address" | "outside-coverage";
  address: string | null;
  point: LocationPoint | null;
  source: LocationSource | null;
  parcels: { value: string; source: LocationSource }[];
  message: string;
  canRequest: boolean;
  addressHash?: string;
  confirmMunicipality?: string;
  conflictingSources?: true;
  grid?: import("./locationGrid").LocalGrid;
  operatingMarket?: string;
  operatingArea?: {
    status: "inside" | "outside"; distanceMiles: number; boundary: string;
    diagram?: import("../selection/fleetAreaDiagram").FleetAreaDiagram;
    snapshotAt: string | null; pointBasis: "address-range" | "postcode-area" | "source-pin" | "reviewed-link" | "official-parcel";
  };
};
export type LocationObservation = Pick<AcquisitionSource, "sourceSystem"|"address"|"recordKind"|"market"|"facts"|"observedAt"|"sourceUrl"|"sourceUpdatedAt"> & Partial<Pick<AcquisitionSource,"siteName"|"sourceText">>;
export type StreetQuery = { street: string; city: string; state: string; zip: string; municipalityFromMarket?: true };
const sourceNames = {sheets: "Regional tracker", asana: "Asana referral", gmail: "Accepted property forward", manual: "Submitted evidence"};
const operatingMarketCodes = new Map([["phoenix","PHX"], ["phx","PHX"], ["las vegas","LAS"], ["las","LAS"], ["miami","MIA"], ["mia","MIA"]]);
const clean = (s: string) => s.trim().toLowerCase().replaceAll(".", "").replace(/\s+/g," ");
const factKey = (key: string) => clean(key).replace(/[_-]/g, " ");
const cityPattern = "[A-Za-z][A-Za-z.' -]{0,42}";
const addressPattern = new RegExp(
  "^([0-9]{1,7}[A-Za-z]? (?:[A-Za-z0-9.'-]+ ){1,8}(?:St(?:reet)?|Ave(?:nue)?|Rd|Road|Dr(?:ive)?|Ln|Lane|Blvd|Boulevard|Way|Ct|Court|Pl(?:ace)?|Ter(?:race)?|Cir(?:cle)?|Pkwy|Parkway|Hwy|Highway|Trl|Trail)(?:\\.)?(?: (?:N|NE|NW|E|S|SE|SW|W))?)" +
  "(?:,? (?:Unit|Ste|Suite|#) *[A-Za-z0-9-]{1,8})?, (" + cityPattern + "),? ([A-Z]{2})(?: (\\d{5})(?:-\\d{4})?)?(?:,? (?:US|USA|United States))?$", "i"
);
const stateByMarket = new Map([
  ["phx","AZ"],["phoenix","AZ"],["pinal","AZ"],["las","NV"],["las vegas","NV"],
  ["boston","MA"],["bos","MA"],["philadelphia","PA"],["phl","PA"],["minneapolis","MN"],["msp","MN"],
  ["san francisco","CA"],["los angeles","CA"],["austin","TX"],["dallas","TX"],["atlanta","GA"],
  ["mia","FL"],["miami","FL"],["miami-dade","FL"],["broward","FL"],["orange (fl)","FL"],["orlando","FL"]
]);

const cityByMarket=new Map([
  ["phx","Phoenix"],["phoenix","Phoenix"],["las","Las Vegas"],["las vegas","Las Vegas"],
  ["mia","Miami"],["miami","Miami"],["orlando","Orlando"],["boston","Boston"],["bos","Boston"],
  ["philadelphia","Philadelphia"],["phl","Philadelphia"],["minneapolis","Minneapolis"],["msp","Minneapolis"],
  ["san francisco","San Francisco"],["los angeles","Los Angeles"],["austin","Austin"],["dallas","Dallas"],["atlanta","Atlanta"]
]);
const usStates=new Set("AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY PR".split(" "));

// Listing notes around an otherwise complete civic address: a trailing
// "(MGM sublease)", "- Google Maps" or a unit after the state. Numbers, ranges
// and street names are never rewritten.
function withoutListingNotes(value: string) {
  let next = value.trim();
  for (let i = 0; i < 3; i++) {
    next = next.replace(/\s*\([^()]{1,60}\)\s*$/,"").replace(/\s*-\s*Google (?:Maps|Link)\s*$/i,"")
      .replace(/,\s*(?:Unit|Ste|Suite|#)\s*[A-Za-z0-9-]{1,8}\s*$/i,"").trim();
  }
  return next;
}

export function streetQuery(value: string, market: string, facts: Record<string,string>): StreetQuery | null {
  const parsed = civicStreetQuery(value, market, facts);
  if (parsed) return parsed;
  const cleaned = withoutListingNotes(value);
  return cleaned && cleaned !== value.trim() ? civicStreetQuery(cleaned, market, facts) : null;
}

function civicStreetQuery(value: string, market: string, facts: Record<string,string>): StreetQuery | null {
  const state = stateByMarket.get(clean(market));
  const overseas = /^(?:london|tokyo|dubai|abu dhabi|toronto|vancouver|montreal|sao paulo|mexico city)(?:$|\s*[-(])/i.test(market);
  if (overseas) return null;
  if (value.length > 180 || /[\r\n\t]/.test(value)) return null;
  const entries = Object.entries(facts);
  if (entries.some(([k,v]) => ["country","referral country","site country"].includes(factKey(k)) &&
      !["us","usa","united states","united states of america"].includes(clean(v)))) return null;
  const city = entries.find(([k])=>["municipality","site city","city"].includes(factKey(k)))?.[1];
  let address = value.trim().replace(/(?:\s*,\s*)+/g,", ").replace(/ +/g," ");
  let hint=false;
  if (!address.includes(",") && state) {
    const local=city || cityByMarket.get(clean(market));
    if (local && new RegExp("^"+cityPattern+"$").test(local)) {
      address+=", "+local+", "+state;
      hint=!city;
    }
  } else if (state && !addressPattern.test(address) && /^[^,]+, [A-Za-z][A-Za-z.' -]{0,42}$/.test(address) &&
             !usStates.has(address.split(", ")[1].toUpperCase())) {
    address+=", "+state;
  }
  const match = addressPattern.exec(address);
  if (!match || !usStates.has(match[3].toUpperCase()) || (state && match[3].toUpperCase() !== state)) return null;
  return {street:match[1], city:match[2], state:match[3].toUpperCase(), zip:match[4] ?? "",...(hint ? {municipalityFromMarket:true as const} : {})};
}

const ukPostcodePattern = /(?:^|[^A-Za-z0-9])((?:[A-Z]{1,2}[0-9][A-Z0-9]?|GIR) ?[0-9][A-Z]{2})(?![A-Za-z0-9])/g;
/** A single, complete UK postcode in an address. Two different postcodes are not a location. */
export function ukPostcode(value: string | null | undefined): string | null {
  if (!value || value.length > 240) return null;
  const found = new Set([...value.matchAll(ukPostcodePattern)].map(m => m[1].replace(/\s+/g,"").replace(/^(.+)(.{3})$/,"$1 $2")));
  return found.size === 1 ? [...found][0] : null;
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
    if (url.protocol !== "https:" || url.username || url.password || url.port || !["maps.google.com","www.google.com","google.com"].includes(url.hostname) ||
        (url.hostname !== "maps.google.com" && !/^\/maps(?:\/|$)/.test(url.pathname))) return null;
    // A /@ map camera may be blocks away. Accept only an explicitly pinned
    // numeric query or a single place-marker coordinate pair.
    const queries=[...url.searchParams.getAll("query"),...url.searchParams.getAll("q")];
    if (queries.length>1) return null;
    const pin=pair(queries[0] ?? "");
    if (!url.pathname.startsWith("/maps/place/")) {
      return /^(?:\/maps(?:\/search)?\/?|\/)$/.test(url.pathname) ? pin : null;
    }
    const markers=[...url.pathname.matchAll(/!3d(-?\d{1,2}(?:\.\d+)?)!4d(-?\d{1,3}(?:\.\d+)?)(?=!|\/|$)/g)];
    if (markers.length>1) return null;
    const marker=markers.length ? locationPoint(markers[0][1],markers[0][2]) : null;
    if (pin && marker && (pin.latitude!==marker.latitude || pin.longitude!==marker.longitude)) return null;
    return marker ?? pin;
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

export function locationInputs(rows: LocationObservation[]): {dossier:LocationDossier; query: StreetQuery|null; postcode?: string} {
  const base:LocationDossier = {status:"no-address", address:null, point:null, source:null, parcels:[], message:"Add a street address or source coordinates to locate this property.", canRequest:false};
  // A project reader can only match the market reported by their own visible sources.
  const markets = new Set(rows.filter(row => row.recordKind === "lead" && row.market.trim())
    .map(row => operatingMarketCodes.get(clean(row.market)) ?? "unknown"));
  if (markets.size === 1 && !markets.has("unknown")) base.operatingMarket = [...markets][0];
  const addresses = new Map<string,{address:string; source:LocationSource; query:StreetQuery|null}>();
  let unresolvedAddress: {address:string;source:LocationSource;query:null}|null=null;
  const points: {point:LocationPoint; source:LocationSource}[] = [];
  const seenParcels = new Set<string>();
  let eligible = false;
  for (const row of rows) {
    if (row.recordKind === "example") continue;
    const source = {label:sourceNames[row.sourceSystem], observedAt:row.sourceUpdatedAt ?? row.observedAt, url:row.sourceUrl || ""};
    const pin = mapPin(row.sourceUrl || "");
    if (pin) points.push({point:pin,source});
    for (const point of reportedPoints(row.facts)) points.push({point,source});
    const candidates=sourceStreetAddresses(row);
    if (row.recordKind==="lead" && row.address) candidates.unshift(row.address);
    for (const address of candidates) {
      const query=streetQuery(address,row.market,row.facts);
      if (!query) {
        if (row.recordKind==="lead" && address===row.address) {
          unresolvedAddress ??= {address,source,query:null};
          // Keep an incomplete civic address for conflict review. A property
          // nickname or an opaque listing link supplies no competing address.
          if (/^\d+[a-z]?\s+.+/i.test(address)) {
            const compatible=candidates.some(other=>{
              const parsed=streetQuery(other,row.market,row.facts);
              return parsed && clean(parsed.street)===clean(address);
            });
            if (!compatible) addresses.set(clean(address),{address,source,query:null});
          }
        }
        continue;
      }
      const key=[query.street,query.city,query.state].map(clean).join("|");
      const prior=addresses.get(key);
      const fullAddress=[query.street,query.city,query.state+(query.zip ? " "+query.zip : "")].join(", ");
      if (prior?.query?.zip && query.zip && prior.query.zip!==query.zip) addresses.set(key+"|"+query.zip,{address:fullAddress,source,query});
      else if (!prior || (!prior.query?.zip && query.zip) || (prior.query?.municipalityFromMarket && !query.municipalityFromMarket)) addresses.set(key,{address:fullAddress,source,query});
      eligible=true;
    }
    if (stateByMarket.has(clean(row.market))) eligible=true;
    if (row.recordKind!=="lead") continue;
    for (const [key,value] of Object.entries(row.facts)) {
      if (!["apn","parcel id","parcel number","assessor parcel number","assessor's parcel number","folio number"].includes(factKey(key))) continue;
      if (!/^(?=.*\d)[a-z\d][a-z\d /.-]{1,59}$/i.test(value) || seenParcels.has(clean(value))) continue;
      base.parcels.push({value,source});
      seenParcels.add(clean(value));
    }
  }
  const located = [...addresses.values()];
  if (!located.length && unresolvedAddress) located.push(unresolvedAddress);
  if (located.length === 1) { base.address = located[0].address; base.source = located[0].source; }
  if (located.length > 1 || points.some(a => Math.abs(a.point.latitude-points[0].point.latitude)>0.0001 ||
      Math.abs(a.point.longitude-points[0].point.longitude)>0.0001)) {
    return {dossier:{...base,status:"needs-review",conflictingSources:true,message:"Current sources disagree on the address or pin. Reconcile the property location."},query:null};
  }
  if (points[0]) return {dossier:{...base,...points[0],status:"source-pin",message:"Coordinates reported by a current source. Confirm the parcel and access on site."},query:null};
  if (!located.length) return {dossier:base,query:null};
  const {query} = located[0];
  if (!eligible) {
    // Outside U.S. Census coverage. A UK postcode can still place an approximate postcode-centre pin.
    const postcode = ukPostcode(located[0].address);
    if (postcode) return {dossier:{...base,status:"outside-coverage",message:"The UK postcode "+postcode+" can place an approximate pin at the centre of the postcode once the location lookup runs."},query:null,postcode};
    return {dossier:{...base,status:"outside-coverage",message:"U.S. Census address lookup needs a complete U.S. civic address. A submitted property pin can locate a site in any market."},query:null};
  }
  if (!query) return {dossier:{...base,status:"needs-review",message:"Provide a numbered street, municipality and state for a precise address lookup."},query:null};
  if (query.municipalityFromMarket) return {dossier:{...base,status:"available",confirmMunicipality:query.city,
    message:"The source gives a street but no municipality. The market suggests "+query.city+". Confirm that city before sending the displayed civic address to the U.S. Census Geocoder, or correct the referral."},query};
  return {dossier:{...base,status:"available",message:"A lookup sends the street, city, state and postal code to the U.S. Census Geocoder for an approximate street location."},query};
}

export function officialParcelSource(value:string|null) {
  if (!value) return false;
  try {
    const url=new URL(value);
    return url.protocol==="https:" && url.hostname.endsWith(".gov") && !url.username && !url.password;
  } catch { return false; }
}

function sameParcelAddress(native:StreetQuery,official:StreetQuery) {
  return clean(native.street)===clean(official.street) && native.state===official.state &&
    (native.municipalityFromMarket || clean(native.city)===clean(official.city)) &&
    (!native.zip || !official.zip || native.zip===official.zip);
}

/** A current, authorized official record may resolve a market hint for the same street and state. */
export function applyOfficialParcelLocations(input:ReturnType<typeof locationInputs>,reviews:VerificationFinding[]):ReturnType<typeof locationInputs> {
  const {dossier,query}=input;
  if (!reviews.length || dossier.conflictingSources) return input;
  const native=query ?? (dossier.address && streetQuery(dossier.address,"",{}));
  if (!native) return input;
  const verified=reviews.flatMap(finding=>{
    const location=finding.officialLocation;
    if (!location || finding.state!=="verified" || finding.method!=="official-record" || finding.depotCitation ||
        !finding.sourceUrl || !officialParcelSource(finding.sourceUrl)) return [];
    const address=streetQuery(location.address,"",{});
    const point=locationPoint(location.latitude,location.longitude);
    const source={label:finding.source,url:finding.sourceUrl,observedAt:finding.asOf};
    return address && point ? [{location,address,point,source}] : [];
  });
  if (!verified.length) return input;
  const {location,address,point,source}=verified[0];
  const parcelKey=(value:string)=>value.toLowerCase().replace(/[^a-z0-9]/g,"");
  const samePoint=(a:LocationPoint,b:LocationPoint)=>Math.abs(a.latitude-b.latitude)<=0.0001 && Math.abs(a.longitude-b.longitude)<=0.0001;
  const disagreement=!sameParcelAddress(native,address) || (dossier.point && !samePoint(dossier.point,point)) ||
    dossier.parcels.some(p=>parcelKey(p.value)!==parcelKey(location.parcel)) || verified.some(other=>
      !sameParcelAddress(address,other.address) || parcelKey(other.location.parcel)!==parcelKey(location.parcel) || !samePoint(other.point,point));
  if (disagreement) return {dossier:{...dossier,status:"needs-review",point:null,canRequest:false,confirmMunicipality:undefined,
    conflictingSources:true,message:"The current referral and official parcel records disagree on the location. Review the street, municipality, parcel and coordinates."},query:null};
  const civicAddress=[address.street,address.city,address.state+(address.zip?" "+address.zip:"")].join(", ");
  return {query:null,dossier:{...dossier,status:"official-pin",point,source,address:civicAddress,parcels:[{value:location.parcel,source}],
    confirmMunicipality:undefined,canRequest:false,message:"An official parcel record identifies this address and a point inside its boundary. Verify the entrance and the offered area separately."}};
}
