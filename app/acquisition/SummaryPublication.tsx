"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { AcquisitionSource } from "@/lib/acquisition/serverTypes";
import { publicationStatuses, publicationUses, type PublishedSummary, type PublicationState } from "@/lib/acquisition/publication";
import { displayDate, externalSource, systemNames } from "./presentation";

type EligibleSource = AcquisitionSource & {sourceSystem:"sheets"|"asana"|"gmail"};
type Action = "publish" | "withdraw";

function SummaryFields({summary}:{summary:PublishedSummary}) {
  return <dl className="acq-facts">
    <div><dt>Name</dt><dd>{summary.name}</dd></div>
    <div><dt>Market</dt><dd>{summary.market}</dd></div>
    <div><dt>Address</dt><dd>{summary.address || "Omitted"}</dd></div>
    <div><dt>Uses</dt><dd>{summary.uses.join(", ") || "Omitted"}</dd></div>
    <div><dt>Status</dt><dd>{summary.sourceStatus || "Omitted"}</dd></div>
  </dl>;
}

export default function SummaryPublication({siteId,sources,onChange}:{
  siteId:string;sources:AcquisitionSource[];onChange:()=>void;
}) {
  const [open,setOpen] = useState(false);
  const [choice,setChoice] = useState("");
  const eligible = sources.filter((source):source is EligibleSource =>
    source.isCurrent && source.sourceSystem!=="manual");
  if (!eligible.length) return null;
  const keyOf = (source:EligibleSource)=>JSON.stringify([source.sourceSystem,source.sourceKey]);
  const selected = eligible.find(source=>keyOf(source)===choice);
  return <section className="acq-card" aria-label="Workspace summary publication">
    <button type="button" className="paper-btn" aria-expanded={open} onClick={()=>setOpen(!open)}>Manage workspace summaries</button>
    {open && <div>
      <label>Private source record
        <select className="secondary" aria-label="Private source record" value={selected ? choice : ""} onChange={e=>setChoice(e.target.value)}>
          <option value="">Choose a current source</option>
          {eligible.map(source=><option key={keyOf(source)} value={keyOf(source)}>{systemNames[source.sourceSystem]} · {displayDate(source.observedAt)} · {source.sourceKey}</option>)}
        </select>
      </label>
      {selected && <PublicationEditor key={choice+"|"+selected.revision} siteId={siteId} source={selected} onChange={onChange}/>}
    </div>}
  </section>;
}

function PublicationEditor({siteId,source,onChange}:{siteId:string;source:EligibleSource;onChange:()=>void}) {
  const [state,setState] = useState<PublicationState|null>(null);
  const [draft,setDraft] = useState<PublishedSummary|null>(null);
  const [confirm,setConfirm] = useState<Action|null>(null);
  const [pending,setPending] = useState(false);
  const [error,setError] = useState("");
  const [notice,setNotice] = useState("");
  const receipt=useRef({body:"",key:""});
  const active=useRef(false);
  const reference={siteId,sourceSystem:source.sourceSystem,sourceKey:source.sourceKey};
  const url="/api/acquisition/publication?"+new URLSearchParams(reference);
  const sourceUrl=externalSource(source.sourceUrl);
  const rawStatus=Object.entries(source.facts).find(([key,value])=>key.trim().toLowerCase()==="status" && value.trim())?.[1].trim().toLowerCase();
  const eligibleStatuses=publicationStatuses.filter(status=>status===rawStatus);

  const read=useCallback(async(signal?:AbortSignal)=>{
    const res=await fetch(url,{cache:"no-store",signal});
    if(res.status===404) throw Error("This source has no eligible workspace publication.");
    if(!res.ok) throw Error("The current publication could not be loaded.");
    const next:PublicationState=await res.json();
    if(next.revision!==source.revision) throw Error("This source has a newer revision. Reopen its current source history.");
    return next;
  },[url,source.revision]);
  function show(next:PublicationState) {
    setState(next);
    const proposed=next.summary || next.suggested;
    setDraft({...proposed,sourceStatus:eligibleStatuses.some(status=>status===proposed.sourceStatus) ? proposed.sourceStatus : null});
    setConfirm(null);
  }
  const [refresh,setRefresh]=useState(0);
  useEffect(()=>{
    const control=new AbortController(); active.current=true;
    setError("");setState(null);setDraft(null);setConfirm(null);
    read(control.signal).then(next=>{if(!control.signal.aborted)show(next);})
      .catch((err:Error)=>{if(!control.signal.aborted)setError(err.message);});
    return ()=>{active.current=false;control.abort();};
  },[read,refresh]);

  function preview(e:FormEvent) {
    e.preventDefault();
    if(!draft || !state?.canPublish) return;
    setDraft({...draft,name:draft.name.trim(),address:draft.address?.trim()||null});
    setConfirm("publish");setError("");setNotice("");
  }
  async function save() {
    if(!state || !draft || !confirm || pending) return;
    const action=confirm;
    const command={...reference,revision:state.revision,expectedSummaryVersion:state.summaryVersion,
      action,summary:action==="publish"?draft:null};
    const body=JSON.stringify(command);
    if(receipt.current.body!==body) receipt.current={body,key:crypto.randomUUID()};
    setPending(true);setError("");setNotice("");
    try {
      const res=await fetch("/api/acquisition/publication",{method:"POST",
        headers:{"Content-Type":"application/json","Idempotency-Key":receipt.current.key},body});
      if(!res.ok) {
        const reply=await res.json().catch(()=>({}));
        if(res.status===401 || res.status===403) {
          setState(null);setDraft(null);setConfirm(null);onChange();
          throw Error("Your current account cannot make this publication change.");
        }
        if(res.status===409) {
          const latest=await read();
          if(active.current) {show(latest);setError("The source or its published summary changed. Review its current fields before saving.");}
          return;
        }
        throw Error(typeof reply.error==="string"?reply.error:"The summary change could not be saved.");
      }
      const saved:PublicationState=await res.json();
      const actual=await read();
      if(!active.current) return;
      if(saved.summaryVersion!==actual.summaryVersion || (action==="withdraw")!==(!actual.summary)) {
        show(actual);
        throw Error("The summary changed again. The current publication is shown below.");
      }
      receipt.current={body:"",key:""};show(actual);
      setNotice(actual.summary ? "Workspace summary published and verified." : "Workspace summary withdrawn and verified.");
      onChange();
    } catch(err) {if(active.current)setError(err instanceof Error ? err.message : "The saved publication could not be verified.");}
    finally {if(active.current)setPending(false);}
  }

  return <div>
    <p className="acq-meta">Original source{sourceUrl && <> · <a className="text-link" href={sourceUrl} target="_blank" rel="noreferrer">Open privately ↗</a></>} · Revision {source.revision}</p>
    {error && <p role="alert" className="acq-alert">{error} {!state && <button type="button" className="text-link" onClick={()=>setRefresh(n=>n+1)}>Reload publication</button>}</p>}
    {notice && <p role="status" className="acq-notice">{notice}</p>}
    {!state || !draft ? !error && <p role="status">Loading current publication…</p> : <>
      <h4>{state.summary?"Published workspace fields":"No published workspace summary"}</h4>
      {state.summary && <SummaryFields summary={state.summary}/>}
      {confirm ? <section aria-label="Review publication change">
        <h4>{confirm==="publish" ? "Preview for workspace readers" : "Withdraw from workspace readers"}</h4>
        {confirm==="publish" ? <SummaryFields summary={draft}/> : <p>Workspace readers lose this source’s published summary. Other source summaries remain independently available.</p>}
        <div className="acq-tools">
          <button type="button" className="primary" disabled={pending} onClick={save}>{pending?"Saving…":confirm==="publish"?"Publish reviewed fields":"Confirm withdrawal"}</button>
          <button type="button" className="text-link" disabled={pending} onClick={()=>{setConfirm(null);setError("");}}>Back</button>
        </div>
      </section> : !state.canPublish ? state.summary && <button type="button" className="paper-btn" onClick={()=>{setConfirm("withdraw");setError("");setNotice("");}}>Withdraw summary</button> : <form className="acq-form" onSubmit={preview}>
        <h4>Prepare workspace fields</h4>
        <p>Enter the property details suitable for all acquisition workspace readers. Keep commercial terms, contacts and source links in the private record.</p>
        {source.sourceSystem==="gmail" && <p>For a forwarded referral, use the suggested label or type the address recorded on the source. An address can also be omitted.</p>}
        <div className="acq-fields">
          <label>Property name to share<input className="field" required maxLength={400} value={draft.name} onChange={e=>setDraft({...draft,name:e.target.value})}/></label>
          <label>Summary market<select className="secondary" aria-label="Summary market" value={draft.market} onChange={e=>setDraft({...draft,market:e.target.value})}>
            {[...new Set([state.suggested.market,"Pending review",...(state.summary?[state.summary.market]:[])])].map(m=><option key={m}>{m}</option>)}
          </select></label>
          <label>Address to share (optional)<input className="field" maxLength={500} value={draft.address||""} onChange={e=>setDraft({...draft,address:e.target.value||null})}/></label>
          <label>Summary status<select className="secondary" aria-label="Summary status" value={draft.sourceStatus||""} onChange={e=>setDraft({...draft,sourceStatus:(e.target.value||null) as PublishedSummary["sourceStatus"]})}>
            <option value="">Omit status</option>{eligibleStatuses.map(v=><option key={v}>{v}</option>)}
          </select></label>
        </div>
        <fieldset><legend>Uses to share</legend>{publicationUses.map(v=><label key={v}>
          <input type="checkbox" className="check" checked={draft.uses.includes(v)} onChange={e=>setDraft({...draft,uses:e.target.checked?[...draft.uses,v]:draft.uses.filter(u=>u!==v)})}/> {v}
        </label>)}</fieldset>
        <div className="acq-tools"><button type="submit" className="paper-btn">Preview workspace summary</button>
          {state.summary && <button type="button" className="text-link" onClick={()=>{setConfirm("withdraw");setError("");setNotice("");}}>Withdraw summary</button>}</div>
      </form>}
    </>}
  </div>;
}
