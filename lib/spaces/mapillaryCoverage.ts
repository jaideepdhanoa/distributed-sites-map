import { MAX_PHOTO_BYTES } from "../photos/bytes";
import { boundedBody, distanceAndBearing, type Location } from "./publicGroundFrame";

const endpoint = "https://mapillary.img.arcgis.com/arcgis/rest/services/Mapillary/FeatureServer/0/query";
const radiusMeters = 135;
const limit = 200;

type Candidate = {
  imageUrl: string; sourceUrl: string; attribution: string; licenseUrl: string; date: string;
  distance: number; bearing: number; sequence: string; framing: "aligned" | "uncertain";
};

function permittedUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 5000) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.port && !url.username && !url.password && !url.hash &&
      /^scontent(?:-[a-z0-9-]+)?(?:\.[a-z0-9-]+)*\.fbcdn\.net$/.test(url.hostname) &&
      /^\/m1\/v\/t6\/[A-Za-z0-9_.-]+$/.test(url.pathname);
  } catch { return false; }
}

function candidate(site: Location, feature: unknown): Candidate | null {
  if (!feature || typeof feature !== "object" || !("attributes" in feature) || !("geometry" in feature)) return null;
  const a = feature.attributes as Record<string, unknown> | null;
  const camera = feature.geometry as {x?:number;y?:number} | null;
  if (!a || !camera || typeof camera.y !== "number" || !Number.isFinite(camera.y) || Math.abs(camera.y)>90 ||
      typeof camera.x !== "number" || !Number.isFinite(camera.x) || Math.abs(camera.x)>180) return null;
  // The service's string Name preserves the full Mapillary image ID, including integers beyond JS precision.
  if (typeof a.Name !== "string" || !/^\d{1,24}$/.test(a.Name) || !permittedUrl(a.ImagePath) ||
      typeof a.CreatorName !== "string" || !/^[\p{L}\p{N}_. -]{1,100}$/u.test(a.CreatorName) || !a.CreatorName.trim() ||
      typeof a.AcquisitionDate !== "number" || !Number.isFinite(a.AcquisitionDate) ||
      a.AcquisitionDate <= 0 || a.AcquisitionDate > Date.now()) return null;
  const {distance,bearing} = distanceAndBearing({lat:camera.y,lng:camera.x},site);
  if (distance > radiusMeters) return null;
  const heading = a.CameraHeading, fov = a.HorizontalFieldOfView;
  const angle = typeof heading === "number" && heading >= 0 && heading <= 360 ?
    Math.abs((bearing-heading+540)%360-180) : undefined;
  const half = typeof fov === "number" && fov>0 && fov<=360 ? fov/2 : 40;
  const pano = a.OrientedImageryType === "360" || fov === 360;
  if (!pano && distance > 20 && angle !== undefined && angle > half+25) return null;
  return {imageUrl:a.ImagePath, sourceUrl:"https://www.mapillary.com/app/?pKey="+a.Name,
    attribution:"© "+a.CreatorName.trim()+" / Mapillary (CC BY-SA 4.0), via Esri",
    licenseUrl:"https://creativecommons.org/licenses/by-sa/4.0/", date:new Date(a.AcquisitionDate).toISOString().slice(0,10),
    sequence:typeof a.Sequence==="string"?a.Sequence:"", distance,bearing,framing:pano || (angle!==undefined && angle<=half)?"aligned":"uncertain"};
}

/** Send only a geographic envelope and fixed API arguments. Do not include addresses, record IDs or assessment text. */
export async function discoverMapillaryCoverage(site: Location, signal?: AbortSignal, fetcher = fetch) {
  if (!Number.isFinite(site.lat) || Math.abs(site.lat)>90 || !Number.isFinite(site.lng) || Math.abs(site.lng)>180 ||
      (!site.lat && !site.lng)) return {frames:[] as Candidate[],limited:true};
  const latDelta = radiusMeters/110000, lngDelta = latDelta/Math.max(0.001,Math.cos(site.lat*Math.PI/180));
  const envelope = [Math.max(-180,site.lng-lngDelta),Math.max(-90,site.lat-latDelta),
    Math.min(180,site.lng+lngDelta),Math.min(90,site.lat+latDelta)].map(n=>n.toFixed(6)).join(",");
  const url = new URL(endpoint);
  url.search = new URLSearchParams({f:"json",where:"1=1",geometry:envelope,geometryType:"esriGeometryEnvelope",
    inSR:"4326",outSR:"4326",orderByFields:"AcquisitionDate DESC",spatialRel:"esriSpatialRelIntersects",returnGeometry:"true",resultRecordCount:String(limit),
    outFields:"Name,CreatorName,AcquisitionDate,ImagePath,CameraHeading,HorizontalFieldOfView,OrientedImageryType,Sequence"}).toString();
  const stop = AbortSignal.timeout(6500);
  const response = await fetcher(url,{redirect:"error",cache:"no-store",signal:signal?AbortSignal.any([signal,stop]):stop});
  const payload = JSON.parse((await boundedBody(response,2*1024*1024)).toString("utf8"));
  // Esri omits the features member on a successful empty point-layer result.
  if (!payload?.error && payload?.features===undefined && payload?.geometryType==="esriGeometryPoint" &&
      payload?.objectIdFieldName==="OBJECTID" && payload?.spatialReference?.wkid===4326 &&
      payload?.exceededTransferLimit===false && Array.isArray(payload.fields) &&
      payload.fields.some((f:{name?:string}|null)=>f?.name==="ImagePath")) return {frames:[] as Candidate[],limited:false};
  if (payload?.error || !Array.isArray(payload?.features)) throw Error("Mapillary coverage unavailable.");
  const ranked: Candidate[] = payload.features.slice(0,limit).flatMap((feature:unknown)=>candidate(site,feature)??[]);
  ranked.sort((a,b)=>Number(b.framing==="aligned")-Number(a.framing==="aligned") || b.date.localeCompare(a.date) || a.distance-b.distance);
  const frames: Candidate[] = [];
  for (const frame of ranked) {
    if (frames.some(other=>other.sourceUrl===frame.sourceUrl || (other.sequence && other.sequence===frame.sequence &&
      Math.abs(other.distance-frame.distance)<20 && Math.abs((other.bearing-frame.bearing+540)%360-180)<25))) continue;
    frames.push(frame);
    if (frames.length===3) break;
  }
  return {frames,limited:payload.exceededTransferLimit === true || payload.features.length >= limit};
}

export async function readMapillaryImage(frame: Candidate, signal?: AbortSignal, fetcher = fetch) {
  if (!permittedUrl(frame.imageUrl)) throw Error("Unexpected Mapillary image location.");
  const stop = AbortSignal.timeout(6500);
  const response = await fetcher(frame.imageUrl,{redirect:"error",cache:"no-store",signal:signal?AbortSignal.any([signal,stop]):stop});
  if (response.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="image/jpeg") {
    await response.body?.cancel(); throw Error("Invalid Mapillary image type.");
  }
  const body = await boundedBody(response,MAX_PHOTO_BYTES);
  if (body.length<4 || body[0]!==0xff || body[1]!==0xd8 || body[2]!==0xff) throw Error("Invalid Mapillary JPEG.");
  return body;
}
