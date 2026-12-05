import { locationPoint, type LocationPoint, type StreetQuery } from "./location";

const endpoint = "https://geocode-api.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates";
export const arcgisAttribution = "https://developers.arcgis.com/rest/geocode/find-address-candidates/";
const abbreviations: Record<string,string> = {
  street:"st",avenue:"ave",road:"rd",drive:"dr",lane:"ln",boulevard:"blvd",court:"ct",
  place:"pl",terrace:"ter",circle:"cir",parkway:"pkwy",highway:"hwy",trail:"trl",
  north:"n",south:"s",east:"e",west:"w",northeast:"ne",northwest:"nw",southeast:"se",southwest:"sw"
};
const words = (value:string) => value.toLowerCase().replace(/[.']/g,"").trim().split(/\s+/).map(w=>abbreviations[w] ?? w).join(" ");

export async function arcgisAddressPoint(address: StreetQuery, token: string, send:typeof fetch=fetch):Promise<LocationPoint|null> {
  // Persisted matches require the service's stored-geocoding entitlement. Only
  // address components are sent. The source, property ID and narrative stay private.
  const body = new URLSearchParams({
    f:"json", token, forStorage:"true", Address:address.street, City:address.city, Region:address.state,
    Postal:address.zip, sourceCountry:"USA", outSR:"4326", maxLocations:"3", locationType:"rooftop",
    outFields:"Addr_type,StAddr,City,RegionAbbr,Postal,Country"
  });
  const response = await send(endpoint,{method:"POST",body,redirect:"error",cache:"no-store",signal:AbortSignal.timeout(6000)});
  if (!response.ok) throw Error("Geocoder unavailable");
  const data = await response.json();
  if (!data || data.error || !Array.isArray(data.candidates)) throw Error("Geocoder unavailable");
  const eligible:LocationPoint[] = [];
  for (const candidate of data.candidates) {
    const a = candidate?.attributes;
    if (!a || typeof candidate.score !== "number" || candidate.score < 95 ||
        !["PointAddress","Subaddress"].includes(a.Addr_type) || a.Country !== "USA" || a.RegionAbbr !== address.state ||
        typeof a.City !== "string" || words(a.City) !== words(address.city) ||
        typeof a.StAddr !== "string" || words(a.StAddr) !== words(address.street) ||
        (address.zip && a.Postal !== address.zip)) continue;
    const point = locationPoint(candidate.location?.y,candidate.location?.x);
    if (point && !eligible.some(p=>p.latitude===point.latitude && p.longitude===point.longitude)) eligible.push(point);
  }
  return eligible.length === 1 ? eligible[0] : null;
}
