"use client";
import { useEffect, useRef, useState } from "react";
import type { LocalGrid } from "@/lib/acquisition/locationGrid";
import type { LocationDossier, LocationSource } from "@/lib/acquisition/location";
import type { AcquisitionSite } from "@/lib/acquisition/serverTypes";
import { propertyResearchCriteria } from "@/lib/acquisition/screening";
import PropertyMatch from "./PropertyMatch";
import PropertyPhotos from "./PropertyPhotos";
import PropertyVerification from "./PropertyVerification";
import { PropertyImagery } from "./LinkedPropertyEvidence";
import { displayDate, externalSource, systemNames } from "./presentation";
import "./propertyResearch.css";

function EvidenceSource({source}:{source:LocationSource}) {
  const href=externalSource(source.url);
  return <small className="property-source">{href?<a className="text-link" href={href} target="_blank" rel="noreferrer">{source.label} ↗</a>:source.label}
    {source.observedAt && " · "+displayDate(source.observedAt)}</small>;
}

function NearbyGrid({grid}:{grid:LocalGrid}) {
  const href=externalSource(grid.sourceUrl);
  return <section className="property-grid-context"><h4>Nearby mapped electrical infrastructure</h4>
    {grid.status==="mapped" ? <dl className="property-facts">{grid.features.map(feature=><div key={feature.kind}>
      <dt>{feature.kind==="substation"?"Nearest mapped substation":"Nearest mapped line"}</dt>
      <dd>{feature.metres.toLocaleString()} m from the pin</dd></div>)}</dl> :
      <p>{grid.status==="unavailable"?"The local grid map is unavailable.":"The local map has no qualifying electrical features within "+(grid.searchedMetres/1000).toLocaleString()+" km."}</p>}
    {grid.status!=="unavailable" && <p className="acq-meta">Straight-line distances use the nearest mapped geometry. A utility study establishes the service route and available capacity.</p>}
    <small className="property-source">{href && <a className="text-link" href={href} target="_blank" rel="noreferrer">© OpenStreetMap contributors ↗</a>}
      {grid.snapshotAt && " · Map snapshot "+displayDate(grid.snapshotAt)}</small>
  </section>;
}

function LocationResearch({site}:{site:AcquisitionSite}) {
  const [data,setData]=useState<LocationDossier|null>(null);
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const [refresh,setRefresh]=useState(0);
  const requestKey=useRef({target:"",key:""});
  const sending=useRef(false);
  useEffect(()=>{
    const controller=new AbortController();
    setData(null);setError("");
    (async()=>{
      const res=await fetch("/api/acquisition/location?"+new URLSearchParams({siteId:site.id}),{signal:controller.signal,cache:"no-store"});
      if(!res.ok) throw new Error("Could not load location evidence.");
      const next=await res.json() as LocationDossier;
      if(!controller.signal.aborted) setData(next);
    })().catch(e=>{if(!controller.signal.aborted) setError(e.message);});
    return ()=>controller.abort();
  },[site.id,site.version,refresh]);
  async function request() {
    if(sending.current || !data?.canRequest || !data.addressHash) return;
    const target=site.id+"/"+data.addressHash;
    if(requestKey.current.target!==target) requestKey.current={target,key:crypto.randomUUID()};
    sending.current=true;setBusy(true);setError("");
    try {
      const res=await fetch("/api/acquisition/location",{method:"POST",headers:{"Content-Type":"application/json","Idempotency-Key":requestKey.current.key},
        body:JSON.stringify({siteId:site.id,addressHash:data.addressHash,provider:"us-census"})});
      if(!res.ok) throw new Error((await res.json()).error || "Could not request the location lookup.");
      requestKey.current={target:"",key:""};setRefresh(v=>v+1);
    } catch(e) {setError(e instanceof Error?e.message:"Could not request the lookup.");}
    finally {sending.current=false;setBusy(false);}
  }
  const directSources=site.sources.filter(row=>row.isCurrent && row.sourceSystem==="manual" && row.sourceUrl && (!data?.source || row.sourceUrl!==data.source.url));
  const seen=new Set<string>();
  const submitted=directSources.flatMap(row=>{
    const href=externalSource(row.sourceUrl);
    if(!href || seen.has(href)) return [];
    seen.add(href);
    return [{href,date:row.sourceUpdatedAt || row.observedAt}];
  });
  const mapPoint=data?.point;
  const mapQuery=mapPoint ? mapPoint.latitude+","+mapPoint.longitude : data?.address && data.status!=="needs-review" ? data.address : null;
  return <section className="property-location">
    <h3>Location and imagery</h3>
    {data && <><div className="property-location-summary"><div>
      <p className="property-address">{data.address || "Address unconfirmed"}</p>
      {data.point && <p className="acq-meta">{data.point.latitude.toFixed(6)}, {data.point.longitude.toFixed(6)}</p>}
      {data.source && <EvidenceSource source={data.source}/>}
      </div>{mapQuery && <a className="text-link" href={"https://www.google.com/maps/search/?"+new URLSearchParams({api:"1",query:mapQuery})}
        target="_blank" rel="noreferrer">{mapPoint?"Open map":"Find address on map"} ↗</a>}</div>
      <p>{data.message}</p>
      {data.point && <PropertyImagery key={data.point.latitude+","+data.point.longitude} point={data.point} siteId={site.id}/>}
      {data.parcels.length>0 && <dl className="property-facts">{data.parcels.map((parcel,i)=><div key={i}>
        <dt>Reported parcel ID</dt><dd>{parcel.value}<EvidenceSource source={parcel.source}/></dd></div>)}</dl>}
      {data.grid && <NearbyGrid grid={data.grid}/>}
      {data.canRequest && <button type="button" className="paper-btn" disabled={busy} onClick={request}>{busy?"Requesting…":data.confirmMunicipality ? "Confirm "+data.confirmMunicipality+" and look up with U.S. Census" : "Look up address with U.S. Census"}</button>}
      {data.status==="pending" && <button className="text-link" type="button" onClick={()=>setRefresh(v=>v+1)}>Refresh lookup status</button>}
    </>}
    {submitted.map(row=><small className="property-source" key={row.href}><a className="text-link" href={row.href} target="_blank" rel="noreferrer">Open submitted source ↗</a>
      {" · "+displayDate(row.date)}</small>)}
    {!data && !error && <p role="status">Loading location evidence…</p>}
    {error && <p role="alert">{error} <button className="text-link" type="button" onClick={()=>setRefresh(v=>v+1)}>Refresh</button></p>}
  </section>;
}

export default function PropertyResearch({site,crossProgram,canUpload,onChange}:{site:AcquisitionSite;crossProgram:boolean;canUpload:boolean;onChange:()=>void}) {
  const criteria=propertyResearchCriteria(site);
  const recorded=criteria.filter(c=>c.evidence.length>0);
  const outstanding=criteria.filter(c=>!c.evidence.length);
  return <div className="property-research">
    <LocationResearch site={site}/>
    <PropertyPhotos siteId={site.id} siteVersion={site.version} canUpload={canUpload} onChanged={onChange}/>
    <section className="property-referral-research"><h3>Referral evidence</h3>
      {recorded.length>0 && <dl className="property-facts">{recorded.map(c=><div key={c.id}>
        <dt>{c.label}{c.state==="conflicting" && <small>Sources disagree</small>}</dt>
        <dd>{c.evidence.map(e=><div key={e.sourceKey+e.revision+e.field}><strong>{e.field}</strong> · {e.value}
          <EvidenceSource source={{label:systemNames[e.sourceSystem],url:e.sourceUrl,observedAt:e.sourceUpdatedAt || e.observedAt}}/></div>)}</dd></div>)}</dl>}
      {outstanding.length>0 && <details className="disclosure"><summary className="disclosure">Open evidence questions ({outstanding.length})</summary>
        <ul>{outstanding.map(c=><li key={c.id}>{c.question}</li>)}</ul></details>}
      {!criteria.length && <p>Record the intended use to identify its site evidence requirements.</p>}
    </section>
    <PropertyVerification site={site}/>
    {crossProgram && site.recordKind==="lead" && <PropertyMatch siteId={site.id} siteVersion={site.version} onChange={onChange}/>}
  </div>;
}
