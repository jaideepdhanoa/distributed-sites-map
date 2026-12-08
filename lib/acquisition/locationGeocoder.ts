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

const postcodeEndpoint="https://api.postcodes.io/postcodes";
export const postcodeAttribution="https://postcodes.io/about";

/** UK postcode centres from postcodes.io (ONS Postcode Directory), one bulk request of up to 100 postcodes, no account. */
export async function postcodeCentroids(postcodes:string[],send:typeof fetch=fetch):Promise<Map<string,LocationPoint|null>> {
  const unique=[...new Set(postcodes)];
  const found=new Map<string,LocationPoint|null>();
  if (!unique.length) return found;
  if (unique.length>100) throw Error("Too many postcodes for one request");
  const response=await send(postcodeEndpoint,{method:"POST",redirect:"error",cache:"no-store",signal:AbortSignal.timeout(6500),
    headers:{"Content-Type":"application/json"},body:JSON.stringify({postcodes:unique})});
  if (!response.ok) throw Error("Postcode lookup unavailable");
  const data=await response.json();
  if (!Array.isArray(data?.result)) throw Error("Postcode lookup unavailable");
  const key=(value:unknown)=>typeof value==="string" ? value.replace(/\s+/g,"").toUpperCase() : "";
  const results=new Map<string,unknown>(data.result.map((row:{query?:unknown;result?:unknown})=>[key(row?.query),row?.result]));
  for (const postcode of unique) {
    const result=results.get(key(postcode)) as {postcode?:unknown;latitude?:unknown;longitude?:unknown}|null|undefined;
    if (result===undefined) continue;
    found.set(postcode,result && key(result.postcode)===key(postcode) ? locationPoint(result.latitude,result.longitude) : null);
  }
  // A recently retired postcode still locates its former area. Only unmatched
  // postcodes are rechecked, one request each.
  for (const [postcode,point] of found) {
    if (point) continue;
    const retired=await send(postcodeEndpoint.replace(/postcodes$/,"terminated_postcodes/")+encodeURIComponent(postcode.replace(/\s+/g,"")),
      {redirect:"error",cache:"no-store",signal:AbortSignal.timeout(6500)});
    if (retired.status===404) continue;
    if (!retired.ok) throw Error("Postcode lookup unavailable");
    const result=(await retired.json())?.result;
    if (result && key(result.postcode)===key(postcode)) found.set(postcode,locationPoint(result.latitude,result.longitude));
  }
  return found;
}
