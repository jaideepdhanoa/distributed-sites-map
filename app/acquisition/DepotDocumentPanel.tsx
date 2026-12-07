"use client";

import { useEffect, useState, type ReactNode } from "react";
import { layoutSourcePages } from "@/lib/acquisition/depotLayoutReadiness";
import DepotLayoutReadiness, { type FiledLayoutPage } from "./DepotLayoutReadiness";
import type { DepotDocumentView } from "@/lib/acquisition/depotDocuments";
import { researchSourceUrl } from "@/lib/acquisition/propertyResearch";
import DepotDocumentGap from "./DepotDocumentGap";
import DepotEvidenceChecks from "./DepotEvidenceChecks";
import DocumentPage, { validBox } from "./DepotDocumentPage";
import type { DepotReviewDraft, PageSelection } from "./DepotFinding";
import { displayDate } from "./presentation";
import "./depotDocuments.css";

type Props = {
  sourceVersion?: string; filedLayouts?:FiledLayoutPage[]; renderAssessments?: (documents: DepotDocumentView[])=>ReactNode;
  siteId?:string;distributedSiteId?:string;uses?:string[];compact?:boolean;onReview?:(draft:DepotReviewDraft)=>void;draft?:DepotReviewDraft|null;onStaleDraft?:()=>void};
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

function DocumentCollection({documents,distributed,siteId,uses,onReview,reference,requestedId,filedLayouts}:{filedLayouts?:FiledLayoutPage[];requestedId:string|null;documents:DepotDocumentView[];distributed:boolean;siteId?:string;uses:string[];onReview?:Props["onReview"];reference:PageSelection|null}) {
  const first=documents.find(doc=>doc.siteId===siteId) ?? documents[0];
  const [activeId,setActiveId]=useState(reference?.documentId ?? requestedId ?? first?.id);
  const [number,setNumber]=useState<number|null>(reference?.page ?? null);
  const [citing,setCiting]=useState(Boolean(reference));
  const [jump,setJump]=useState<{ref:PageSelection;count:number}|null>(null);
  const item=documents.find(document=>document.id===activeId) ?? (!citing ? first : undefined);
  const page=item?.pages.find(p=>p.page===number) ?? (!citing ? item?.pages[0] : undefined);
  const invalidCitation=citing && reference && (!item || item.resultId!==reference.resultId || !page || page.match!=="matched" ||
    (reference.region!==null ? !page.regions[reference.region] : !page.imageHref));
  if (!citing && requestedId && activeId===requestedId && !documents.some(d=>d.id===requestedId)) return <div className="depot-doc-status">
    <p>The requested source is unavailable for this offer.</p>
    <button type="button" className="text-link" onClick={()=>setActiveId(first?.id)}>Show current document evidence</button>
  </div>;
  if (invalidCitation) return <div className="depot-doc-status">
    <p>The cited page or area is unavailable under the current source revision and access.</p>
    <button type="button" className="text-link" onClick={()=>{setActiveId(first?.id);setNumber(null);setCiting(false);}}>Show current document evidence</button>
  </div>;
  const own=distributed ? documents : documents.filter(doc=>doc.siteId===siteId);
  const layoutPages=own.flatMap(layoutSourcePages).sort((a,b)=>Number(b.drawingCandidate)-Number(a.drawingCandidate));
  function selectPassage(ref:PageSelection) {
    const current=documents.find(d=>d.id===ref.documentId && d.resultId===ref.resultId && d.status==="extracted");
    if(ref.region===null || !current?.pages.find(p=>p.page===ref.page && p.match==="matched")?.regions[ref.region]) return;
    setCiting(false);setActiveId(ref.documentId);setNumber(ref.page);
    setJump(previous=>({ref,count:(previous?.count ?? 0)+1}));
  }
  const gap=!layoutPages.length && siteId && !distributed ? <DepotDocumentGap siteId={siteId} uses={uses} documents={documents}/> : null;
  if (!item) return gap ?? <p className="acq-meta">No source documents are available for these premises under your current access.</p>;
  const original=researchSourceUrl(item.sourceHref);
  const listing=researchSourceUrl(item.listingHref);
  const file=researchSourceUrl(item.documentHref);
  const filePage=file && page && /\.pdf$/i.test(new URL(file).pathname) ? file.replace(/#.*$/,"")+"#page="+page.page : file;
  const titleId="depot-source-"+item.id;
  const target=jump?.ref.documentId===item.id && jump.ref.resultId===item.resultId && jump.ref.page===page?.page ? jump.ref : citing && reference ? reference : undefined;
  return <>
    {gap}
    <DepotLayoutReadiness siteId={siteId} pages={layoutPages} filed={filedLayouts} onSelect={selectPassage}/>
    {documents.length>1 && <label>Document and offered premises<select aria-label="Document and offered premises" className="secondary" value={item.id} onChange={e=>{
      setCiting(false);setJump(null);setActiveId(e.target.value);setNumber(null);
    }}>{documents.map(doc=><option key={doc.id} value={doc.id}>{doc.title} · {doc.premises}</option>)}</select></label>}
    <section className="depot-doc-detail" aria-labelledby={titleId}>
      <div className="depot-doc-title"><h4 id={titleId}>{item.title}</h4><span className="research-basis">{labels[item.status]}</span></div>
      <p>Offered premises · {item.premises}</p>
      <p className="acq-meta">{item.sourceLabel} · Revision {item.revision}{item.sourceDate && " · "+displayDate(item.sourceDate)}</p>
      {item.matchBasis && <p className="acq-meta">Premises match · {item.matchBasis}</p>}
      {item.rightsBasis && <p className="acq-meta">Document access · {item.rightsBasis}</p>}
      <div className="depot-doc-links">{filePage && <a className="text-link" rel="noreferrer" target="_blank" href={filePage}>Open original document ↗</a>}
        {listing && listing!==file && <a className="text-link" rel="noreferrer" target="_blank" href={listing}>Open listing ↗</a>}
        {original && original!==file && original!==listing && <a className="text-link" rel="noreferrer" target="_blank" href={original}>Open source referral ↗</a>}</div>
      {item.viewerRequestObservedAt && <p className="acq-meta">Drive confirmed a Viewer access request by {displayDate(item.viewerRequestObservedAt)}.</p>}
      {item.reason && <p className="acq-meta">{item.reason}</p>}
      {item.status==="extracted" && <DepotEvidenceChecks document={item} onSelect={(pageNumber,regionIndex)=>{
        if(item.resultId) selectPassage({documentId:item.id,resultId:item.resultId,page:pageNumber,region:regionIndex});
      }}/>}

      {item.status==="extracted" && item.pages.length===0 && <p className="acq-meta">No page evidence is available for this offer under your current access.</p>}
      {page && <>
        {item.pages.length>1 ? <label>Source page<select aria-label="Source page" className="secondary" value={page.page} onChange={event=>{setCiting(false);setJump(null);setNumber(Number(event.target.value));}}>
          {item.pages.map(p=><option key={p.page} value={p.page}>Page {p.page} · {p.match==="matched"?"Matched":"Premises unresolved"}</option>)}
        </select></label> : <h5>Page {page.page}</h5>}
        <DocumentPage key={[item.id,item.resultId,page.page,citing,jump?.count].join(":")} item={item} page={page} initial={target} onReview={onReview} distributed={distributed}/>
      </>}
    </section>
  </>;
}

export default function DepotDocumentPanel({siteId,distributedSiteId,uses=[],compact=false,onReview,draft,onStaleDraft,sourceVersion,renderAssessments,filedLayouts}:Props) {
  const query=siteId ? new URLSearchParams({siteId}).toString() : distributedSiteId ? new URLSearchParams({distributedSiteId}).toString() : "";
  const [read,setRead]=useState<{key:string;data:ResponseData}|null>(null);
  const [error,setError]=useState("");
  const [denied,setDenied]=useState(false);
  const [epoch,setEpoch]=useState(0);
  const [requestedId,setRequestedId]=useState<string|null>(null);
  const [reference,setReference]=useState<PageSelection|null>(null);
  const [open,setOpen]=useState(!compact);
  const readKey=JSON.stringify([query,sourceVersion,epoch]);
  const data=read?.key===readKey ? read.data : null;
  useEffect(()=>{
    const locate=()=>{setReference(requestedPage());setRequestedId(new URLSearchParams(window.location.search).get("doc"));};
    locate();window.addEventListener("popstate",locate);
    return ()=>window.removeEventListener("popstate",locate);
  },[]);
  useEffect(()=>{
    if (!query || !open) return;
    const abort=new AbortController();
    setRead(null);setError("");setDenied(false);
    fetch("/api/acquisition/depot-documents?"+query,{cache:"no-store",credentials:"same-origin",signal:abort.signal})
      .then(async response=>{
        if (!response.ok) {
          const lost=[401,403,404].includes(response.status);
          if(!abort.signal.aborted) setDenied(lost);
          throw Error(lost ? "Document evidence is unavailable under current access." : "Could not load the document register.");
        }
        const result:ResponseData=await response.json();
        if (!abort.signal.aborted) setRead({key:readKey,data:result});
      }).catch((err:Error)=>{if (!abort.signal.aborted) setError(err.message);});
    return ()=>abort.abort();
  },[query,readKey,open]);
  useEffect(()=>{
    if(!draft || !onStaleDraft || (!data && !denied)) return;
    const current=data?.documents.find(d=>d.id===draft.documentId && d.resultId===draft.resultId && d.status==="extracted");
    const source=current?.pages.find(p=>p.page===draft.page && p.match==="matched");
    if(!source || (draft.region===null ? !source.imageHref : !source.regions[draft.region])) onStaleDraft();
  },[data,denied,draft,onStaleDraft]);
  const pending=data?.documents.some(doc=>doc.status==="processing" || doc.status==="queued");
  useEffect(()=>{
    if (!open) return;
    const refresh=()=>{if(document.visibilityState==="visible")setEpoch(value=>value+1);};
    document.addEventListener("visibilitychange",refresh);
    const timer=pending ? window.setTimeout(refresh,30000) : undefined;
    return ()=>{document.removeEventListener("visibilitychange",refresh);window.clearTimeout(timer);};
  },[open,pending,epoch]);
  return <><section id="depot-documents" className="depot-documents shared-research" aria-label="Depot flyer evidence">
    {compact ? <button type="button" className="text-link" aria-expanded={open} onClick={()=>setOpen(!open)}>{open?"Hide linked depot documents":"View linked depot documents"}</button> :
      <h3>Flyer page evidence</h3>}
    {open && <>
      {!data && !error && <p role="status">Loading document evidence…</p>}
      {error && <p role="alert">{error} <button type="button" className="text-link" onClick={()=>setEpoch(n=>n+1)}>Retry document evidence</button></p>}
      {data?.status==="migration-pending" && <p role="status">Document processing is awaiting setup.</p>}
      {data?.status==="ready" && <DocumentCollection key={query+JSON.stringify([reference,requestedId])} documents={data.documents}
        filedLayouts={filedLayouts} reference={reference} requestedId={requestedId} siteId={siteId} uses={uses} distributed={Boolean(distributedSiteId)} onReview={onReview}/>}
    </>}
  </section>
    {renderAssessments?.(open && data?.status==="ready" ? data.documents : [])}
  </>;
}
