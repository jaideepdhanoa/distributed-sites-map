"use client";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { PropertyLinkTarget } from "@/lib/acquisition/propertyLinkCatalog";
import LinkedPropertyEvidence from "./LinkedPropertyEvidence";
import {displayDate} from "./presentation";

type Change = { revision:number; action:"link"|"unlink"; reason:string; actor:string; at:string };
type MatchState = { siteId:string; siteVersion:number; revision:number; linked:PropertyLinkTarget|null;
  candidates:PropertyLinkTarget[]; history:Change[]; canEdit:boolean; needsReview:boolean };

export default function PropertyMatch({siteId,siteVersion,onChange}:{siteId:string;siteVersion:number;onChange:()=>void}) {
  const [query,setQuery]=useState("");
  const [search,setSearch]=useState("");
  const [selected,setSelected]=useState("");
  const [reason,setReason]=useState("");
  const [editorOpen,setEditorOpen]=useState(false);
  const [epoch,setEpoch]=useState(0);
  const [result,setResult]=useState<{key:string;data:MatchState|null;error:string}|null>(null);
  const [notice,setNotice]=useState("");
  const [busy,setBusy]=useState(false);
  const locked=useRef(false);
  const receipt=useRef({body:"",key:""});
  const key=JSON.stringify([siteId,siteVersion,search,epoch]);
  useEffect(()=>{
    const controller=new AbortController();
    const params=new URLSearchParams({siteId});
    if(search) params.set("q",search);
    (async()=>{
      const res=await fetch("/api/acquisition/property-link?"+params,{signal:controller.signal,cache:"no-store"});
      if(!res.ok) throw new Error(res.status===403 ? "Cross-program research is restricted." : "Could not load the property match.");
      const data:MatchState=await res.json();
      if(data.siteId!==siteId) throw new Error("Could not verify the returned property.");
      if(!controller.signal.aborted) setResult({key,data,error:""});
    })().catch(e=>{if(!controller.signal.aborted) setResult({key,data:null,error:e.message});});
    return ()=>controller.abort();
  },[siteId,search,key]);
  const current=result?.key===key ? result : null;
  const data=current?.data;
  const linked=data?.linked;
  const candidate=data?.candidates.find(item=>item.siteId===selected);
  const target=linked || candidate;
  async function save(e:FormEvent, clearStale=false) {
    e.preventDefault();
    if(locked.current || !data || data.siteVersion!==siteVersion || (!target && !clearStale) || !reason.trim()) return;
    const body=JSON.stringify({siteId,siteVersion:data.siteVersion,expectedRevision:data.revision,action:(linked || clearStale)?"unlink":"link",
      ...(target && !clearStale ? {distributedSiteId:target.siteId,distributedVersion:target.version} : {}),reason:reason.trim()});
    if(receipt.current.body!==body) receipt.current={body,key:crypto.randomUUID()};
    locked.current=true;setBusy(true);setNotice("");
    try {
      const res=await fetch("/api/acquisition/property-link",{method:"POST",body,
        headers:{"Content-Type":"application/json","Idempotency-Key":receipt.current.key}});
      if(!res.ok) {
        if(res.status===409) {setSelected("");setEpoch(n=>n+1);onChange();}
        throw new Error((await res.json()).error || "Could not save the match.");
      }
      if (window.location.pathname.startsWith("/properties/")) {
        // Resolve the fresh identity from the durable referral after either operation.
        window.location.replace("/properties/"+siteId+"?section=evidence");
        return;
      }
      receipt.current={body:"",key:""};setSelected("");setReason("");setQuery("");setSearch("");setEpoch(n=>n+1);
      setNotice(linked || clearStale?"Property link removed.":"Property link confirmed.");onChange();
    } catch(e) { setNotice(e instanceof Error?e.message:"Could not save the match."); }
    finally { locked.current=false;setBusy(false); }
  }
  return <section className="property-match" aria-label="Distributed Sites research">
    <h3>Distributed Sites research</h3>
    {!current ? <p role="status">Checking for a confirmed property match…</p>
      : current.error ? <p role="alert">{current.error} <button className="text-link" type="button" onClick={()=>setEpoch(n=>n+1)}>Retry</button></p>
      : data && <>
        {linked ? <LinkedPropertyEvidence key={linked.siteId+"-"+data.revision} siteId={siteId} target={linked}/>
          : <p>{data.needsReview ? "The recorded property identity changed. Review the match to restore shared evidence." : data.candidates.length ? "A possible match needs review before evidence can be shared." : "No confirmed property match."}</p>}
        {data.canEdit && data.siteVersion!==siteVersion && <p role="alert">The referral changed. <button type="button" className="text-link" onClick={onChange}>Reload referral</button></p>}
        {data.canEdit && data.siteVersion===siteVersion && <details className="disclosure property-match-editor" open={editorOpen} onToggle={e=>setEditorOpen(e.currentTarget.open)}>
          <summary className="disclosure">{linked?"Review property link":"Match a Distributed Sites property"}</summary>
          {!linked && <form className="property-search" onSubmit={e=>{e.preventDefault();setSearch(query.trim());setSelected("");setNotice("");}}>
            <label>Find a property<input type="search" className="field" value={query} maxLength={150} onChange={e=>setQuery(e.target.value)} placeholder="Address, name, parcel or site ID"/></label>
            <button className="paper-btn" type="submit" disabled={busy}>Search</button>
          </form>}
          {!linked && data.candidates.length>0 && <label>Compare with<select className="secondary" value={selected} onChange={e=>{setSelected(e.target.value);setReason("");setNotice("");}}>
            <option value="">Choose a property</option>{data.candidates.map(item=><option key={item.siteId} value={item.siteId}>{item.name} · {item.address || item.siteId} · {item.market}</option>)}</select></label>}
          {!linked && search && !data.candidates.length && <p>No property matches that search.</p>}
          {target && <form className="property-review-match" onSubmit={e=>save(e)}>
            <p><strong>{target.name}</strong> · {[target.address,target.market,target.siteId,target.parcelNumber && "Parcel "+target.parcelNumber].filter(Boolean).join(" · ")}</p>
            <label>{linked?"Why should this link be removed?":"What identifies this as the same property?"}
              <textarea className="field" rows={2} maxLength={1000} value={reason} disabled={busy} required onChange={e=>setReason(e.target.value)}/></label>
            <button className="paper-btn" type="submit" disabled={busy || !reason.trim()}>{busy?"Saving…":linked?"Remove link":"Confirm same property"}</button>
          </form>}
          {data.needsReview && !target && <form className="property-review-match" onSubmit={e=>save(e,true)}>
            <label>Reason for clearing the previous match<textarea className="field" rows={2} value={reason} required maxLength={1000} onChange={e=>setReason(e.target.value)}/></label>
            <button className="paper-btn" type="submit" disabled={busy || !reason.trim()}>Clear previous match</button>
          </form>}
          {(data.history?.length||0)>0 && <ol className="acq-history">{data.history.map(event=><li key={event.revision}>
            <b>{event.action==="link"?"Linked":"Unlinked"}</b> · {displayDate(event.at)} · {event.actor}<p>{event.reason}</p>
          </li>)}</ol>}
        </details>}
      </>}
    {notice && <p className="acq-notice" role="status">{notice}</p>}
  </section>;
}
