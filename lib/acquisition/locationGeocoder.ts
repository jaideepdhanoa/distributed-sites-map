import { locationPoint, type LocationPoint, type StreetQuery } from "./location";

const endpoint="https://geocoding.geo.census.gov/geocoder/locations/onelineaddress";
export const censusAttribution="https://www.census.gov/programs-surveys/geography/technical-documentation/complete-technical-documentation/census-geocoder.html";
const abbreviations:Record<string,string>={
  street:"st",avenue:"ave",road:"rd",drive:"dr",lane:"ln",boulevard:"blvd",court:"ct",
  place:"pl",terrace:"ter",circle:"cir",parkway:"pkwy",highway:"hwy",trail:"trl",
  north:"n",south:"s",east:"e",west:"w",northeast:"ne",northwest:"nw",southeast:"se",southwest:"sw"
};
const words=(value:string)=>value.toLowerCase().replace(/[.']/g,"").trim().split(/\s+/).map(w=>abbreviations[w] ?? w).join(" ");

export async function censusAddressPoint(address:StreetQuery,send:typeof fetch=fetch):Promise<LocationPoint|null> {
  const url=new URL(endpoint);
  url.search=new URLSearchParams({address:[address.street,address.city,address.state+" "+address.zip].join(", ").trim(),
    benchmark:"Public_AR_Current",format:"json"}).toString();
  const response=await send(url,{redirect:"error",cache:"no-store",signal:AbortSignal.timeout(6500)});
  if (!response.ok) throw Error("Census geocoder unavailable");
  const data=await response.json();
  const matches=data?.result?.addressMatches;
  if (!Array.isArray(matches)) throw Error("Census geocoder unavailable");
  if (matches.length!==1) return null;
  const match=matches[0], components=match?.addressComponents;
  const street=typeof match?.matchedAddress==="string" ? match.matchedAddress.split(",")[0] : "";
  if (!street || words(street)!==words(address.street) || typeof components?.city!=="string" ||
    words(components.city)!==words(address.city) || components.state!==address.state ||
    (address.zip && components.zip!==address.zip)) return null;
  return locationPoint(match.coordinates?.y,match.coordinates?.x);
}
