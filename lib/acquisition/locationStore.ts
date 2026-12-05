import { createHash, randomUUID } from "node:crypto";
import type { Sql } from "../actions/db";
import { InputError, stamp } from "../actions/text";
import { locationInputs, type LocationDossier, type LocationObservation, type LocationPoint, type StreetQuery } from "./location";
import { arcgisAddressPoint, arcgisAttribution } from "./locationGeocoder";
import { projectKey, projectSitePredicate, projectUrlPrefix, type ProjectReview } from "./serverProjectReview";

type Lookup = {address_hash:string;state:"matched"|"ambiguous";latitude:number|null;longitude:number|null;checked_at:string};
const fingerprint = (q: StreetQuery) => createHash("sha256").update(JSON.stringify([q.street,q.city,q.state,q.zip].map(s=>s.toLowerCase()))).digest("hex");

// Verify access and fetch current observations in the same statement. A
// withdrawn share or newly mixed source hides project-scoped location evidence.
async function currentInputs(sql: Sql, ids:string[], scope?:ProjectReview|null) {
  const join = scope ? "CROSS JOIN (SELECT $2::text AS prefix,$3::text AS scope_key) grant_scope" : "";
  const filter = scope ? " AND "+projectSitePredicate : "";
  const values = scope ? [ids,projectUrlPrefix(scope),projectKey(scope)] : [ids];
  const result = await sql.query<{id:string;sources:LocationObservation[];queued:boolean;lookups:Lookup[]}>(`
    SELECT p.id,EXISTS(SELECT FROM acq_location_jobs j WHERE j.site_id=p.id) AS queued,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('sourceSystem',s.source_system,'recordKind',o.payload->'recordKind',
        'market',o.payload->'market','address',o.payload->'address','facts',o.payload->'facts','observedAt',o.payload->'observedAt',
        'sourceUrl',o.payload->'sourceUrl','sourceUpdatedAt',o.payload->'sourceUpdatedAt') ORDER BY o.site_version)
        FROM acq_sources s JOIN acq_observations o USING(source_system,source_key)
        WHERE s.site_id=p.id AND o.revision=s.current_revision),'[]'::jsonb) AS sources,
      COALESCE((SELECT jsonb_agg(to_jsonb(l)) FROM acq_location_lookups l WHERE l.site_id=p.id),'[]'::jsonb) AS lookups
    FROM acq_sites p ${join} WHERE p.id=ANY($1::uuid[]) ${filter}`,values);
  return result.rows.map(site=>{
    const {dossier,query}=locationInputs(site.sources);
    const hash=query ? fingerprint(query) : null;
    return {siteId:site.id,dossier,query,hash,queued:site.queued,lookup:site.lookups.find(row=>row.address_hash===hash)};
  });
}

async function currentInput(sql:Sql,siteId:string,scope?:ProjectReview|null) {
  const [input]=await currentInputs(sql,[siteId],scope);
  if (!input) throw new InputError("Acquisition property was not found.",404);
  return input;
}

export async function readLocation(sql: Sql, siteId:string, scope:ProjectReview|null, writable:boolean):Promise<LocationDossier> {
  return presentLocation(await currentInput(sql,siteId,scope),writable);
}

export async function readLocations(sql:Sql,ids:string[],scope:ProjectReview|null) {
  const inputs=await currentInputs(sql,ids,scope);
  return inputs.map(input=>({id:input.siteId,dossier:presentLocation(input,false)}));
}

function presentLocation(input:Awaited<ReturnType<typeof currentInput>>,writable:boolean):LocationDossier {
  const {dossier,query,queued,lookup}=input;
  if (!query) return dossier;
  if (lookup) {
    const source = {label:"Esri World Geocoding Service",url:arcgisAttribution,observedAt:stamp(lookup.checked_at)};
    if (lookup.state === "matched") return {...dossier,status:"geocoded",source,
      point:{latitude:lookup.latitude!,longitude:lookup.longitude!},message:"ArcGIS matched the submitted street address. Check the parcel, entrance and utility service separately."};
    return {...dossier,status:"needs-review",source,message:"The geocoder did not return a single precise match. Check the street, municipality and postal code or add source coordinates."};
  }
  if (!process.env.ARCGIS_STORED_GEOCODING_TOKEN?.trim()) {
    return {...dossier,status:queued ? "pending" : "available",canRequest:writable && !queued,
      message:queued ? "Lookup is queued until the stored-address geocoder is connected." : "This address can be queued. The stored-address geocoder has not been connected."};
  }
  return {...dossier,status:queued ? "pending" : "available",canRequest:writable && !queued,
    message:queued ? "An address lookup is queued. A precise match will appear here." : dossier.message};
}

export async function queueLocation(sql:Sql,siteId:string,scope:ProjectReview|null=null) {
  const {query,lookup} = await currentInput(sql,siteId,scope);
  if (!query || lookup) return {queued:false};
  await sql.query("INSERT INTO acq_location_jobs(site_id) VALUES($1) ON CONFLICT(site_id) DO NOTHING",[siteId]);
  return {queued:true};
}

type LookupFn = (address:StreetQuery,token:string)=>Promise<LocationPoint|null>;
export async function runLocationJobs(sql:Sql,token:string,geocode:LookupFn=arcgisAddressPoint,limit=4) {
  const counts = {inspected:0,matched:0,needsReview:0,skipped:0,retry:0,superseded:0};
  for(let i=0;i<limit;i++) {
    const lease = randomUUID();
    const job = await sql.query<{site_id:string}>(`
      WITH next AS (SELECT site_id FROM acq_location_jobs WHERE due_at<=now()
        ORDER BY due_at,site_id LIMIT 1 FOR UPDATE SKIP LOCKED)
      UPDATE acq_location_jobs j SET due_at=now()+interval '2 minutes',lease_id=$1,attempts=attempts+1
      FROM next WHERE j.site_id=next.site_id RETURNING j.site_id`,[lease]);
    if (!job.rows.length) break;
    const id = job.rows[0].site_id;
    counts.inspected++;
    try {
      const {hash,query,lookup} = await currentInput(sql,id);
      if (!query || lookup) {
        await sql.query("DELETE FROM acq_location_jobs WHERE site_id=$1 AND lease_id=$2",[id,lease]);
        counts.skipped++;
        continue;
      }
      const point = await geocode(query,token);
      // Save and acknowledge atomically. A source correction invalidates its
      // lease, so the old worker cannot complete the new address's lookup.
      const saved = await sql.query(`WITH owned AS (
        DELETE FROM acq_location_jobs WHERE site_id=$1 AND lease_id=$2 RETURNING site_id)
        INSERT INTO acq_location_lookups(site_id,address_hash,state,latitude,longitude)
        SELECT site_id,$3,$4,$5,$6 FROM owned ON CONFLICT DO NOTHING RETURNING state`,
        [id,lease,hash,point ? "matched" : "ambiguous",point?.latitude ?? null,point?.longitude ?? null]);
      if (!saved.rows.length) counts.superseded++;
      else if (point) counts.matched++;
      else counts.needsReview++;
    } catch {
      await sql.query(`UPDATE acq_location_jobs SET lease_id=NULL,
        due_at=now()+LEAST(attempts,24)*interval '1 hour' WHERE site_id=$1 AND lease_id=$2`,[id,lease]);
      counts.retry++;
    }
  }
  return counts;
}
