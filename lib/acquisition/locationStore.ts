import { createHash, randomUUID } from "node:crypto";
import type { Sql } from "../actions/db";
import { InputError, stamp } from "../actions/text";
import {currentVerificationSql} from "./verificationStore";
import type {VerificationFinding} from "./verification";
import { applyOfficialParcelLocations,locationInputs, type LocationDossier, type LocationObservation, type LocationPoint, type StreetQuery } from "./location";
import { censusAddressPoint, censusAttribution, postcodeAttribution, postcodeCentroids } from "./locationGeocoder";
import { projectKey, projectSitePredicate, projectUrlPrefix, type ProjectReview } from "./serverProjectReview";

type Lookup = {address_hash:string;state:"matched"|"ambiguous";latitude:number|null;longitude:number|null;checked_at:string};
export const automaticCensus = () => process.env.ACQUISITION_CENSUS_AUTOMATIC==="1";
const postcodeFingerprint = (postcode: string) => createHash("sha256").update(JSON.stringify(["uk postcode",postcode.toLowerCase()])).digest("hex");
// A lookup that assumed the city from the site's market is stored under its own key, so a reviewer's confirmed lookup never collides with it and always wins.
const assumedFingerprint = (hash: string) => createHash("sha256").update(JSON.stringify(["city assumed from market",hash])).digest("hex");
const fingerprint = (q: StreetQuery) => createHash("sha256").update(JSON.stringify([q.street,q.city,q.state,q.zip,q.municipalityFromMarket ? "market hint" : "source city"].map(s=>s.toLowerCase()))).digest("hex");

// Verify access and fetch current observations in the same statement. A
// withdrawn share or newly mixed source hides project-scoped location evidence.
async function currentInputs(sql: Sql, ids:string[], scope?:ProjectReview|null) {
  const join = scope ? "CROSS JOIN (SELECT $2::text AS prefix,$3::text AS scope_key) grant_scope" : "";
  const filter = scope ? " AND "+projectSitePredicate : "";
  const values = scope ? [ids,projectUrlPrefix(scope),projectKey(scope)] : [ids];
  const installed=await sql.query<{ready:boolean}>("SELECT to_regclass('acq_property_verifications') IS NOT NULL AS ready");
  let reviews="'[]'::jsonb";
  if (installed.rows[0].ready) {
    const current=await currentVerificationSql(sql,"p","v");
    // Pick the latest per use before filtering. A withdrawn or superseded review cannot restore an older pin.
    reviews=`(SELECT COALESCE(jsonb_agg(v.payload ORDER BY v.recorded_at DESC), '[]'::jsonb) FROM (
      SELECT DISTINCT ON (intended_use) * FROM acq_property_verifications
      WHERE site_id=p.id AND criterion='location' AND audience=${scope ? "grant_scope.scope_key" : "'private'"}
      ORDER BY intended_use,revision DESC) v WHERE v.payload ? 'officialLocation' AND (${current}))`;
  }
  const result = await sql.query<{id:string;reviews:VerificationFinding[];sources:LocationObservation[];queued:boolean;lease_id:string|null;approved_hash:string|null;lookups:Lookup[]}>(`
    SELECT p.id,${reviews} AS reviews,j.site_id IS NOT NULL AS queued,j.lease_id,j.approved_address_hash AS approved_hash,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('sourceSystem',s.source_system,'recordKind',o.payload->'recordKind',
        'market',o.payload->'market','siteName',o.payload->'siteName','sourceText',o.payload->'sourceText','address',o.payload->'address','facts',o.payload->'facts','observedAt',o.payload->'observedAt',
        'sourceUrl',o.payload->'sourceUrl','sourceUpdatedAt',o.payload->'sourceUpdatedAt') ORDER BY o.site_version)
        FROM acq_sources s JOIN acq_observations o USING(source_system,source_key)
        WHERE s.site_id=p.id AND o.revision=s.current_revision),'[]'::jsonb) AS sources,
      COALESCE((SELECT jsonb_agg(to_jsonb(l)) FROM acq_location_lookups l WHERE l.site_id=p.id),'[]'::jsonb) AS lookups
    FROM acq_sites p LEFT JOIN acq_location_jobs j ON j.site_id=p.id ${join} WHERE p.id=ANY($1::uuid[]) ${filter}`,values);
  return result.rows.map(site=>{
    const {dossier,query,postcode}=applyOfficialParcelLocations(locationInputs(site.sources),site.reviews);
    const hash=query ? fingerprint(query) : postcode ? postcodeFingerprint(postcode) : null;
    const assumed=hash && query?.municipalityFromMarket ? site.lookups.find(row=>row.address_hash===assumedFingerprint(hash)) : undefined;
    return {siteId:site.id,dossier,query,postcode:query ? undefined : postcode,hash,assumed,queued:site.queued,leaseId:site.lease_id,approvedHash:site.approved_hash,lookup:site.lookups.find(row=>row.address_hash===hash)};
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
  const {dossier,query,queued,lookup,hash,approvedHash,postcode,assumed}=input;
  if (!query && postcode && hash) return presentPostcode(input,postcode,hash);
  if (!query) return dossier;
  if (!lookup && assumed?.state==="matched") {
    // Only a street-and-city match in the market's city is stored, so the point is a real address match under an assumed city.
    const source = {label:"U.S. Census Geocoder · current address ranges",url:censusAttribution,observedAt:stamp(assumed.checked_at)};
    return {...dossier,status:"market-city",source,point:{latitude:assumed.latitude!,longitude:assumed.longitude!},canRequest:writable && !!hash,
      ...(writable && hash ? {addressHash:hash} : {}),confirmMunicipality:query.city,
      message:"The source gives a street but no municipality, so the city was assumed to be "+query.city+" from the market. U.S. Census matched the street in that city. Confirm the city, or correct the referral, and verify the parcel and entrance against property evidence."};
  }
  if (lookup) {
    const source = {label:"U.S. Census Geocoder · current address ranges",url:censusAttribution,observedAt:stamp(lookup.checked_at)};
    if (lookup.state === "matched") return {...dossier,status:"geocoded",source,
      point:{latitude:lookup.latitude!,longitude:lookup.longitude!},message:(query.municipalityFromMarket ? "A reviewer confirmed the municipality suggested by the market. " : "")+"U.S. Census matched the street address to its address range. The approximate point can help screen the area. Verify the parcel and entrance against property evidence."};
    return {...dossier,status:"needs-review",source,message:"U.S. Census did not return a single matching street address. Check the street, municipality and postal code or add source coordinates."};
  }
  const pending=queued && (automaticCensus() || approvedHash===hash);
  return {...dossier,status:pending ? "pending" : "available",canRequest:writable && !pending,
    ...(writable && !pending && hash ? {addressHash:hash} : {}),
    message:pending ? "A U.S. Census address lookup is queued. Refresh to see its result." : dossier.message};
}

function presentPostcode(input:Awaited<ReturnType<typeof currentInput>>,postcode:string,hash:string):LocationDossier {
  const {dossier,lookup,queued,approvedHash}=input;
  if (lookup) {
    const source = {label:"postcodes.io · ONS Postcode Directory postcode centre",url:postcodeAttribution,observedAt:stamp(lookup.checked_at)};
    if (lookup.state === "matched") return {...dossier,status:"postcode-area",source,point:{latitude:lookup.latitude!,longitude:lookup.longitude!},
      message:"Approximate pin at the centre of postcode "+postcode+", not the property itself. A postcode can cover several buildings. Verify the site and entrance against property evidence."};
    return {...dossier,status:"needs-review",source,message:"postcodes.io did not recognise postcode "+postcode+". Check the postcode or add source coordinates."};
  }
  const pending=queued && (automaticCensus() || approvedHash===hash);
  return pending ? {...dossier,status:"pending",message:"A UK postcode lookup is queued. Refresh to see its result."} : dossier;
}

/**
 * Enrol current sites whose address can be looked up but has no stored result and
 * no queued job: UK postcodes, and civic addresses that only became readable
 * after a parsing change. Ineligible sites are never enrolled, so the queue does
 * not churn. Results stay in Postgres; this only adds job rows.
 */
export async function enrollLocationLookups(sql:Sql,automatic:boolean) {
  if (!automatic) return 0;
  const idle=await sql.query<{id:string}>(`SELECT p.id FROM acq_sites p
    WHERE NOT EXISTS (SELECT 1 FROM acq_location_jobs j WHERE j.site_id=p.id) ORDER BY p.id`);
  let enrolled=0;
  for (let start=0; start<idle.rows.length; start+=200) {
    const inputs=await currentInputs(sql,idle.rows.slice(start,start+200).map(row=>row.id));
    const due=inputs.filter(input=>input.hash && !input.lookup && !input.assumed && (input.postcode || input.query)).map(input=>input.siteId);
    if (!due.length) continue;
    const added=await sql.query(`INSERT INTO acq_location_jobs(site_id) SELECT unnest($1::uuid[]) ON CONFLICT(site_id) DO NOTHING RETURNING site_id`,[due]);
    enrolled+=added.rows.length;
  }
  return enrolled;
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
type PostcodeFn = (postcodes:string[])=>Promise<Map<string,LocationPoint|null>>;
export async function runLocationJobs(sql:Sql,automatic:boolean,geocode:LookupFn=censusAddressPoint,limit=4,postcodes:PostcodeFn=postcodeCentroids) {
  const counts={inspected:0,matched:0,needsReview:0,skipped:0,retry:0,superseded:0,deferred:0};
  if (limit<=0) return counts;
  const lease=randomUUID();
  // Classify a page locally. Only eligible addresses consume an outbound
  // slot, so a large backlog of overseas listings or pins does not stall intake.
  const claimed=await sql.query<{site_id:string}>(`
    WITH next AS (SELECT site_id,due_at,approved_address_hash IS NOT NULL AS requested
      FROM acq_location_jobs WHERE due_at<=now() AND ($2::boolean OR approved_address_hash IS NOT NULL)
      ORDER BY requested DESC,due_at,site_id LIMIT 64 FOR UPDATE SKIP LOCKED),
    owned AS (UPDATE acq_location_jobs j SET due_at=now()+interval '2 minutes',lease_id=$1,attempts=attempts+1
      FROM next WHERE next.site_id=j.site_id RETURNING j.site_id)
    SELECT n.site_id FROM next n JOIN owned USING(site_id) ORDER BY n.requested DESC,n.due_at,n.site_id`,[lease,automatic]);
  const ids=claimed.rows.map(row=>row.site_id);
  if (!ids.length) return counts;
  const inputs=new Map((await currentInputs(sql,ids)).map(input=>[input.siteId,input]));
  const skip:string[]=[], eligible:string[]=[], byPostcode:string[]=[];
  for (const id of ids) {
    const input=inputs.get(id);
    if (!input || input.leaseId!==lease) { counts.superseded++; continue; }
    if (!input.query && input.postcode && !input.lookup && (automatic || input.approvedHash===input.hash)) byPostcode.push(id);
    else if (!input.query || input.lookup || (input.assumed && input.approvedHash!==input.hash) || (!automatic && input.approvedHash!==input.hash)) skip.push(id);
    else eligible.push(id);
  }
  counts.inspected=ids.length;
  if (skip.length) {
    const removed=await sql.query("DELETE FROM acq_location_jobs WHERE site_id=ANY($1::uuid[]) AND lease_id=$2 RETURNING site_id",[skip,lease]);
    counts.skipped=removed.rows.length;
  }
  const deferred=eligible.slice(limit);
  if (deferred.length) {
    const released=await sql.query(`UPDATE acq_location_jobs SET due_at=now(),lease_id=NULL,attempts=attempts-1
      WHERE site_id=ANY($1::uuid[]) AND lease_id=$2 RETURNING site_id`,[deferred,lease]);
    counts.deferred=released.rows.length;
  }
  if (byPostcode.length) await runPostcodeJobs(sql,lease,byPostcode,inputs,postcodes,counts);
  for (const id of eligible.slice(0,limit)) {
    try {
      // Recheck the lease just before transmission. A correction received
      // while an earlier address was in flight invalidates this batch's claim.
      const {hash,query,leaseId,approvedHash}=await currentInput(sql,id);
      if (leaseId!==lease || !query || hash!==inputs.get(id)?.hash) { counts.superseded++; continue; }
      const point = await geocode(query);
      // An assumed city is kept apart from a reviewer's confirmation, and only a match is useful.
      const keyHash=query.municipalityFromMarket && approvedHash!==hash ? assumedFingerprint(hash!) : hash;
      // Save and acknowledge atomically. A source correction invalidates its
      // lease, so the old worker cannot complete the new address's lookup.
      const saved = await sql.query(`WITH owned AS (
        DELETE FROM acq_location_jobs WHERE site_id=$1 AND lease_id=$2 RETURNING site_id)
        INSERT INTO acq_location_lookups(site_id,address_hash,state,latitude,longitude)
        SELECT site_id,$3,$4,$5,$6 FROM owned ON CONFLICT DO NOTHING RETURNING state`,
        [id,lease,keyHash,point ? "matched" : "ambiguous",point?.latitude ?? null,point?.longitude ?? null]);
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

// One bulk request covers every claimed postcode (at most 64 per run).
async function runPostcodeJobs(sql:Sql,lease:string,ids:string[],inputs:Map<string,Awaited<ReturnType<typeof currentInputs>>[number]>,
  lookup:PostcodeFn,counts:Awaited<ReturnType<typeof runLocationJobs>>) {
  const retry=async(id:string)=>{
    await sql.query(`UPDATE acq_location_jobs SET lease_id=NULL,
      due_at=now()+LEAST(attempts,24)*interval '1 hour' WHERE site_id=$1 AND lease_id=$2`,[id,lease]);
    counts.retry++;
  };
  let points:Map<string,LocationPoint|null>;
  try { points=await lookup(ids.map(id=>inputs.get(id)!.postcode!)); }
  catch { for (const id of ids) await retry(id); return; }
  const current=new Map((await currentInputs(sql,ids)).map(input=>[input.siteId,input]));
  for (const id of ids) {
    const before=inputs.get(id)!, now=current.get(id);
    if (!now || now.leaseId!==lease || now.hash!==before.hash || !now.postcode) { counts.superseded++; continue; }
    if (!points.has(now.postcode)) { await retry(id); continue; }
    const point=points.get(now.postcode)!;
    const saved = await sql.query(`WITH owned AS (
      DELETE FROM acq_location_jobs WHERE site_id=$1 AND lease_id=$2 RETURNING site_id)
      INSERT INTO acq_location_lookups(site_id,address_hash,state,latitude,longitude)
      SELECT site_id,$3,$4,$5,$6 FROM owned ON CONFLICT DO NOTHING RETURNING state`,
      [id,lease,now.hash,point ? "matched" : "ambiguous",point?.latitude ?? null,point?.longitude ?? null]);
    if (!saved.rows.length) counts.superseded++;
    else if (point) counts.matched++;
    else counts.needsReview++;
  }
}
