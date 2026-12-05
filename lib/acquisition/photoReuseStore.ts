import type { Sql } from "../actions/db";
import { InputError } from "../actions/text";
import { isProtectedId } from "../protectedSite";
import type { PhotoReuseCommand } from "./photoReuseTypes";
import { readConfirmedLink } from "./propertyLink";
import type { PropertyLinkCatalog } from "./propertyLinkCatalog";
import { configuredReviewProject,projectKey,projectSitePredicate,projectUrlPrefix } from "./serverProjectReview";
import { withAcquisitionReceipt } from "./serverStore";

const missing=()=>new InputError("Property photo was not found.",404);
const stale=()=>new InputError("The photo, source, property link or sharing decision changed. Review it again.",409);

function scopeArguments() {
  const project=configuredReviewProject();
  return project ? [projectUrlPrefix(project),projectKey(project)] : [null,null];
}

async function consistent<T>(sql:Sql,work:()=>Promise<T>) {
  await sql.exec("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  try { const result=await work(); await sql.exec("COMMIT"); return result; }
  catch(e) { await sql.exec("ROLLBACK"); throw e; }
}

function availableTarget(catalog:PropertyLinkCatalog,id:string) {
  const hit=catalog.targets.get(id);
  return Boolean(hit && !isProtectedId(id) && !isProtectedId(hit.target.universeId));
}

type Release={revision:number;action:"publish"|"withdraw";linkRevision:number;sourceEpoch:string};

async function management(sql:Sql,siteId:string,photoId:string,catalog:PropertyLinkCatalog|null) {
  const scope=scopeArguments();
  const {rows}=await sql.query<{current:boolean;epoch:string}>(`SELECT s.photo_binding_epoch::text AS epoch,
      ((a.source_revision=s.current_revision) AND (s.site_id=p.id) AND
       (a.scope_key IS NULL OR (a.scope_key=grant_scope.scope_key AND ${projectSitePredicate}))) IS TRUE AS current
    FROM acq_property_photos a JOIN acq_sites p ON p.id=a.site_id
    JOIN acq_sources s ON (s.source_system,s.source_key)=(a.source_system,a.source_key)
    CROSS JOIN (SELECT $3::text AS prefix,$4::text AS scope_key) grant_scope
    WHERE p.id=$1 AND a.id=$2`,[siteId,photoId,...scope]);
  if(!rows[0]) throw missing();
  const release=(await sql.query<Release>(`SELECT revision,action,link_revision AS "linkRevision",source_epoch::text AS "sourceEpoch"
    FROM acq_photo_reuse_events WHERE photo_id=$1 AND site_id=$2 ORDER BY revision DESC LIMIT 1`,[photoId,siteId])).rows[0];
  const confirmed=catalog ? await readConfirmedLink(sql,siteId,catalog) : null;
  const link=catalog && confirmed && availableTarget(catalog,confirmed.target.siteId) ? confirmed : null;
  const canShare=Boolean(rows[0].current && link);
  const shared=Boolean(canShare && release?.action==="publish" && release.linkRevision===link?.revision && release.sourceEpoch===rows[0].epoch);
  return {release,epoch:rows[0].epoch,state:{revision:release?.revision ?? 0,linkRevision:link?.revision ?? null,
    targetName:link?.target.name ?? null,hasRelease:release?.action==="publish",shared,canShare}};
}

export function readPhotoReuseState(sql:Sql,siteId:string,photoId:string,catalog:PropertyLinkCatalog|null) {
  return consistent(sql,async()=>(await management(sql,siteId,photoId,catalog)).state);
}

export function savePhotoReuse(sql:Sql,actor:string,key:string|null,cmd:PhotoReuseCommand,catalog:PropertyLinkCatalog|null) {
  let checked:Awaited<ReturnType<typeof management>>;
  return withAcquisitionReceipt(sql,actor,"photo-reuse",key,cmd,async tx=>{
    if(checked.state.revision!==cmd.expectedRevision) throw stale();
    const publish=cmd.action==="publish";
    if(!publish && checked.release?.action!=="publish") throw stale();
    const revision=cmd.expectedRevision+1;
    const linkRevision=publish ? checked.state.linkRevision : checked.release!.linkRevision;
    await tx.query(`INSERT INTO acq_photo_reuse_events(photo_id,site_id,revision,action,link_revision,source_epoch,
      rights_basis,display_caption,display_credit,actor) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [cmd.photoId,cmd.siteId,revision,cmd.action,linkRevision,publish?checked.epoch:checked.release!.sourceEpoch,
       publish?cmd.rightsBasis:null,publish?cmd.displayCaption:null,publish?cmd.displayCredit:null,actor]);
    return {revision};
  },async tx=>{
    // Match the importer's lock order before checking the source and its project lineage.
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('acquisition-source-bindings'))");
    await tx.query("SELECT id FROM acq_sites WHERE id=$1 FOR UPDATE",[cmd.siteId]);
    checked=await management(tx,cmd.siteId,cmd.photoId,cmd.action==="publish" ? catalog : null);
    if(checked.state.revision>cmd.expectedRevision+1) throw stale();
    if(cmd.action==="publish" && (!checked.state.canShare || checked.state.linkRevision!==cmd.linkRevision)) throw stale();
    // Reject a replay of a previously published revision if its underlying source has since been replaced and restored.
    if(cmd.action==="publish" && checked.state.revision===cmd.expectedRevision+1 && !checked.state.shared) throw stale();
  });
}

type Candidate={id:string;siteId:string;target:string;linkRevision:number;category:string;
  caption:string;attribution:string;observedOn:string|null;width:number;height:number};
type Filter={target?:string;place?:string;photo?:string;after?:string|null};

// The only routes to bytes and public captions pass through this selection.
// Source citations, referral IDs, upload credits and rights claims stay private.
async function eligible(sql:Sql,filter:Filter,catalog:PropertyLinkCatalog,desired:number) {
  const visible:Candidate[]=[];
  const links=new Map<string,Awaited<ReturnType<typeof readConfirmedLink>>>();
  let cursor=filter.after ?? null;
  for(;;) {
    const {rows}=await sql.query<Candidate>(`SELECT a.id,p.id AS "siteId",l.distributed_site_id AS target,
        l.revision AS "linkRevision",a.category,r.display_caption AS caption,r.display_credit AS attribution,
        a.observed_on::text AS "observedOn",a.width,a.height
      FROM acq_property_links l JOIN acq_sites p ON p.id=l.acquisition_site_id
      JOIN acq_photo_reuse_events r ON (r.site_id,r.link_revision)=(p.id,l.revision)
      JOIN acq_property_photos a ON (a.id,a.site_id)=(r.photo_id,p.id)
      JOIN acq_sources s ON (s.source_system,s.source_key,s.site_id)=(a.source_system,a.source_key,p.id)
      CROSS JOIN (SELECT $5::text AS prefix,$6::text AS scope_key) grant_scope
      WHERE ($1::text IS NULL OR l.distributed_site_id=$1) AND ($2::uuid IS NULL OR l.place_id=$2)
        AND ($3::uuid IS NULL OR a.id=$3) AND ($4::uuid IS NULL OR a.id>$4) AND l.action='link'
        AND r.action='publish' AND r.source_epoch=s.photo_binding_epoch AND s.current_revision=a.source_revision
        AND (a.scope_key IS NULL OR (a.scope_key=grant_scope.scope_key AND ${projectSitePredicate}))
        AND NOT EXISTS (SELECT 1 FROM acq_property_links newer WHERE newer.acquisition_site_id=p.id AND newer.revision>l.revision)
        AND NOT EXISTS (SELECT 1 FROM acq_photo_reuse_events newer WHERE newer.photo_id=a.id AND newer.revision>r.revision)
      ORDER BY a.id LIMIT 40`,[filter.target ?? null,filter.place ?? null,filter.photo ?? null,cursor,...scopeArguments()]);
    for(const row of rows) {
      if(!availableTarget(catalog,row.target)) continue;
      if(!links.has(row.siteId)) links.set(row.siteId,await readConfirmedLink(sql,row.siteId,catalog));
      const linked=links.get(row.siteId);
      if(linked?.revision===row.linkRevision && linked.target.siteId===row.target) {
        visible.push(row);
        if(visible.length===desired) return visible;
      }
    }
    if(rows.length<40) return visible;
    cursor=rows[rows.length-1].id;
  }
}

export function listReusedPhotos(sql:Sql,distributedSiteId:string,catalog:PropertyLinkCatalog,after:string|null=null) {
  if(!availableTarget(catalog,distributedSiteId)) return Promise.reject(missing());
  return consistent(sql,async()=>{
    const rows=await eligible(sql,{target:distributedSiteId,after},catalog,25);
    const photos=rows.slice(0,24).map(({id,category,caption,attribution,observedOn,width,height})=>
      ({id,category,caption,attribution,observedOn,width,height}));
    return {photos,next:rows.length>24 ? photos[photos.length-1].id : null};
  });
}

export function readReusedPhoto(sql:Sql,distributedSiteId:string,photoId:string,catalog:PropertyLinkCatalog) {
  if(!availableTarget(catalog,distributedSiteId)) return Promise.reject(missing());
  return consistent(sql,async()=>{
    if(!(await eligible(sql,{target:distributedSiteId,photo:photoId},catalog,1)).length) throw missing();
    const {rows}=await sql.query<{image_bytes:Buffer}>("SELECT image_bytes FROM acq_property_photos WHERE id=$1",[photoId]);
    if(!rows[0]) throw missing();
    return Buffer.from(rows[0].image_bytes);
  });
}

export function resolvePhotoPlaceTarget(sql:Sql,placeId:string,catalog:PropertyLinkCatalog) {
  return consistent(sql,async()=>(await eligible(sql,{place:placeId},catalog,1))[0]?.target ?? null);
}
