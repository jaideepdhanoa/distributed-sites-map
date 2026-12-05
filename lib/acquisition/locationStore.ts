import { createHash, randomUUID } from "node:crypto";
import type { Sql } from "../actions/db";
import { InputError, stamp } from "../actions/text";
import { locationInputs, type LocationDossier, type LocationObservation, type LocationPoint, type StreetQuery } from "./location";
import { censusAddressPoint, censusAttribution } from "./locationGeocoder";
import { projectKey, projectSitePredicate, projectUrlPrefix, type ProjectReview } from "./serverProjectReview";

type Lookup = {address_hash:string;state:"matched"|"ambiguous";latitude:number|null;longitude:number|null;checked_at:string};
export const automaticCensus = () => process.env.ACQUISITION_CENSUS_AUTOMATIC==="1";
const fingerprint = (q: StreetQuery) => createHash("sha256").update(JSON.stringify([q.street,q.city,q.state,q.zip,q.municipalityFromMarket ? "market hint" : "source city"].map(s=>s.toLowerCase()))).digest("hex");

// Verify access and fetch current observations in the same statement. A
// withdrawn share or newly mixed source hides project-scoped location evidence.
async function currentInputs(sql: Sql, ids:string[], scope?:ProjectReview|null) {
  const join = scope ? "CROSS JOIN (SELECT $2::text AS prefix,$3::text AS scope_key) grant_scope" : "";
  const filter = scope ? " AND "+projectSitePredicate : "";
  const values = scope ? [ids,projectUrlPrefix(scope),projectKey(scope)] : [ids];
  const result = await sql.query<{id:string;sources:LocationObservation[];queued:boolean;approved_hash:string|null;lookups:Lookup[]}>(`
    SELECT p.id,j.site_id IS NOT NULL AS queued,j.approved_address_hash AS approved_hash,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('sourceSystem',s.source_system,'recordKind',o.payload->'recordKind',
        'market',o.payload->'market','siteName',o.payload->'siteName','sourceText',o.payload->'sourceText','address',o.payload->'address','facts',o.payload->'facts','observedAt',o.payload->'observedAt',
        'sourceUrl',o.payload->'sourceUrl','sourceUpdatedAt',o.payload->'sourceUpdatedAt') ORDER BY o.site_version)
        FROM acq_sources s JOIN acq_observations o USING(source_system,source_key)
        WHERE s.site_id=p.id AND o.revision=s.current_revision),'[]'::jsonb) AS sources,
      COALESCE((SELECT jsonb_agg(to_jsonb(l)) FROM acq_location_lookups l WHERE l.site_id=p.id),'[]'::jsonb) AS lookups
    FROM acq_sites p LEFT JOIN acq_location_jobs j ON j.site_id=p.id ${join} WHERE p.id=ANY($1::uuid[]) ${filter}`,values);
  return result.rows.map(site=>{
    const {dossier,query}=locationInputs(site.sources);
    const hash=query ? fingerprint(query) : null;
    return {siteId:site.id,dossier,query,hash,queued:site.queued,approvedHash:site.approved_hash,lookup:site.lookups.find(row=>row.address_hash===hash)};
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
  const {dossier,query,queued,lookup,hash,approvedHash}=input;
  if (!query) return dossier;
  if (lookup) {
    const source = {label:"U.S. Census Geocoder · current address ranges",url:censusAttribution,observedAt:stamp(lookup.checked_at)};
    if (lookup.state === "matched") return {...dossier,status:"geocoded",source,
      point:{latitude:lookup.latitude!,longitude:lookup.longitude!},message:(query.municipalityFromMarket ? "A reviewer confirmed the municipality suggested by the market. " : "")+"U.S. Census matched the street address to its address range. The approximate point can help screen the area. Verify the parcel and entrance against property evidence."};
    return {...dossier,status:"needs-review",source,message:"U.S. Census did not return a single matching street address. Check the street, municipality and postal code or add source coordinates."};
  }
  const pending=queued && ((automaticCensus() && !query.municipalityFromMarket) || approvedHash===hash);
  return {...dossier,status:pending ? "pending" : "available",canRequest:writable && !pending,
    ...(writable && !pending && hash ? {addressHash:hash} : {}),
    message:pending ? "A U.S. Census address lookup is queued. Refresh to see its result." : dossier.message};
}

export async function queueLocation(sql:Sql,siteId:string,scope:ProjectReview|null,expectedHash:string) {
  const {query,hash,lookup}=await currentInput(sql,siteId,scope);
  if (!query || hash!==expectedHash) throw new InputError("The property address changed. Refresh and review the current address.",409);
  if (lookup) return {queued:false};
  await sql.query(`INSERT INTO acq_location_jobs(site_id,approved_address_hash) VALUES($1,$2)
    ON CONFLICT(site_id) DO UPDATE SET approved_address_hash=EXCLUDED.approved_address_hash,due_at=now(),lease_id=NULL,attempts=0
    WHERE acq_location_jobs.approved_address_hash IS DISTINCT FROM EXCLUDED.approved_address_hash`,[siteId,hash]);
  return {queued:true};
}

type LookupFn = (address:StreetQuery)=>Promise<LocationPoint|null>;
export async function runLocationJobs(sql:Sql,automatic:boolean,geocode:LookupFn=censusAddressPoint,limit=4) {
  const counts = {inspected:0,matched:0,needsReview:0,skipped:0,retry:0,superseded:0};
  for(let i=0;i<limit;i++) {
    const lease = randomUUID();
    const job = await sql.query<{site_id:string;approved_address_hash:string|null}>(`
      WITH next AS (SELECT site_id FROM acq_location_jobs WHERE due_at<=now() AND ($2::boolean OR approved_address_hash IS NOT NULL)
        ORDER BY due_at,site_id LIMIT 1 FOR UPDATE SKIP LOCKED)
      UPDATE acq_location_jobs j SET due_at=now()+interval '2 minutes',lease_id=$1,attempts=attempts+1
      FROM next WHERE j.site_id=next.site_id RETURNING j.site_id,j.approved_address_hash`,[lease,automatic]);
    if (!job.rows.length) break;
    const id = job.rows[0].site_id;
    counts.inspected++;
    try {
      const {hash,query,lookup} = await currentInput(sql,id);
      if (!query || lookup || ((!automatic || query.municipalityFromMarket) && job.rows[0].approved_address_hash!==hash)) {
        await sql.query("DELETE FROM acq_location_jobs WHERE site_id=$1 AND lease_id=$2",[id,lease]);
        counts.skipped++;
        continue;
      }
      const point = await geocode(query);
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
