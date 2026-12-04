"use client";
import { useEffect, useState } from "react";
import { displayDate, externalSource } from "./presentation";
type ArchiveRow = { kind:string; sourceUrl:string; revision:string; observedAt:string; match:string; fields:Record<string,string> };
type Archive = {history:ArchiveRow[]; candidatesNeedingReview:number};

export default function ArchiveHistory({siteId}:{siteId:string}) {
  const [open,setOpen]=useState(false);
  const [data,setData]=useState<Archive|null>(null);
  const [error,setError]=useState("");
  const [attempt,retry]=useState(0);
  useEffect(()=>{
    if (!open) return;
    const stop=new AbortController(); setError("");
    fetch("/api/acquisition/history?siteId="+encodeURIComponent(siteId),{cache:"no-store",signal:stop.signal})
      .then(async r=>{if (!r.ok) throw Error("Could not load archived rows."); return r.json();})
      .then(result=>{if(!stop.signal.aborted)setData(result);})
      .catch((err:Error)=>{if(!stop.signal.aborted)setError(err.message);});
    return ()=>stop.abort();
  },[siteId,open,attempt]);
  return <section className="acq-card"><button type="button" className="paper-btn" aria-expanded={open} onClick={()=>setOpen(!open)}>{open ? "Hide archived rows":"View archived rows"}</button>
    {open && (error ? <p role="alert">{error} <button type="button" className="text-link" onClick={()=>retry(v=>v+1)}>Retry</button></p> : !data ? <p>Loading archive…</p> : <>
      <p>{data.history.length} linked archive rows · {data.candidatesNeedingReview} possible matches awaiting review</p>
      {data.history.map((r,i)=><article key={r.revision+"|"+i} className="acq-source"><h4>{r.kind} · Captured {displayDate(r.observedAt)}</h4>
        <dl className="acq-facts">{Object.entries(r.fields).map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
        {externalSource(r.sourceUrl) && <a href={r.sourceUrl} className="text-link" target="_blank" rel="noreferrer">Open archived source ↗</a>}
      </article>)}
    </>)}</section>;
}
