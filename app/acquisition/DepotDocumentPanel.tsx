"use client";

import { useEffect, useState } from "react";
import type { DepotDocumentView } from "@/lib/acquisition/depotDocuments";
import { researchSourceUrl } from "@/lib/acquisition/propertyResearch";
import DocumentPage, { validBox } from "./DepotDocumentPage";
import type { DepotReviewDraft, PageSelection } from "./DepotFinding";
import { displayDate } from "./presentation";
import "./depotDocuments.css";

type Props = {siteId?:string;distributedSiteId?:string;compact?:boolean;onReview?:(draft:DepotReviewDraft)=>void};
type ResponseData = {documents:DepotDocumentView[];status:"ready"|"migration-pending"};
const labels:Record<DepotDocumentView["status"],string> = {
  needs_review:"Needs source review",queued:"Queued for extraction",processing:"Reading pages",
  extracted:"Pages ready",unavailable:"Source unavailable",unsupported:"Unsupported source",revoked:"Access withdrawn",
};
function requestedPage(): PageSelection | null {
  const q=new URLSearchParams(window.location.search);
  const documentId=q.get("doc"),resultId=q.get("result"),page=Number(q.get("docPage"));
  if (!documentId || !resultId || !Number.isSafeInteger(page) || page<1) return null;
  const passage=q.get("passage"),area=q.get("area");
  if (passage!==null && /^\d+$/.test(passage)) return {documentId,resultId,page,region:Number(passage)};
  const box=area?.split(",").map(Number);
  return box && validBox(box) ? {documentId,resultId,page,region:null,box} : null;
}

function DocumentCollection({documents,distributed,onReview,reference}:{documents:DepotDocumentView[];distributed:boolean;onReview?:Props["onReview"];reference:PageSelection|null}) {
  const [activeId,setActiveId]=useState(reference?.documentId ?? documents[0]?.id);
  const [number,setNumber]=useState<number|null>(reference?.page ?? null);
  const [citing,setCiting]=useState(Boolean(reference));
  const item=documents.find(document=>document.id===activeId) ?? (!citing ? documents[0] : undefined);
  const page=item?.pages.find(p=>p.page===number) ?? (!citing ? item?.pages[0] : undefined);
  const invalidCitation=citing && reference && (!item || item.resultId!==reference.resultId || !page || page.match!=="matched" ||
    (reference.region!==null ? !page.regions[reference.region] : !page.imageHref));
  if (invalidCitation) return <div className="depot-doc-status">
    <p>The cited page or area is unavailable under the current source revision and access.</p>
    <button type="button" className="text-link" onClick={()=>{setActiveId(documents[0]?.id);setNumber(null);setCiting(false);}}>Show current document evidence</button>
  </div>;
  if (!item) return <p className="acq-meta">No source documents are available for these premises under your current access.</p>;
  const original=researchSourceUrl(item.sourceHref);
  const file=researchSourceUrl(item.documentHref);
  const filePage=file && page && /\.pdf$/i.test(new URL(file).pathname) ? file.replace(/#.*$/,"")+"#page="+page.page : file;
  const titleId="depot-source-"+item.id;
  return <>
    {documents.length>1 && <label>Document and offered premises<select className="secondary" value={item.id} onChange={e=>{
      setCiting(false);setActiveId(e.target.value);setNumber(null);
    }}>{documents.map(doc=><option key={doc.id} value={doc.id}>{doc.title} · {doc.premises}</option>)}</select></label>}
    <section className="depot-doc-detail" aria-labelledby={titleId}>
      <div className="depot-doc-title"><h4 id={titleId}>{item.title}</h4><span className="research-basis">{labels[item.status]}</span></div>
      <p>Offered premises · {item.premises}</p>
      <p className="acq-meta">{item.sourceLabel} · Revision {item.revision}{item.sourceDate && " · "+displayDate(item.sourceDate)}</p>
      {item.matchBasis && <p className="acq-meta">Premises match · {item.matchBasis}</p>}
      {item.rightsBasis && <p className="acq-meta">Document access · {item.rightsBasis}</p>}
      <div className="depot-doc-links">{filePage && <a className="text-link" rel="noreferrer" target="_blank" href={filePage}>Open original document ↗</a>}
        {original && original!==file && <a className="text-link" rel="noreferrer" target="_blank" href={original}>Open source referral ↗</a>}</div>
      {item.reason && <p className="acq-meta">{item.reason}</p>}
      {item.status==="extracted" && item.pages.length===0 && <p className="acq-meta">No page evidence is available for this offer under your current access.</p>}
      {page && <>
        {item.pages.length>1 ? <label>Source page<select className="secondary" value={page.page} onChange={event=>{setCiting(false);setNumber(Number(event.target.value));}}>
          {item.pages.map(p=><option key={p.page} value={p.page}>Page {p.page} · {p.match==="matched"?"Matched":"Premises unresolved"}</option>)}
        </select></label> : <h5>Page {page.page}</h5>}
        <DocumentPage key={[item.id,item.resultId,page.page,citing].join(":")} item={item} page={page} initial={citing && reference ? reference : undefined} onReview={onReview} distributed={distributed}/>
      </>}
    </section>
  </>;
}

export default function DepotDocumentPanel({siteId,distributedSiteId,compact=false,onReview}:Props) {
  const query=siteId ? new URLSearchParams({siteId}).toString() : distributedSiteId ? new URLSearchParams({distributedSiteId}).toString() : "";
  const [read,setRead]=useState<{key:string;data:ResponseData}|null>(null);
  const [error,setError]=useState("");
  const [epoch,setEpoch]=useState(0);
  const [reference,setReference]=useState<PageSelection|null>(null);
  const [open,setOpen]=useState(!compact);
  const data=read?.key===query ? read.data : null;
  useEffect(()=>{
    const locate=()=>setReference(requestedPage());
    locate();window.addEventListener("popstate",locate);
    return ()=>window.removeEventListener("popstate",locate);
  },[]);
  useEffect(()=>{
    if (!query || !open) return;
    const abort=new AbortController();
    setRead(null);setError("");
    fetch("/api/acquisition/depot-documents?"+query,{cache:"no-store",credentials:"same-origin",signal:abort.signal})
      .then(async response=>{
        if (!response.ok) throw Error(response.status===403 || response.status===404 ? "Document evidence is unavailable under current access." : "Could not load the document register.");
        const result:ResponseData=await response.json();
        if (!abort.signal.aborted) setRead({key:query,data:result});
      }).catch((err:Error)=>{if (!abort.signal.aborted) setError(err.message);});
    return ()=>abort.abort();
  },[query,epoch,open]);
  const pending=data?.documents.some(doc=>doc.status==="processing" || doc.status==="queued");
  useEffect(()=>{
    if (!open) return;
    const refresh=()=>{if(document.visibilityState==="visible")setEpoch(value=>value+1);};
    document.addEventListener("visibilitychange",refresh);
    const timer=pending ? window.setTimeout(refresh,30000) : undefined;
    return ()=>{document.removeEventListener("visibilitychange",refresh);window.clearTimeout(timer);};
  },[open,pending,epoch]);
  return <section id="depot-documents" className="depot-documents shared-research" aria-label="Depot flyer evidence">
    {compact ? <button type="button" className="text-link" aria-expanded={open} onClick={()=>setOpen(!open)}>{open?"Hide linked depot documents":"View linked depot documents"}</button> :
      <h3>Flyer page evidence</h3>}
    {open && <>
      {!data && !error && <p role="status">Loading document evidence…</p>}
      {error && <p role="alert">{error} <button type="button" className="text-link" onClick={()=>setEpoch(n=>n+1)}>Retry document evidence</button></p>}
      {data?.status==="migration-pending" && <p role="status">Document processing is awaiting setup.</p>}
      {data?.status==="ready" && <DocumentCollection key={query+JSON.stringify(reference)} documents={data.documents}
        reference={reference} distributed={Boolean(distributedSiteId)} onReview={onReview}/>}
    </>}
  </section>;
}
