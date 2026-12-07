"use client";

import { useEffect, useRef, useState, type PointerEvent } from "react";
import type { DepotDocumentPage, DepotDocumentView, DepotRegion } from "@/lib/acquisition/depotDocuments";
import { depotPageHref, type DepotReviewDraft, type PageSelection } from "./DepotFinding";

type Box = DepotRegion["box"];
type Mark = {region: number | null; box?: Box};
type Point = [number, number];

const criteria: Record<DepotRegion["kind"], string> = {
  identity:"location", plan:"vehicle-path", parking:"parking-fit", service:"service-bays",
  power:"power", access:"access", charging:"stall-fit",
};

export function validBox(values: number[]): values is Box {
  return values.length === 4 && values.every(n => Number.isFinite(n) && n >= 0 && n <= 1) &&
    values[0] < values[2] && values[1] < values[3];
}

function rectangle(a: Point, b: Point): Box {
  return [Math.min(a[0],b[0]), Math.min(a[1],b[1]), Math.max(a[0],b[0]), Math.max(a[1],b[1])];
}

function localPoint(event: PointerEvent<HTMLDivElement>): Point {
  const bounds = event.currentTarget.getBoundingClientRect();
  const fraction = (part: number) => Math.round(Math.max(0,Math.min(1,part))*10000)/10000;
  return [fraction((event.clientX-bounds.left)/bounds.width),fraction((event.clientY-bounds.top)/bounds.height)];
}

function PageArea({box}:{box:Box}) {
  return <span className="depot-page-area" aria-hidden="true" style={{
    left:box[0]*100+"%", top:box[1]*100+"%", width:(box[2]-box[0])*100+"%", height:(box[3]-box[1])*100+"%",
  }}/>;
}

type Passage = {index:number;region:DepotRegion};

function PositionLocator({page,passages,selected}:{page:DepotDocumentPage;passages:Passage[];selected:number|null}) {
  const plotted=passages.filter(({region})=>validBox(region.box));
  if (!plotted.length || !(page.width>0 && page.height>0)) return null;
  const shown=plotted.slice(0,8);
  const active=plotted.find(item=>item.index===selected);
  if (active && !shown.includes(active)) shown[shown.length-1]=active;
  return <figure className="depot-position-locator">
    <figcaption><strong>Evidence positions on page {page.page}</strong>
      <span>{shown.length===plotted.length ? "Labels show the source passages." : "Showing "+shown.length+" of "+plotted.length+" positions. Select a passage to locate it."} The original drawing stays with the source.</span>
    </figcaption>
    <div className="depot-position-sheet" style={{aspectRatio:page.width+"/"+page.height,width:"min(100%, "+(page.width/page.height*10)+"rem)"}}
      role="img" aria-label={"Locations of "+shown.length+" passages on page "+page.page+(active?", passage "+(active.index+1)+" selected":"")}>
      {shown.map(({index,region})=><span key={index} className={"depot-position"+(index===selected?" selected":"")+(region.basis==="reviewed"?" reviewed":"")}
        style={{left:region.box[0]*100+"%",top:region.box[1]*100+"%",width:(region.box[2]-region.box[0])*100+"%",height:(region.box[3]-region.box[1])*100+"%"}}>
        <b aria-hidden="true">{index+1}</b>
      </span>)}
    </div>
  </figure>;
}

function NumberedArea({onSelect}:{onSelect:(box:Box)=>void}) {
  const [edge,setEdge]=useState(["","","",""]);
  const [error,setError]=useState("");
  return <details className="disclosure depot-coordinates">
    <summary className="disclosure">Enter area coordinates</summary>
    <p>Enter the four edges as percentages of the page, measured from the top left.</p>
    <div>{["Left","Top","Right","Bottom"].map((label,index)=><label key={label}>{label} (%)
      <input className="field" type="number" min="0" max="100" step="any" value={edge[index]} onChange={e=>{
        const next=[...edge];next[index]=e.currentTarget.value;setEdge(next);setError("");
      }}/></label>)}</div>
    <button type="button" className="paper-btn" onClick={()=>{
      const box=edge.map(value=>Number(value)/100);
      if (edge.some(value=>value.trim()==="") || !validBox(box)) {setError("Enter four edges from 0 to 100, with positive width and height.");return;}
      onSelect(box);
    }}>Select these edges</button>
    {error && <p role="alert">{error}</p>}
  </details>;
}

export default function DocumentPage({item,page,initial,onReview,distributed}:{
  item:DepotDocumentView;page:DepotDocumentPage;initial?:Mark;onReview?:(draft:DepotReviewDraft)=>void;distributed:boolean;
}) {
  const [mark,setMark]=useState<Mark|null>(initial ?? null);
  const heading=useRef<HTMLElement>(null);
  useEffect(()=>{if(initial) heading.current?.focus();},[initial]);
  const [imageState,setImageState]=useState<"loading"|"ready"|"unavailable">("loading");
  const [drawing,setDrawing]=useState(false);
  const [drag,setDrag]=useState<Box|null>(null);
  const start=useRef<Point|null>(null);
  const href=page.match==="matched" && page.imageHref?.startsWith("/api/acquisition/depot-document-page?") ? page.imageHref : null;
  const aspect=page.width/page.height;
  const hasImage=imageState==="ready" && Boolean(href);
  const matched=page.match==="matched" && item.status==="extracted" && Boolean(item.resultId);
  const canDraw=matched && hasImage && Boolean(onReview);
  const passages=page.regions.map((region,index)=>({region,index})).sort((a,b)=>Number(b.region.basis==="reviewed")-Number(a.region.basis==="reviewed"));
  const passage=mark && mark.region!==null ? page.regions[mark.region] : undefined;
  const box=passage?.box ?? mark?.box;
  const selected=Boolean(mark && (passage || (hasImage && mark.region===null && box && validBox(box))));
  const selection:PageSelection|null=item.resultId && mark && matched && selected ? {
    documentId:item.id,resultId:item.resultId,page:page.page,region:mark.region,...(mark.region===null && box ? {box} : {}),
  }:null;
  function markArea(area:Box) {
    setMark({region:null,box:area});setDrawing(false);setDrag(null);start.current=null;
  }
  return <section ref={heading} tabIndex={-1} className="depot-source-page" aria-label={"Source page "+page.page}>
    <p className="depot-page-caption"><strong>{page.match==="matched" ? "Matched to these premises" : "Premises unresolved"}</strong> · {page.source==="text" ? "PDF text" : page.source==="ocr" ? "Optical character recognition" : "Image page"}</p>
    {page.reviewRationale && <p className="acq-meta">Premises review · {page.reviewRationale}</p>}
    {href && imageState!=="unavailable" && <div className={"depot-page-sheet"+(drawing?" depot-page-drawing":"")}
      style={{width:"min(100%, "+page.width+"px, "+(Number.isFinite(aspect)?aspect*62:62)+"vh)"}}
      onPointerDown={event=>{
        if (!drawing || !canDraw || !event.isPrimary || event.button!==0) return;
        start.current=localPoint(event);event.currentTarget.setPointerCapture(event.pointerId);setDrag(null);
      }}
      onPointerMove={event=>{if (drawing && start.current && event.isPrimary) setDrag(rectangle(start.current,localPoint(event)));}}
      onPointerUp={event=>{
        if (!drawing || !start.current || !event.isPrimary) return;
        const area=rectangle(start.current,localPoint(event));start.current=null;
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
        if (validBox(area)) markArea(area); else setDrag(null);
      }}
      onPointerCancel={()=>{start.current=null;setDrag(null);}}>
      <img src={href} alt={"Page "+page.page+" of "+item.title} draggable={false}
        onLoad={event=>{const img=event.currentTarget;setImageState(Number.isFinite(aspect) && Math.abs(img.naturalWidth/img.naturalHeight/aspect-1)<0.025?"ready":"unavailable");}}
        onError={()=>setImageState("unavailable")}/>
      {hasImage && (drag ? <PageArea box={drag}/> : box && validBox(box) ? <PageArea box={box}/> : null)}
    </div>}
    {(!href || imageState==="unavailable") && (matched && passages.some(({region})=>validBox(region.box))
      ? <PositionLocator page={page} passages={passages} selected={mark?.region ?? null}/>
      : <p className="acq-meta">The source page image is unavailable.</p>)}
    {page.regions.length>0 && <ol className="depot-passages" aria-label="Source passages">{passages.map(({region,index})=><li key={index}>
      <button type="button" className="paper-btn depot-passage" aria-pressed={mark?.region===index} onClick={()=>{setMark({region:index});setDrawing(false);setDrag(null);}}>
        <strong>Passage {index+1} · {region.kind}{region.basis==="reviewed" && " · Reviewer annotation"}</strong><span>{region.text}</span>
      </button></li>)}</ol>}
    {canDraw && <>
      <button type="button" className="paper-btn" aria-pressed={drawing} onClick={()=>{setDrawing(!drawing);setDrag(null);start.current=null;}}>
        {drawing?"Cancel marking":"Mark an area"}</button>
      {drawing && <p role="status">Drag across the source image to mark the area for this property check.</p>}
      <NumberedArea onSelect={markArea}/>
    </>}
    {selection && (onReview ? <button type="button" className="primary" onClick={()=>onReview({...selection,title:item.title,date:item.sourceDate,
      criterion:passage ? criteria[passage.kind] ?? "vehicle-path" : "vehicle-path"})}>Review {selection.region===null?"marked area":"selected passage"} for a use</button> :
      distributed && <a className="text-link" href={depotPageHref(item.siteId,selection)}>Open this page in the depot offer</a>)}
    {!matched && <p className="acq-meta">Confirm that this page covers the offered premises before citing it in a use assessment.</p>}
  </section>;
}
