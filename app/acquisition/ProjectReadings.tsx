"use client";
import { useEffect,useRef,useState } from "react";
import type { ProjectReading,ProjectReadingView } from "@/lib/acquisition/projectReadings";

function Readings({readings}:{readings:ProjectReading[]}) {
  return <dl className="property-facts">{readings.map(r=><div key={r.category}><dt>{r.label}</dt>
    {r.observations.map((o,i)=><dd key={i}>{o.value}<small className="property-source">{o.basis} · {o.date}</small></dd>)}</div>)}</dl>;
}

export default function ProjectReadings({siteId,siteVersion,refresh}:{siteId:string;siteVersion:number;refresh:number}) {
  const [data,setData]=useState<ProjectReadingView|null>(null),[editing,setEditing]=useState(false);
  const [selected,setSelected]=useState<string[]>([]),[message,setMessage]=useState(""),[error,setError]=useState("");
  const [busy,setBusy]=useState(false),[epoch,setEpoch]=useState(0);
  const receipt=useRef({key:"",body:""}),lock=useRef(false);
  const query="?"+new URLSearchParams({siteId});
  useEffect(()=>{
    const control=new AbortController();
    setData(null);setEditing(false);setError("");
    fetch("/api/acquisition/project-readings"+query,{cache:"no-store",signal:control.signal}).then(async res=>{
      if(res.status===404 || res.status===403) return null;
      if(!res.ok) throw Error("Could not read shared project evidence.");
      return await res.json() as ProjectReadingView;
    }).then(view=>{if(!control.signal.aborted){setData(view);setSelected(view?.editor?.selected ?? []);}})
      .catch(e=>{if(!control.signal.aborted)setError(e.message);});
    return ()=>control.abort();
  },[query,siteVersion,epoch,refresh]);

  async function save(){
    if(!data?.editor || lock.current) return;
    const editor=data.editor,body=JSON.stringify({siteId,siteVersion:editor.siteVersion,expectedRevision:editor.revision,linkRevision:editor.linkRevision,
      selections:editor.choices.filter(r=>selected.includes(r.category)).map(({category,digest})=>({category,digest}))});
    if(receipt.current.body!==body)receipt.current={body,key:crypto.randomUUID()};
    lock.current=true;setBusy(true);setError("");setMessage("");
    try {
      const sent=await fetch("/api/acquisition/project-readings",{method:"POST",headers:{"Content-Type":"application/json","Idempotency-Key":receipt.current.key},body});
      if(sent.status===409){setEpoch(n=>n+1);setMessage("The evidence changed. Check the latest readings before sharing.");return;}
      if(!sent.ok)throw Error("The project readings could not be saved.");
      const {revision}=await sent.json();
      const res=await fetch("/api/acquisition/project-readings"+query,{cache:"no-store"});
      if(!res.ok)throw Error("The save was received. Reload to verify sharing.");
      const live=await res.json() as ProjectReadingView;
      if(!live.editor || live.editor.revision!==revision)throw Error("The saved revision could not be verified. Reload the current readings.");
      setData(live);setSelected(live.editor.selected);setEditing(false);setMessage(selected.length?"Readings shared with this referral’s project reviewers.":"Shared readings removed.");
      receipt.current={body:"",key:""};
    } catch(e){setError(e instanceof Error?e.message:"The change could not be verified.");}
    finally{lock.current=false;setBusy(false);}
  }

  if(!error && !message && !data?.editor && !data?.published.length)return null;
  return <section className="acq-card" aria-label="Shared project readings"><h3>Shared project readings</h3>
    {data && data.published.length>0 && <><Readings readings={data.published}/><p className="acq-meta">Distributed Sites research · Shared {data.sharedAt?.slice(0,10)}</p></>}
    {data?.editor && !editing && <button className="paper-btn" type="button" onClick={()=>{setEditing(true);setSelected(data.editor!.selected);}}>
      {data.editor.hasRelease?"Manage shared readings":"Share readings with project reviewers"}</button>}
    {data?.editor && editing && <fieldset><legend>Choose the readings reviewers of this referral can see</legend>
      {data.editor.choices.map(c=><div key={c.category}><label><input type="checkbox" className="check" checked={selected.includes(c.category)} disabled={busy}
        onChange={e=>setSelected(prev=>e.target.checked?[...prev,c.category]:prev.filter(k=>k!==c.category))}/>{c.label}</label>
        <ul>{c.observations.map((o,i)=><li key={i}>{o.value} · {o.basis} · {o.date}</li>)}</ul></div>)}
      <div className="acq-tools"><button type="button" className="paper-btn" disabled={busy || (!selected.length ? !data.editor.hasRelease : selected.length===data.editor.selected.length && selected.every(k=>data.editor!.selected.includes(k)))} onClick={save}>
        {selected.length?"Share selected readings":"Remove shared readings"}</button>
        <button type="button" className="text-link" disabled={busy} onClick={()=>setEditing(false)}>Cancel</button></div></fieldset>}
    {message && <p role="status">{message}</p>}
    {error && <p role="alert">{error} <button className="text-link" type="button" onClick={()=>setEpoch(n=>n+1)}>Reload</button></p>}
  </section>;
}
