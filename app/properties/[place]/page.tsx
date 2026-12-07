import type { Metadata } from "next";
import Link from "next/link";
import { siteDossierHref } from "@/lib/siteLink";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { withSql } from "@/lib/actions/db";
import { requireUser, isSession } from "@/lib/guard";
import { canAccessPropertyLinks } from "@/lib/acquisition/propertyLinkAccess";
import { canReadPrivateAcquisitionSources } from "@/lib/acquisition/serverMembership";
import { acquisitionPropertyId, researchReferralIdentities } from "@/lib/acquisition/propertyLink";
import { resolveResearchProperty } from "@/lib/acquisition/researchIdentity";
import { resolvePhotoPlaceTarget } from "@/lib/acquisition/photoReuseStore";
import { isDistributedTargetId, loadPropertyLinkCatalog, type PropertyLinkCatalog, type PropertyLinkTarget } from "@/lib/acquisition/propertyLinkCatalog";
import { currentPlaceForDistributed, currentSharedPlace, nativeProperty } from "@/lib/acquisition/propertyWorkspace";
import { acquisitionProjectReview } from "@/lib/acquisition/serverProjectReview";
import { possibleProjectPlace,currentProjectPlace } from "@/lib/acquisition/projectReadingStore";
import { catalogEvidence } from "@/lib/acquisition/catalogEvidence";
import DepotDocumentPanel from "@/app/acquisition/DepotDocumentPanel";
import AcquisitionWorkspace from "@/app/acquisition/AcquisitionWorkspace";
import { PhysicalEvidence } from "@/app/acquisition/LinkedPropertyEvidence";
import SiteWorkspaceNav from "@/components/SiteWorkspaceNav";
import "@/app/acquisition/acquisition.css";
import "@/app/acquisition/propertyResearch.css";

export const metadata:Metadata={title:"Property workspace"};
type Query=Record<string,string|string[]|undefined>;

function propertyUrl(id:string, referral:string|undefined, requested:Query) {
  const section=requested.section;
  const query=new URLSearchParams();
  if (referral) query.set("referral",referral);
  if (typeof section==="string" && ["evidence","review","history","diligence"].includes(section)) query.set("section",section);
  if (section==="evidence") {
    for (const key of ["doc","result","docPage","passage","area"]) {
      const value=requested[key];
      if(typeof value==="string" && value.length<=120) query.set(key,value);
    }
  }
  return "/properties/"+encodeURIComponent(id)+(query.size ? "?"+query : "")+(query.has("doc")?"#depot-documents":"");
}

function distributedDossier(catalog:PropertyLinkCatalog,target:PropertyLinkTarget,canReadLinks=false) {
  const evidence=catalogEvidence(catalog,target);
  if (!evidence) notFound();
  const point=target.latitude!==null && target.longitude!==null ? {latitude:target.latitude,longitude:target.longitude} : null;
  return <main className="acq-page"><div className="acq-wrap">
    <SiteWorkspaceNav current="distributed" both/>
    <article className="acq-detail"><p className="acq-kicker">{target.market}</p><h1>{target.name}</h1>
      {target.address && <p>{target.address}</p>}
      <p><Link className="text-link" href={siteDossierHref(target.siteId,target.market)}>Open Distributed Sites map and analysis</Link></p>
      <PhysicalEvidence data={evidence} point={point}/>
      {canReadLinks && <DepotDocumentPanel distributedSiteId={target.siteId}/>}
    </article></div></main>;
}

async function sharedPhotoDossier(placeId:string) {
  const catalog=await loadPropertyLinkCatalog();
  const targetId=await withSql(sql=>resolvePhotoPlaceTarget(sql,placeId,catalog));
  const target=targetId && catalog.targets.get(targetId)?.target;
  if (!target) notFound();
  return distributedDossier(catalog,target);
}

export default async function PropertyPage({params,searchParams}:{params:Promise<{place:string}>;searchParams:Promise<Query>}) {
  const user=await requireUser();
  if (!isSession(user)) redirect("/login");
  const [{place},query]=await Promise.all([params,searchParams]);
  const nativeId=acquisitionPropertyId.safeParse(place);
  const canReadLinks=canAccessPropertyLinks(user);

  if (!nativeId.success) {
    if (!isDistributedTargetId(place)) notFound();
    const catalog=await loadPropertyLinkCatalog();
    const target=catalog.targets.get(place)?.target;
    if (!target) notFound();
    const group=canReadLinks ? await withSql(sql=>currentPlaceForDistributed(sql,place,catalog)) : null;
    if (group) {
      const resolved=await withSql(sql=>resolveResearchProperty(sql,group.referrals[0].siteId,catalog));
      if (resolved.placeId===group.id) redirect(propertyUrl(group.id,undefined,query));
    }
    return distributedDossier(catalog,target,canReadLinks);
  }
  const id=nativeId.data;
  const native=await withSql(sql=>nativeProperty(sql,id,canReadPrivateAcquisitionSources(user)));
  let selected=id;
  let referrals:{siteId:string;name:string;market:string}[]=[];
  const hasLink=canReadLinks && (!native || await withSql(async sql=>{
    const {rows}=await sql.query(`SELECT 1 WHERE EXISTS (SELECT 1 FROM acq_property_links WHERE acquisition_site_id=$1)
      OR EXISTS (SELECT 1 FROM acq_identity_reviews WHERE (left_site=$1 OR right_site=$1) AND relation='same_place')`,[id]);
    return rows.length>0;
  }));
  let group:Awaited<ReturnType<typeof currentSharedPlace>>=null;
  if (hasLink) {
    const catalog=await loadPropertyLinkCatalog().catch(()=>null);
    group=await withSql(async sql=>{
      const seed=native ? id : catalog && (await currentSharedPlace(sql,id,catalog))?.referrals[0]?.siteId;
      if (!seed) return null;
      const resolved=await resolveResearchProperty(sql,seed,catalog);
      if ((!native && resolved.placeId!==id) || (resolved.placeId===seed && resolved.memberIds.length===1)) return null;
      const rows=await researchReferralIdentities(sql,resolved.memberIds);
      return {id:resolved.placeId,referrals:rows.map(row=>({siteId:row.id,name:row.name,market:row.market}))};
    });
  } else if (!canReadLinks) {
    const scope=acquisitionProjectReview(user);
    const candidate=scope && await withSql(sql=>possibleProjectPlace(sql,id,native,scope));
    if (candidate && scope) {
      const catalog=await loadPropertyLinkCatalog();
      group=await withSql(sql=>currentProjectPlace(sql,candidate,scope,catalog,native ? id : undefined));
    }
  }
  if (native && group && group.id!==id) {
    const selectedReferral=query.referral ?? id;
    if (typeof selectedReferral!=="string" || !group.referrals.some(row=>row.siteId===selectedReferral)) notFound();
    redirect(propertyUrl(group.id,group.referrals.length>1 ? selectedReferral : undefined,query));
  }
  if (native && !group && query.referral && query.referral!==id) notFound();
  if (!native && !group) {
    if (!canReadLinks) return sharedPhotoDossier(id);
    notFound();
  }
  if (group) {
    referrals=group.referrals;
    const requested=query.referral;
    if (requested && !referrals.some(r=>r.siteId===requested)) notFound();
    selected=referrals.find(r=>r.siteId===requested)?.siteId || referrals[0].siteId;
  }
  return <Suspense fallback={<main className="acq-page">Loading property…</main>}>
    <AcquisitionWorkspace property={{siteId:selected,placeId:id,referrals}}/>
  </Suspense>;
}
