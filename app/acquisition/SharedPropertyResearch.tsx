"use client";

import { useEffect, useState } from "react";
import { Camera, Fence, Layers, Zap } from "lucide-react";
import type { AcquisitionSite } from "@/lib/acquisition/serverTypes";
import { researchSourceUrl, type PropertyResearchView } from "@/lib/acquisition/propertyResearch";
import { researchPhoto } from "@/lib/acquisition/researchPhotos";
import DepotDeskAssessments from "./DepotDeskAssessments";
import DepotDocumentPanel from "./DepotDocumentPanel";
import type { DepotReviewDraft } from "./DepotFinding";
import PropertyVerification from "./PropertyVerification";
import PropertyPhotos from "./PropertyPhotos";
import PropertyOffers from "./PropertyOffers";
import { PropertyParcelOutline } from "./LinkedPropertyEvidence";
import { displayDate, externalSource } from "./presentation";
import "./sharedPropertyResearch.css";

const domains = [
  {key:"parcel",label:"Parcel",icon:Layers,gap:"Parcel identity and boundaries still need a source."},
  {key:"imagery",label:"Imagery",icon:Camera,gap:"No dated photo or imagery reference is available here."},
  {key:"access",label:"Access",icon:Fence,gap:"The entrance, access rights and vehicle path still need evidence."},
  {key:"power",label:"Power",icon:Zap,gap:"The current service and available electrical capacity still need a source."},
] as const;

const basisLabels = {reported:"Source reports", verified:"Verified", mapped:"Mapped", disputed:"Disputed", open:"Open question"} as const;

function ResearchCitation({href,source,date}:{href:string|null;source:string;date:string|null}) {
  const safeHref = href?.startsWith("/") && !href.startsWith("//") ? href : externalSource(href);
  return <small className="research-citation">
    {safeHref ? <a className="text-link" href={safeHref} target="_blank" rel="noreferrer">{source} ↗</a> : source}
    {date && <> · <time dateTime={date}>{displayDate(date)}</time></>}
  </small>;
}

export default function SharedPropertyResearch({site,revision,canUpload,canReview,onPhoto,onMatch}:{
  site:AcquisitionSite;revision:number;canUpload:boolean;canReview:boolean;onPhoto:()=>void;onMatch?:()=>void
}) {
  const [draft,setDraft] = useState<DepotReviewDraft|null>(null);
  const [receipt,setReceipt] = useState("");
  const [active,setActive] = useState<typeof domains[number]["key"]>("parcel");
  const [read,setRead] = useState<{key:string;view:PropertyResearchView}|null>(null);
  const [error,setError] = useState("");
  const [refresh,setRefresh] = useState(0);
  const readKey=JSON.stringify([site.id,site.version,site.projectReview,revision,refresh]);
  const data=read?.key===readKey ? read.view : null;
  useEffect(()=>{
    const controller = new AbortController();
    setRead(null);
    setError("");
    async function load() {
      const response = await fetch("/api/acquisition/property-research?" + new URLSearchParams({siteId:site.id}),
        {cache:"no-store",signal:controller.signal});
      if (!response.ok) throw Error(response.status === 403 ? "Shared research is unavailable for your current source access." : "Could not load shared property research.");
      const view:PropertyResearchView = await response.json();
      if (view.siteId !== site.id) throw Error("The property changed. Refresh its research.");
      if (!controller.signal.aborted) setRead({key:readKey,view});
    }
    load().catch((err:Error)=>{ if (!controller.signal.aborted) setError(err.message); });
    return ()=>controller.abort();
  },[site.id,readKey]);

  // Re-read the current grants, identity and findings when a reviewer returns
  // from a source. Also pick up a completed queued pass in an open dossier.
  useEffect(()=>{
    const check=()=>{ if (document.visibilityState==="visible") setRefresh(n=>n+1); };
    document.addEventListener("visibilitychange",check);
    const timer=data?.schemaReady!==false && data?.status==="pending" ? window.setTimeout(check,30000) : undefined;
    return ()=>{
      document.removeEventListener("visibilitychange",check);
      window.clearTimeout(timer);
    };
  },[data]);

  const selected = domains.find(domain=>domain.key===active)!;
  const findings = data?.categories.find(group=>group.key===active)?.findings ?? [];
  const ownPhotos=active==="imagery" ? findings.filter(finding=>researchPhoto(finding)?.siteId===site.id) : [];
  const visibleFindings=active==="imagery" ? findings.filter(finding=>researchPhoto(finding)?.siteId!==site.id) : findings;
  function renderFinding(finding:PropertyResearchView["categories"][number]["findings"][number], index:number) {
    const photo = active==="imagery" ? researchPhoto(finding)?.href : null;
    return <li key={index}>
      <span className={"research-basis "+finding.basis}>{basisLabels[finding.basis]}</span>
      <div>{photo && <a href={photo} target="_blank" rel="noreferrer" className="research-image">
        <img src={photo} loading="lazy" decoding="async" alt={finding.value}/></a>}
        <strong>{finding.label}</strong><p>{finding.value}</p>
        <small className="research-citation">Evidence applies to {finding.premises}</small>
        <ResearchCitation href={finding.href} source={finding.source} date={finding.date}/>
      </div>
    </li>;
  }
  return <>
    <section className="shared-research" aria-label="Shared property research">
      <header className="research-heading">
        <div><h3>Physical property</h3><p>Parcel, imagery, access and power evidence for each proposed use.</p></div>
        {data && <div className="research-status" role="status">
          <strong>{data.schemaReady===false ? "Research setup pending" : data.status==="ready" ? "Research checked" : data.status==="pending" ? "Research queued" : "Research needs attention"}</strong>
          {data.checkedAt && <time dateTime={data.checkedAt}>{displayDate(data.checkedAt)}</time>}
        </div>}
      </header>
      {!data && !error && <p role="status">Loading shared research…</p>}
      {error && <p role="alert">{error} <button className="text-link" type="button" onClick={()=>setRefresh(n=>n+1)}>Retry research</button></p>}
      <div className="research-domains" role="group" aria-label="Physical evidence">
          {domains.map(({key,label,icon:Icon})=>{
            const count = data?.categories.find(group=>group.key===key)?.findings.length ?? 0;
            return <button className="paper-btn" type="button" key={key}
              aria-label={label} aria-pressed={key===active} onClick={()=>setActive(key)}>
              <Icon size={19} strokeWidth={1.6} aria-hidden="true"/><span>{label}</span>
              <small>{count ? count+" "+(count===1?"finding":"findings") : data ? (data.schemaReady===false ? "Pending" : data.status==="pending" ? "Queued" : "Open") : "—"}</small>
            </button>;
          })}
        </div>
        <div className="research-domain-findings" role="region" aria-label={selected.label+" findings"}>
          {active==="parcel" && data?.outline && <PropertyParcelOutline outline={data.outline}/>}
          {visibleFindings.length ? <ul>{visibleFindings.map(renderFinding)}</ul> :
            data && !findings.length && active!=="imagery" && <p>{data.schemaReady!==false && data.status==="pending" ? "This research is queued. " : ""}{selected.gap}</p>}
          {active==="imagery" && <>
            <PropertyPhotos key={site.id} siteId={site.id} siteVersion={site.version} canUpload={canUpload} currentPhotos={ownPhotos} onChanged={onPhoto}/>
            {!!data?.sourceDocuments?.length && <section className="research-documents" aria-label="Flyers and source documents">
              <h4>Flyers and source documents</h4>
              <ul>{data.sourceDocuments.map((doc,index)=>{
                const file=researchSourceUrl(doc.documentHref),original=researchSourceUrl(doc.sourceHref);
                return <li key={index}>
                  <div><small className="research-basis">{doc.field}</small>
                    <p>{file ? <a className="text-link" href={file} target="_blank" rel="noreferrer">{doc.text} ↗</a> : doc.text}</p>
                    <small className="research-citation">Submitted for {doc.premises} · Revision {doc.revision}</small>
                    <ResearchCitation href={original} source={original ? "Open original referral · "+doc.source : doc.source} date={doc.date}/>
                  </div>
                </li>;
              })}</ul>
            </section>}
            <a className="text-link" href="#property-location-imagery">Inspect location and aerial imagery</a>
          </>}
          {data && data.status!=="ready" && <button className="text-link" type="button" onClick={()=>setRefresh(n=>n+1)}>Refresh research status</button>}
        </div>
      {onMatch && <button type="button" className="text-link research-identity-link" onClick={onMatch}>Compare referral identities</button>}
    </section>
    {data?.offerComparison && <PropertyOffers offers={data.offerComparison}/>}
    <DepotDocumentPanel key={site.id} siteId={site.id} uses={site.uses} draft={draft} sourceVersion={site.version+"/"+Boolean(site.projectReview)}
      filedLayouts={data?.deskAssessments?.flatMap(entry=>entry.layout && !entry.withheld ? [entry.layout] : [])}
      onStaleDraft={()=>{setDraft(null);setReceipt("The cited page changed or its access ended. Select a current page to continue.");}} onReview={canReview ? value=>{setReceipt("");setDraft(value);} : undefined}
      renderAssessments={documents=><>
        <DepotDeskAssessments assessments={data?.deskAssessments ?? []} documents={documents}/>
        {receipt && <p role="status">{receipt}</p>}
        <PropertyVerification site={site} documents={documents} draft={draft} onCloseDraft={()=>setDraft(null)} charging={data?.linkedCharging ?? null} onSaved={criterion=>{if(criterion==="location")onPhoto();else setRefresh(n=>n+1);if(draft)setReceipt("Page-based finding saved.");}}/>
      </>}/>
  </>;
}
