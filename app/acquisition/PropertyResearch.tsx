"use client";
import { useEffect, useRef, useState } from "react";
import type { LocalGrid } from "@/lib/acquisition/locationGrid";
import type { LocationDossier, LocationSource } from "@/lib/acquisition/location";
import type { AcquisitionSite } from "@/lib/acquisition/serverTypes";
import { propertyResearchCriteria } from "@/lib/acquisition/screening";
import PropertyMatch from "./PropertyMatch";
import SharedPropertyResearch from "./SharedPropertyResearch";
import { PropertyImagery } from "./LinkedPropertyEvidence";
import { displayDate, externalSource, systemNames } from "./presentation";
import FleetBoundaryDiagram from "./FleetBoundaryDiagram";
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

const locationBasis: Record<LocationDossier["status"], string> = {
  "official-pin":"Verified official parcel location", "source-pin": "Coordinates reported by source", "linked-pin": "Pin from reviewed property match",
  geocoded: "Approximate Census address match", "market-city": "Approximate address match, city assumed from market", "postcode-area": "Approximate UK postcode centre", pending: "Address lookup pending",
  available: "Address ready for lookup", "needs-review": "Location needs review",
  "no-address": "Street address unrecorded", "outside-coverage": "Outside Census coverage",
};

function OperatingAreaFinding({ area }: { area: NonNullable<LocationDossier["operatingArea"]> }) {
  const position = area.status === "inside" ? "Pin inside "+area.boundary
    : (area.distanceMiles < 0.01 ? "Less than 0.01" : area.distanceMiles.toLocaleString(undefined, { maximumFractionDigits: area.distanceMiles < 1 ? 2 : 1 }))+" mi outside "+area.boundary;
  return <>{area.diagram && <FleetBoundaryDiagram diagram={area.diagram}/>}<strong>{position}</strong>
    <small>{area.pointBasis === "official-parcel" ? "Verified parcel pin" : area.pointBasis === "address-range" ? "Approximate street pin" : area.pointBasis === "postcode-area" ? "Approximate postcode-centre pin" : area.pointBasis === "source-pin" ? "Source-reported pin" : "Reviewed property pin"} · Distributed Sites boundary{area.snapshotAt && " · "+displayDate(area.snapshotAt)}</small>
  </>;
}

function LocationChecks({ data }: { data: LocationDossier }) {
  const grid = data.grid;
  return <dl className="candidate-location-checks">
    <div><dt>Location</dt><dd>
      <span>{data.confirmMunicipality ? "Municipality needs confirmation" : locationBasis[data.status]}</span>
      {data.source && <EvidenceSource source={data.source}/>}
    </dd></div>
    {data.point && <div className={data.operatingArea?.diagram ? "fleet-boundary-check" : undefined}><dt>Mapped fleet area</dt><dd>{data.operatingArea
      ? <OperatingAreaFinding area={data.operatingArea}/> : "No fleet boundary result for this pin."}</dd></div>}
    {data.parcels.length > 0 && <div><dt>Parcel reference</dt><dd>{data.parcels.map(parcel =>
      <div key={parcel.value}><span>{parcel.value}</span><EvidenceSource source={parcel.source}/></div>)}</dd></div>}
    {grid && <div><dt>Grid proximity</dt><dd>
      {grid.status === "mapped" ? grid.features.map(feature =>
        <div key={feature.kind}>{feature.kind === "substation" ? "Substation" : "Line"} · {feature.metres.toLocaleString()} m from pin</div>)
        : grid.status === "unavailable" ? "Map layer unavailable" : "No features in the mapped layer within "+(grid.searchedMetres/1000)+" km"}
      {grid.status !== "unavailable" && <>
        <small>Partial grid map · Straight-line distance. Utility capacity requires a service study.</small>
        <EvidenceSource source={{ label: "OpenStreetMap", observedAt: grid.snapshotAt || "", url: grid.sourceUrl }}/>
      </>}
    </dd></div>}
  </dl>;
}

export function LocationResearch({site,compact=false}:{site:AcquisitionSite;compact?:boolean}) {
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
  if (compact) {
    if (error) return <p role="alert">{error} <button className="text-link" type="button" onClick={()=>setRefresh(v=>v+1)}>Retry location check</button></p>;
    return data ? <><LocationChecks data={data}/>{data.point &&
      <PropertyImagery key={data.point.latitude+","+data.point.longitude} point={data.point} siteId={site.id}/>}</>
      : <p className="acq-meta" role="status">Checking location evidence…</p>;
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
  return <section className="property-location" id="property-location-imagery">
    <h3>Location and imagery</h3>
    {data && <><div className="property-location-summary"><div>
      <p className="property-address">{data.address || "Address unconfirmed"}</p>
      {data.point && <p className="acq-meta">{data.point.latitude.toFixed(6)}, {data.point.longitude.toFixed(6)}</p>}
      {data.source && <EvidenceSource source={data.source}/>}
      </div>{mapQuery && <a className="text-link" href={"https://www.google.com/maps/search/?"+new URLSearchParams({api:"1",query:mapQuery})}
        target="_blank" rel="noreferrer">{mapPoint?"Open map":"Find address on map"} ↗</a>}</div>
      <p>{data.message}</p>
      {data.operatingArea && <dl className="candidate-location-checks"><div className="fleet-boundary-check"><dt>Mapped fleet area</dt><dd><OperatingAreaFinding area={data.operatingArea}/></dd></div></dl>}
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

export default function PropertyResearch({site,crossProgram,canUpload,canReview,onChange,onMatch}:{site:AcquisitionSite;crossProgram:boolean;canUpload:boolean;canReview:boolean;onChange:()=>void;onMatch?:()=>void}) {
  const [revision,setRevision]=useState(0);
  function evidenceChanged() { setRevision(n=>n+1);onChange(); }
  const criteria=propertyResearchCriteria(site);
  const recorded=criteria.filter(c=>c.evidence.length>0);
  const outstanding=criteria.filter(c=>!c.evidence.length);
  return <div className="property-research">
    <SharedPropertyResearch site={site} revision={revision} canReview={canReview} canUpload={canUpload} onPhoto={evidenceChanged} onMatch={onMatch}/>
    <LocationResearch key={revision} site={site}/>
    <section className="property-referral-research"><h3>Referral evidence</h3>
      {recorded.length>0 && <dl className="property-facts">{recorded.map(c=><div key={c.id}>
        <dt>{c.label}{c.state==="conflicting" && <small>Sources disagree</small>}</dt>
        <dd>{c.evidence.map(e=><div key={e.sourceKey+e.revision+e.field}><strong>{e.field}</strong> · {e.value}
          <EvidenceSource source={{label:systemNames[e.sourceSystem],url:e.sourceUrl,observedAt:e.sourceUpdatedAt || e.observedAt}}/></div>)}</dd></div>)}</dl>}
      {outstanding.length>0 && <details className="disclosure"><summary className="disclosure">Open evidence questions ({outstanding.length})</summary>
        <ul>{outstanding.map(c=><li key={c.id}>{c.question}</li>)}</ul></details>}
      {!criteria.length && <p>Record the intended use to identify its site evidence requirements.</p>}
    </section>
    {crossProgram && site.recordKind==="lead" && <PropertyMatch siteId={site.id} siteVersion={site.version} onChange={evidenceChanged}/>}
  </div>;
}
