import { MAX_PHOTO_BYTES } from "../photos/bytes";
import { redisCommand } from "../redisCommand";
import { isolatedKey } from "../preview/safety";

type Location = { lat: number; lng: number };
type RecordData = Record<string, unknown>;
type RequestOptions = { signal?: AbortSignal; fetcher?: typeof fetch; cache?: typeof redisCommand };

export type KartaViewFrame = {
  id: string; sequenceId: string; imageUrl: string; sourceUrl: string;
  date: string; revision: string; distanceM: number; heading?: number; fieldOfView?: number;
  angleToSite?: number; bearingToSite: number; framing: "aligned" | "uncertain";
  attribution: string; licenseUrl: string;
};

const licenseUrl = "https://creativecommons.org/licenses/by-sa/4.0/";
const radians = Math.PI / 180;
const maxDistanceM = 135;
const numberIn = (raw: unknown, min: number, max: number) => {
  if (typeof raw !== "number" && !(typeof raw === "string" && raw.trim())) return undefined;
  const value = Number(raw);
  return Number.isFinite(value) && value >= min && value <= max ? value : undefined;
};

function distanceAndBearing(camera: Location, site: Location) {
  const from = camera.lat * radians, to = site.lat * radians, lon = (site.lng-camera.lng) * radians;
  const a = Math.sin((to-from)/2)**2 + Math.cos(from)*Math.cos(to)*Math.sin(lon/2)**2;
  const y = Math.sin(lon)*Math.cos(to);
  const x = Math.cos(from)*Math.sin(to) - Math.sin(from)*Math.cos(to)*Math.cos(lon);
  return {distance:12742000*Math.asin(Math.sqrt(Math.min(1,a))), bearing:(Math.atan2(y,x)/radians+360)%360};
}

function publicUrl(value: unknown) {
  if (typeof value !== "string" || value.length > 2000) return null;
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  return url.protocol === "https:" && !url.username && !url.password && !url.port && !url.search && !url.hash ? url : null;
}

/** The official CDN wraps an origin URL. Restrict both the CDN and its origin to processed photo paths. */
function storagePhoto(url: URL) {
  return /^storage\d+\.(?:openstreetcam|kartaview)\.org$/.test(url.hostname)
    && /^\/files\/photo\/\d{4}\/\d{1,2}\/\d{1,2}\/(?:lth|proc)\/[\w.-]+\.jpe?g$/i.test(url.pathname);
}

function permittedImageUrl(value: unknown) {
  const url = publicUrl(value);
  if (!url) return false;
  if (storagePhoto(url)) return true;
  if (url.hostname !== "cdn.kartaview.org") return false;
  const encoded = /^\/pr:sharp\/([\w-]+={0,2})$/.exec(url.pathname)?.[1];
  const origin = encoded && publicUrl(Buffer.from(encoded,"base64url").toString("utf8"));
  return !!origin && storagePhoto(origin);
}

function frameAt(site: Location, row: RecordData): KartaViewFrame | null {
  const id = String(row.id), sequenceId = String(row.sequenceId), index = String(row.sequenceIndex);
  if (!/^\d{1,18}$/.test(id) || !/^\d{1,18}$/.test(sequenceId) || !/^\d{1,9}$/.test(index) ||
      row.visibility !== "public" || row.status !== "active" || row.autoImgProcessingResult !== "BLURRED") return null;
  const imageUrl = [row.imageLthUrl,row.imageProcUrl,row.fileurlLTh,row.fileurlProc].find(permittedImageUrl);
  const date = typeof row.shotDate === "string" && /^(\d{4}-\d{2}-\d{2})(?:[ T]|$)/.exec(row.shotDate)?.[1];
  const timestamp = date ? Date.parse(date+"T00:00:00Z") : NaN;
  if (typeof imageUrl !== "string" || !date || !Number.isFinite(timestamp) ||
      new Date(timestamp).toISOString().slice(0,10) !== date || timestamp > Date.now()+86400000) return null;
  const lat = numberIn(row.lat,-90,90), lng = numberIn(row.lng,-180,180);
  if (lat === undefined || lng === undefined) return null;
  const {distance,bearing} = distanceAndBearing({lat,lng},site);
  if (distance > maxDistanceM) return null;
  // Zero is also the feed's sentinel for unknown heading or FOV. Don't describe those frames as north-facing.
  const heading = numberIn(row.heading,0.000001,360), fieldOfView = numberIn(row.fieldOfView,1,360);
  const angle = heading === undefined || distance < 2 ? undefined : Math.abs((bearing-heading+540)%360-180);
  const panoramic = row.projection === "SPHERE" || row.projection === "EQUIRECTANGULAR" || fieldOfView === 360;
  // Close to the property, a side row may be in shot even when the parcel center is behind the camera.
  if (!panoramic && distance > 20 && angle !== undefined && angle > (fieldOfView ? fieldOfView/2+25 : 100)) return null;
  const aligned = panoramic || (angle !== undefined && angle <= (fieldOfView ? fieldOfView/2 : 40));
  const revision = typeof row.dateProcessed === "string" ? row.dateProcessed.slice(0,32) : date;
  const user = row.user && typeof row.user === "object" ? (row.user as RecordData).username : undefined;
  const credit = typeof user === "string" && /^[\p{L}\p{N}_. -]{1,65}$/u.test(user) ? " · "+user : "";
  return {id,sequenceId,imageUrl,sourceUrl:"https://kartaview.org/details/"+sequenceId+"/"+index,date,revision,
    distanceM:Math.round(distance),heading,fieldOfView,angleToSite:angle === undefined ? undefined : Math.round(angle),
    bearingToSite:Math.round(bearing)%360,framing:aligned ? "aligned" : "uncertain",
    attribution:"© Grab and KartaView Contributors"+credit,licenseUrl};
}

async function bodyBytes(response: Response, limit: number): Promise<Buffer> {
  if (!response.ok || !response.body || Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel();
    throw Error("KartaView source unavailable.");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const {done,value} = await reader.read();
    if (done) return Buffer.concat(chunks,length);
    length += value.byteLength;
    if (length > limit) { await reader.cancel(); throw Error("KartaView source exceeds size limit."); }
    chunks.push(value);
  }
}

function deadline(signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(12000);
  return signal ? AbortSignal.any([signal,timeout]) : timeout;
}

const fields = ["id","sequenceId","sequenceIndex","visibility","status","autoImgProcessingResult","shotDate",
  "dateProcessed","lat","lng","heading","fieldOfView","projection","imageLthUrl","imageProcUrl","fileurlLTh","fileurlProc"];

/** Query a fixed half-kilometre grid, shared across sites. Site identifiers and exact parcel positions stay local. */
async function tileRows(site: Location, opts: RequestOptions) {
  const lat = (Math.round(site.lat*200)/200).toFixed(3), lng = (Math.round(site.lng*200)/200).toFixed(3);
  const key = isolatedKey("space-ground:kv-tile:v1:"+lat+":"+lng);
  const cache = opts.cache || redisCommand;
  const cached = await cache(["GET",key]).catch(()=>undefined);
  if (typeof cached === "string") {
    try {
      const rows: unknown = JSON.parse(cached);
      if (Array.isArray(rows) && rows.length <= 100 && rows.every(row=>row && typeof row==="object")) return rows as RecordData[];
    } catch { /* Rebuild an invalid or old entry. */ }
  }
  const url = new URL("https://api.kartaview.org/2.0/photo/");
  url.search = new URLSearchParams({lat,lng,radius:"550",zoomLevel:"18",
    orderBy:"id",orderDirection:"desc",itemsPerPage:"100"}).toString();
  const response = await (opts.fetcher||fetch)(url,{redirect:"error",cache:"no-store",signal:deadline(opts.signal)});
  const payload = JSON.parse((await bodyBytes(response,2*1024*1024)).toString("utf8"));
  if (Number(payload?.status?.apiCode)!==600 || !Array.isArray(payload.result?.data))
    throw Error("KartaView lookup unavailable.");
  const rows: RecordData[] = [];
  for (const raw of payload.result.data.slice(0,100)) {
    if (!raw || typeof raw !== "object") continue;
    const row = Object.fromEntries(fields.map(field=>[field,raw[field]]));
    if (typeof raw.user?.username === "string") row.user = {username:raw.user.username.slice(0,65)};
    rows.push(row);
  }
  await cache(["SET",key,JSON.stringify(rows),"EX",rows.length ? 7*86400 : 86400]).catch(()=>undefined);
  return rows;
}

/** The bounded sample may miss available imagery. Camera position and orientation never establish site identity. */
export async function discoverKartaView(site: Location, opts: RequestOptions = {}): Promise<KartaViewFrame[]> {
  if (numberIn(site.lat,-90,90) === undefined || numberIn(site.lng,-180,180) === undefined || (!site.lat && !site.lng)) return [];
  const frames = new Map<string,KartaViewFrame>();
  for (const row of await tileRows(site,opts)) {
    const frame = frameAt(site,row);
    if (frame) frames.set(frame.id,frame);
  }
  const ranked = [...frames.values()].sort((a,b)=> Number(b.framing==="aligned")-Number(a.framing==="aligned") ||
    b.date.localeCompare(a.date) || a.distanceM-b.distanceM || (a.angleToSite??180)-(b.angleToSite??180) || a.id.localeCompare(b.id));
  const selected: KartaViewFrame[] = [];
  for (const frame of ranked) {
    if (selected.some(other=>other.sequenceId===frame.sequenceId && Math.abs(other.distanceM-frame.distanceM)<20 &&
        Math.abs((other.bearingToSite-frame.bearingToSite+540)%360-180)<25)) continue;
    selected.push(frame);
    if (selected.length===3) break;
  }
  return selected;
}

export async function readKartaViewImage(frame: KartaViewFrame, signal?: AbortSignal, fetcher = fetch): Promise<Buffer> {
  let url = frame.imageUrl;
  const stop = deadline(signal);
  for (let attempt=0; attempt<3; attempt++) {
    if (!permittedImageUrl(url)) throw Error("Unexpected KartaView image location.");
    const response = await fetcher(url,{redirect:"manual",cache:"no-store",signal:stop});
    if ([301,302,303,307,308].includes(response.status)) {
      await response.body?.cancel();
      const move = response.headers.get("location");
      if (!move) break;
      url = new URL(move,url).href;
      continue;
    }
    if (response.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="image/jpeg") {
      await response.body?.cancel();
      throw Error("Invalid KartaView image type.");
    }
    const bytes = await bodyBytes(response,MAX_PHOTO_BYTES);
    if (bytes.length<4 || bytes[0]!==0xff || bytes[1]!==0xd8 || bytes[2]!==0xff) throw Error("Invalid KartaView JPEG.");
    return bytes;
  }
  throw Error("KartaView image redirect unavailable.");
}
