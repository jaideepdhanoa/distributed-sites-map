"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { siteDossierHref } from "@/lib/siteLink";
import SitePhotos from "@/components/SitePhotos";
import SharedPropertyPhotos from "./SharedPropertyPhotos";
import { aerialTile, streetViewHref } from "@/lib/aerial";
import { siteAskHref } from "@/lib/ask/siteIntent";
import type { PropertyLinkTarget } from "@/lib/acquisition/propertyLinkCatalog";
import type { PropertyEvidence } from "@/lib/acquisition/propertyEvidence";
import type { PhotoCard } from "@/lib/photos";
import {displayDate} from "./presentation";

export function PropertyImagery({point,photos,siteId}:{point:{latitude:number;longitude:number}|null;photos?:PhotoCard;siteId:string}) {
  const [interactive,setInteractive]=useState(false);
  const fixed=photos?.status==="Deferred";
  const aerial=!fixed && point ? aerialTile(point.latitude,point.longitude) : null;
  const frontage=!fixed && (photos?.frontageUrl || (point && streetViewHref(point.latitude,point.longitude))) || "";
  const card:PhotoCard={diligenceCount:null,listingCount:null,status:"",...photos,
    photos:interactive ? photos?.photos || [] : (photos?.photos || []).filter(p=>p.view_url?.startsWith("/api/data/photos/")),
    frontageUrl:interactive?frontage:""};
  const external=!!(aerial || frontage || (photos?.photos || []).some(photo=>photo.view_url?.startsWith("https://")));
  if(!card.photos.length && !external && !fixed) return null;
  return <div className="property-imagery">
    {(card.photos.length>0 || interactive) && <SitePhotos card={card} siteKey={siteId} aerialUrl={interactive ? aerial?.url : ""} allowStreetEmbed={interactive}
      emptyNote="Imagery is unavailable for this location."/>}
    {fixed && <p>Photographs are deferred on the source record.</p>}
    {external && !interactive && <button className="paper-btn" type="button" onClick={()=>setInteractive(true)}>Load aerial and available imagery</button>}
    {interactive && (aerial || frontage) && <p className="acq-meta">Map imagery is centered on the property pin. Capture dates and boundaries require source verification.</p>}
  </div>;
}

export default function LinkedPropertyEvidence({siteId,target}:{siteId:string;target:PropertyLinkTarget}) {
  const [data,setData]=useState<PropertyEvidence|null>(null);
  const [error,setError]=useState("");
  const [epoch,setEpoch]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    setData(null);setError("");
    (async()=>{
      const response=await fetch("/api/acquisition/property-evidence?"+new URLSearchParams({siteId}),{cache:"no-store",signal:controller.signal});
      if(!response.ok) throw new Error(response.status===404?"Linked evidence is unavailable.":"Could not load the linked evidence.");
      const next:PropertyEvidence=await response.json();
      if(next.distributedSiteId!==target.siteId) throw new Error("The property link changed. Reopen this property.");
      if(!controller.signal.aborted) setData(next);
    })().catch(e=>{if(!controller.signal.aborted) setError(e.message);});
    return ()=>controller.abort();
  },[siteId,target.siteId,epoch]);
  const point=target.latitude!=null && target.longitude!=null ? {latitude:target.latitude,longitude:target.longitude}:null;
  return <>
    <div className="property-link-heading"><div><strong>{target.name}</strong><p className="acq-meta">{target.address || target.siteId} · Confirmed same property</p></div>
      <Link className="paper-btn" href={siteDossierHref(target.siteId,target.market)}>Open map and dossier</Link>
    </div>
    {!data ? error ? <p role="alert">{error} <button className="text-link" type="button" onClick={()=>setEpoch(n=>n+1)}>Retry</button></p>
      : <p role="status">Loading imagery and physical evidence…</p> :
      <PhysicalEvidence data={data} point={point}/>}
  </>;
}

export function PropertyParcelOutline({outline}:{outline:NonNullable<PropertyEvidence["outline"]>}) {
  return <figure className="property-parcel"><svg viewBox="0 0 300 174" role="img" aria-label={"County outline for parcel "+outline.apn}>
              <path d={outline.path} fillRule="evenodd" fill="var(--parcel-fill, #cbddcf)" stroke="var(--pine)" strokeWidth="1.7" vectorEffect="non-scaling-stroke"/>
            </svg><figcaption>Parcel {outline.apn} · North up
              <small>{outline.county || "County parcel layer"}{outline.snapshotAt && " · Map snapshot "+displayDate(outline.snapshotAt)}</small></figcaption></figure>;
}

export function PhysicalEvidence({data,point}:{data:PropertyEvidence;point:{latitude:number;longitude:number}|null}) {
  const askHref=siteAskHref(data.distributedSiteId);
  return <>
        {askHref && <p><Link className="text-link" href={askHref}>Ask about this site</Link></p>}
        <PropertyImagery point={point} photos={data.photos} siteId={data.distributedSiteId}/>
        {data.photosChecked && <p className="acq-meta">Photos checked {displayDate(data.photosChecked)}</p>}
        <SharedPropertyPhotos key={data.distributedSiteId} distributedSiteId={data.distributedSiteId}/>
        <div className="property-research-grid">
          <section><h4>Parcel and land use</h4>
            {data.outline && <PropertyParcelOutline outline={data.outline}/>}
            <Findings facts={data.parcel} empty="No parcel or land-use evidence on the linked record."/></section>
          <section><h4>Power</h4>{data.powerConflict && <p className="acq-alert">Recorded service readings disagree.</p>}
            <Findings facts={data.power} empty="No sourced electrical reading on the linked record."/><p className="property-next">{data.powerNext}</p></section>
        </div>
  </>;
}
function Findings({facts,empty}:{facts:PropertyEvidence["power"];empty:string}) {
  return facts.length ? <dl className="property-facts">{facts.map((fact,i)=><div key={i}>
    <dt>{fact.label}</dt><dd>{fact.value}<small>{fact.href?<a className="text-link" href={fact.href} target="_blank" rel="noreferrer">{fact.source==="Source not recorded"?"Open source":fact.source} ↗</a>:fact.source}
      {fact.date && " · "+fact.date}</small></dd></div>)}</dl> : <p className="acq-meta">{empty}</p>;
}
