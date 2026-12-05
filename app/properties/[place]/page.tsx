import type { Metadata } from "next";
import Link from "next/link";
import { siteDossierHref } from "@/lib/siteLink";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { withSql } from "@/lib/actions/db";
import { requireUser, isSession } from "@/lib/guard";
import { canAccessPropertyLinks } from "@/lib/acquisition/propertyLinkAccess";
import { canReadPrivateAcquisitionSources } from "@/lib/acquisition/serverMembership";
import { acquisitionPropertyId } from "@/lib/acquisition/propertyLink";
import { resolvePhotoPlaceTarget } from "@/lib/acquisition/photoReuseStore";
import { isDistributedTargetId, loadPropertyLinkCatalog, type PropertyLinkCatalog, type PropertyLinkTarget } from "@/lib/acquisition/propertyLinkCatalog";
import { currentPlaceForDistributed, currentPlaceForReferral, currentSharedPlace, nativeProperty } from "@/lib/acquisition/propertyWorkspace";
import { acquisitionProjectReview } from "@/lib/acquisition/serverProjectReview";
import { possibleProjectPlace,currentProjectPlace } from "@/lib/acquisition/projectReadingStore";
import { catalogEvidence } from "@/lib/acquisition/catalogEvidence";
import AcquisitionWorkspace from "@/app/acquisition/AcquisitionWorkspace";
import { PhysicalEvidence } from "@/app/acquisition/LinkedPropertyEvidence";
import SiteWorkspaceNav from "@/components/SiteWorkspaceNav";
import "@/app/acquisition/acquisition.css";
import "@/app/acquisition/propertyResearch.css";

export const metadata:Metadata={title:"Property workspace"};
type Query=Record<string,string|string[]|undefined>;

function propertyUrl(id:string, referral?:string, section?:string|string[]) {
  const query=new URLSearchParams();
  if (referral) query.set("referral",referral);
  if (typeof section==="string" && ["evidence","review","history","diligence"].includes(section)) query.set("section",section);
  return "/properties/"+encodeURIComponent(id)+(query.size ? "?"+query : "");
}

function distributedDossier(catalog:PropertyLinkCatalog,target:PropertyLinkTarget) {
  const evidence=catalogEvidence(catalog,target);
  if (!evidence) notFound();
  const point=target.latitude!==null && target.longitude!==null ? {latitude:target.latitude,longitude:target.longitude} : null;
  return <main className="acq-page"><div className="acq-wrap">
    <SiteWorkspaceNav current="distributed" both/>
    <article className="acq-detail"><p className="acq-kicker">{target.market}</p><h1>{target.name}</h1>
      {target.address && <p>{target.address}</p>}
      <p><Link className="text-link" href={siteDossierHref(target.siteId,target.market)}>Open Distributed Sites map and analysis</Link></p>
      <PhysicalEvidence data={evidence} point={point}/>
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
    if (group) redirect(propertyUrl(group.id,undefined,query.section));
    return distributedDossier(catalog,target);
  }
  const id=nativeId.data;
  const native=await withSql(sql=>nativeProperty(sql,id,canReadPrivateAcquisitionSources(user)));
  let selected=id;
  let referrals:{siteId:string;name:string;market:string}[]=[];
  const hasLink=canReadLinks && (!native || await withSql(async sql=>{
    const {rows}=await sql.query<{action:string}>("SELECT action FROM acq_property_links WHERE acquisition_site_id=$1 ORDER BY revision DESC LIMIT 1",[id]);
    return rows[0]?.action==="link";
  }));
  let group:Awaited<ReturnType<typeof currentSharedPlace>>=null;
  if (hasLink) {
    const catalog=await loadPropertyLinkCatalog();
    group=await withSql(sql=>native ? currentPlaceForReferral(sql,id,catalog) : currentSharedPlace(sql,id,catalog));
  } else if (!canReadLinks) {
    const scope=acquisitionProjectReview(user);
    const candidate=scope && await withSql(sql=>possibleProjectPlace(sql,id,native,scope));
    if (candidate && scope) {
      const catalog=await loadPropertyLinkCatalog();
      group=await withSql(sql=>currentProjectPlace(sql,candidate,scope,catalog,native ? id : undefined));
    }
  }
  if (native && group) redirect(propertyUrl(group.id,group.referrals.length>1 ? id : undefined,query.section));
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
