import type { Sql } from "../actions/db";
import {readDriveViewerRequestDates} from "./depotAccessRequests";
import { InputError } from "../actions/text";
import { isProtectedId } from "../protectedSite";
import { resolveResearchProperty } from "./researchIdentity";
import { readConfirmedLink } from "./propertyLink";
import type { PropertyLinkCatalog } from "./propertyLinkCatalog";
import { projectSiteVersion,type ProjectReview } from "./serverProjectReview";
import type { DepotDocumentPage,DepotDocumentView } from "./depotDocuments";
import { offeredDocumentPremises } from "./depotDocumentPremises";
import { researchSourceUrl } from "./propertyResearch";
export type DepotSelection={siteId:string;distributedSiteId?:never}|{distributedSiteId:string;siteId?:never};
type StoredPage=Omit<DepotDocumentPage,"imageHref"> & {hasImage:boolean;originalUrl?:string};
type Row={id:string;site_id:string;origin:DepotDocumentView["origin"];match_basis:string|null;source_date:string|null;title:string;
  status:DepotDocumentView["status"];reason:string|null;source_revision:string;source_cell:string;archive_cell:string|null;locator:string;
  source_system:string;allow_page_images:boolean;rights_basis:string|null;active_result:string|null;pages:StoredPage[]|null;
  payload:Parameters<typeof offeredDocumentPremises>[0]&{sourceUpdatedAt?:string;observedAt?:string;sourceUrl?:string}};
const sourceLabels:Record<string,string>={sheets:"Regional tracker",asana:"Asana referral",gmail:"Accepted referral",manual:"Submitted document"};
const missing=()=>new InputError("The property or page was not found.",404);
async function nativeSites(sql:Sql,selection:DepotSelection,scope:ProjectReview|null,catalog:PropertyLinkCatalog|null) {
  if(selection.siteId) {
    if(scope && await projectSiteVersion(sql,selection.siteId,scope)===undefined) throw missing();
    if(scope) return [selection.siteId];
    const place=await resolveResearchProperty(sql,selection.siteId,catalog);
    return place.needsReview?[selection.siteId]:place.memberIds;
  }
  const target=selection.distributedSiteId;
  if(!target || scope || !catalog || !catalog.targets.has(target) || isProtectedId(target) || isProtectedId(catalog.targets.get(target)?.target.universeId)) throw missing();
  const {rows}=await sql.query<{site_id:string}>("SELECT site_id FROM acq_research_current_targets WHERE distributed_site_id=$1",[target]);
  const ids=[];
  for(const row of rows) {
    if((await readConfirmedLink(sql,row.site_id,catalog))?.target.siteId!==target) continue;
    const place=await resolveResearchProperty(sql,row.site_id,catalog);
    if(!place.needsReview && place.distributedSiteId===target) ids.push(...place.memberIds);
  }
  return [...new Set(ids)];
}
export const depotDocumentsInstalled=async(sql:Sql)=>(await sql.query<{installed:boolean}>("SELECT to_regclass('acq_depot_documents') IS NOT NULL AS installed")).rows[0].installed;
export async function depotDocumentRead(sql:Sql,selection:DepotSelection,scope:ProjectReview|null,catalog:PropertyLinkCatalog|null,
    asset?:{jobId:string;version:string;page:number}):Promise<{status:"ready"|"migration-pending";documents:DepotDocumentView[]}|Buffer> {
  await sql.exec("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  try {
    if(!await depotDocumentsInstalled(sql)) {
      if(asset) throw missing();
      await sql.exec("COMMIT");return {status:"migration-pending",documents:[]};
    }
    const ids=await nativeSites(sql,selection,scope,catalog);
    const base=`FROM acq_current_depot_documents d LEFT JOIN acq_depot_document_results r ON (r.document_id,r.id)=(d.id,d.active_result)
      WHERE d.site_id=ANY($1::uuid[]) AND d.status<>'revoked'
        AND (d.site_id=$2::uuid OR d.allow_shared_property AND d.status='extracted' AND d.due_at>now())
        AND (NOT $3::boolean OR d.source_system='asana' AND d.allow_project)
        AND (d.registered OR NOT EXISTS (SELECT 1 FROM acq_depot_documents b WHERE b.site_id=d.site_id AND b.source_system=d.source_system
          AND b.source_key=d.source_key AND b.source_epoch=d.source_epoch AND b.registered AND (b.locator_hash=d.locator_hash OR b.source_value=d.locator)))`;
    const params=[ids,selection.siteId??null,!!scope];
    if(asset) {
      const {rows}=await sql.query<{jpeg:Buffer}>(`SELECT (SELECT i.jpeg FROM acq_depot_document_images i WHERE i.result_id=r.id AND i.page=$6) AS jpeg
        ${base} AND d.id=$4 AND d.active_result=$5 AND d.status='extracted' AND d.due_at>now() AND d.allow_page_images
        AND EXISTS (SELECT 1 FROM jsonb_array_elements(r.pages) p WHERE (p->>'page')::int=$6 AND p->>'match'='matched')`,
        [...params,asset.jobId,asset.version,asset.page]);
      if(!rows[0]?.jpeg) throw missing();
      await sql.exec("COMMIT");return Buffer.from(rows[0].jpeg);
    }
    const {rows}=await sql.query<Row>(`SELECT d.id,d.site_id,d.origin,d.match_basis,d.source_date::text,d.title,
      CASE WHEN d.status='extracted' AND d.due_at<=now() THEN 'queued' ELSE d.status END AS status,d.reason,d.source_revision,d.source_cell,
      d.archive_cell,d.locator,d.source_system,d.allow_page_images,d.rights_basis,d.active_result,d.payload,
      CASE WHEN d.status='extracted' AND d.due_at>now() THEN r.pages END AS pages ${base} ORDER BY d.id`,params);
    const requests=await readDriveViewerRequestDates(sql,scope || !selection.siteId?[]:rows.filter(r=>r.site_id===selection.siteId && !!r.rights_basis).map(r=>r.id));
    const documents=rows.flatMap((r):DepotDocumentView[]=>{
      const shared=r.site_id!==selection.siteId;
      const pages=(r.pages??[]).filter(p=>!shared || p.match==="matched");
      if(shared && !pages.length) return [];
      const linkedOriginal=shared?null:researchSourceUrl(pages.find(p=>p.originalUrl)?.originalUrl);
      const locator=shared?null:researchSourceUrl(r.locator);
      const origin=r.origin==="publisher"?"Independent publisher":r.origin==="archive"?"Archived reference":sourceLabels[r.source_system];
      return [{id:r.id,siteId:r.site_id,resultId:r.status==="extracted"?r.active_result:null,title:r.title,origin:r.origin,matchBasis:r.match_basis,
        status:r.status,reason:r.reason,...(requests.has(r.id)?{viewerRequestObservedAt:requests.get(r.id)}:{}),revision:r.source_revision,premises:offeredDocumentPremises(r.payload),
        sourceLabel:[origin,r.source_cell,r.archive_cell].filter(Boolean).join(" · "),sourceDate:r.source_date??r.payload.sourceUpdatedAt??r.payload.observedAt??null,
        sourceHref:researchSourceUrl(r.payload.sourceUrl),documentHref:linkedOriginal??locator,...(linkedOriginal?{listingHref:locator}:{}),rightsBasis:r.rights_basis,
        pages:pages.map(({hasImage,originalUrl:_sourceLink,...p})=>({...p,imageHref:hasImage && r.allow_page_images && r.active_result?"/api/acquisition/depot-document-page?"+
          new URLSearchParams([[selection.siteId?"siteId":"distributedSiteId",selection.siteId??selection.distributedSiteId!],["jobId",r.id],["version",r.active_result],["page",String(p.page)]]):null}))}];
    });
    await sql.exec("COMMIT");return {status:"ready",documents};
  } catch(error) {await sql.exec("ROLLBACK");throw error;}
}
export async function depotDocumentStatus(sql:Sql) {
  const counts:Record<string,number>={eligibleReferrals:0,referralsWithReferences:0,referralsWithMatchedPages:0,referralsWithoutReferences:0,documents:0,rightsHeld:0,queued:0,processing:0,extracted:0,needs_review:0,unavailable:0,unsupported:0,revoked:0,matchedPages:0,regions:0};
  if(!await depotDocumentsInstalled(sql)) return {status:"migration-pending",counts};
  const {rows}=await sql.query<{status:string;n:number;pages:number;regions:number}>(`WITH docs AS (
    SELECT CASE WHEN d.status='extracted' AND d.due_at<=now() THEN 'queued' ELSE d.status END AS status,
      CASE WHEN d.status='extracted' AND d.due_at>now() THEN r.pages ELSE '[]'::jsonb END AS pages
    FROM acq_current_depot_documents d LEFT JOIN acq_depot_document_results r ON r.id=d.active_result
  ) SELECT status,count(*)::int AS n,sum(m.n)::int AS pages,sum(m.regions)::int AS regions FROM docs
    CROSS JOIN LATERAL (SELECT count(*) AS n,COALESCE(sum(jsonb_array_length(p->'regions')),0) AS regions
      FROM jsonb_array_elements(docs.pages) p WHERE p->>'match'='matched') m GROUP BY status`);
  for(const r of rows) {counts.documents+=r.n;counts[r.status]=r.n;counts.matchedPages+=r.pages;counts.regions+=r.regions;}
  const {rows:[coverage]}=await sql.query<{eligible:number;with_refs:number;with_matches:number;rights_held:number}>(`SELECT
    (SELECT count(*)::int FROM acq_research_eligible_referrals) AS eligible,
    count(*) FILTER(WHERE d.blocked_sha256 IS NOT NULL AND d.status<>'revoked')::int AS rights_held,
    count(DISTINCT d.site_id) FILTER(WHERE d.status<>'revoked')::int AS with_refs,
    count(DISTINCT d.site_id) FILTER(WHERE d.status='extracted' AND d.due_at>now()
      AND EXISTS(SELECT 1 FROM jsonb_array_elements(r.pages) p WHERE p->>'match'='matched'))::int AS with_matches
    FROM acq_current_depot_documents d LEFT JOIN acq_depot_document_results r ON r.id=d.active_result`);
  counts.rightsHeld=coverage.rights_held;counts.eligibleReferrals=coverage.eligible;counts.referralsWithReferences=coverage.with_refs;
  counts.referralsWithMatchedPages=coverage.with_matches;counts.referralsWithoutReferences=coverage.eligible-coverage.with_refs;
  return {status:"ready",counts};
}
