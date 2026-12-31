"use client";

import { useEffect, useRef, useState } from "react";
import type { DealProps } from "@/lib/types";
import { acquisitionPrice } from "@/lib/selection/acquisitionPrice";
import type { LoiSave, LoiWorkspace } from "@/lib/loi/protocol";
import { fromSite } from "@/lib/loi/fromSite";
import { changesSince, dollars, issues, newOption, parseProposal, readTransfer, structures, toReport, type Option, type Proposal } from "@/lib/loi/proposal";
import { evaluate, type Structure } from "@/lib/loi/economics";
import { Commercial, Diligence, Operating, Stress, Section } from "./Terms";
import { Results, Matrix } from "./Results";
import { Packet } from "./Packet";
import s from "./Offers.module.css";

const pages=["Terms","Operations","Downside","Diligence","Packet"] as const;
const today=()=>new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,10);
const revisionLabel=(x:number)=>x?"Revision "+x:"New draft";
async function read(response:Response,site:string){
  const body=await response.json();
  if(!response.ok || body.site!==site)throw new Error(body.error||"Draft unavailable.");
  if(body.data)parseProposal(body.data);
  return body as LoiWorkspace;
}
function alternate(o:Option, structure:Structure){
  const {price:_price,cash:_cash,rent:_rent,structure:_type,...assumptions}=o.base;
  const result=newOption(structure,assumptions);
  result.layout=o.layout;
  result.budgets=[...o.budgets];
  return result;
}

export default function Workspace({deal}:{deal:DealProps}) {
  const site=deal.deal_id;
  const [snapshot,setSnapshot]=useState<LoiWorkspace>();
  const [draft,setDraft]=useState<Proposal>();
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [busy,setBusy]=useState(false);
  const [reviewed,setReviewed]=useState(false);
  const [page,setPage]=useState<typeof pages[number]>("Terms");
  const [next,setNext]=useState<Structure>("combined");
  const request=useRef({body:"",key:""});
  const file=useRef<HTMLInputElement>(null);
  const [unsaved,setEdited]=useState(false);
  const history=!!snapshot?.revision && !snapshot.canEdit && snapshot.history[0]?.revision!==snapshot.revision;
  function display(data:LoiWorkspace){
    setSnapshot(data); setDraft(data.data??fromSite(deal,today()));
    setEdited(false);setReviewed(false);setError("");setNotice("");request.current={body:"",key:""};
  }
  async function load(revision?:number,signal?:AbortSignal){
    if(!signal && unsaved && !window.confirm("Discard unsaved changes and load another revision?"))return;
    setBusy(true);setError("");
    try {
      const url="/api/loi?site="+encodeURIComponent(site)+(revision?"&revision="+revision:"");
      const data=await read(await fetch(url,{signal,cache:"no-store"}),site);
      if(!signal?.aborted){display(data);setPage("Terms");}
    } catch (e){if(!signal?.aborted)setError(e instanceof Error?e.message:"Could not read the proposal.")}
    finally {if(!signal?.aborted)setBusy(false)}
  }
  useEffect(()=>{
    const controller=new AbortController();
    void load(undefined,controller.signal);
    return ()=>controller.abort();
    // One editor per keyed property. A refreshed source must not discard an in-progress edit.
  },[site]);
  useEffect(()=>{
    if(!unsaved)return;
    function warn(e:BeforeUnloadEvent){e.preventDefault();e.returnValue=true}
    window.addEventListener("beforeunload",warn);
    return ()=>window.removeEventListener("beforeunload",warn);
  },[unsaved]);

  if(!draft || !snapshot)return <section className={s.wrap}>
    <h3>Offer &amp; LOI</h3>
    {error?<><p role="alert">{error}</p><button className="paper-btn" onClick={()=>void load()}>Retry</button></>:<p role="status">Checking access and saved revisions…</p>}
  </section>;
  const p=draft,w=snapshot,o=p.options[p.selected], old=w.history.find(h=>h.revision===w.revision);
  const id={site,name:deal.name,address:deal.address};
  const changed=w.selectedCase!==(deal.charging?.selected??null);
  const previous=w.data?.options[p.selected];
  const compare=previous && previous.base.structure===o.base.structure?previous:undefined;
  const differences=compare?changesSince(compare,o):[];
  const cost=(x:Option)=>{const e=evaluate(x.base);return e.ok?dollars(e.result.cpc):"Unknown"};
  const warnings=issues(p,o);
  const caseLabel=(old?.selectedCase??w.selectedCase)||"Unselected screen";
  const revision=revisionLabel(w.revision)+(unsaved?" · unsaved changes":"")+(w.stale?" · evidence changed":"");
  const report=toReport(p,id,revision,"Source "+(old?.sourceRevision??w.sourceRevision)+" · Case "+caseLabel);
  function update(patch:Partial<Proposal>){
    setDraft({...p,...patch});setNotice("");setError("");setEdited(true);
  }
  function change(patch:Partial<Option>){ update({options:p.options.map((v,i)=>i===p.selected?{...v,...patch}:v)}) }
  const props={option:o,proposal:p,update,change};
  async function save(){
    if(!w.canEdit||busy||changed||(w.stale&&!reviewed))return;
    setBusy(true);setError("");setNotice("");
    try{
      const command:LoiSave={site,expectedRevision:w.revision,sourceRevision:w.sourceRevision,data:parseProposal(p)};
      const body=JSON.stringify(command);
      if(request.current.body!==body)request.current={body,key:crypto.randomUUID()};
      const data=await read(await fetch("/api/loi",{method:"POST",headers:{"Content-Type":"application/json",
        "Idempotency-Key":request.current.key},body}),site);
      display(data);setNotice(revisionLabel(data.revision)+" saved. No approval or outreach.");
    }catch(e){setError(e instanceof Error?e.message:"Save failed. Keep this draft open to retry.")}
    finally{setBusy(false)}
  }
  async function restore(f:File){
    try{
      if(f.size>256000)throw new Error("Select a smaller proposal file.");
      const raw=JSON.parse(await f.text());
      const data=readTransfer(raw,site);
      if((unsaved||w.revision) && !window.confirm("Load the file into the editor? Saved history will be preserved."))return;
      setDraft(data);setEdited(true);setReviewed(false);setPage("Terms");setError("");setNotice("Imported locally. Check assumptions against site evidence before saving.");
    }catch(e){setError(e instanceof SyntaxError?"Choose a proposal JSON file.":e instanceof Error?e.message:"Could not read proposal.")}
  }
  function backup(){
    try{
      const data=parseProposal(p);
      const url=URL.createObjectURL(new Blob([JSON.stringify({site,data},null,2)],{type:"application/json"}));
      const a=document.createElement("a");a.href=url;a.download=site+"-r"+w.revision+".loi.json";a.click();setTimeout(()=>URL.revokeObjectURL(url),3000);
    }catch(e){setError(e instanceof Error?e.message:"Invalid proposal.")}
  }
  return <section className={s.wrap} data-testid="loi-workspace" aria-label="Offer and LOI">
    <p className="eyebrow">Internal review · {revision}</p>
    {unsaved&&<p>Save or download your changes before leaving this site.</p>}
    <div className={s.row}>
      <h3>Offer &amp; LOI</h3>
      {!history&&<button type="button" className="primary" disabled={busy||!w.canEdit||changed||(w.stale&&!reviewed)} onClick={save}>Save revision</button>}
    </div>
    {error&&<p role="alert" className={s.alert}>{error}</p>}
    {notice&&<p role="status">{notice}</p>}
    {!w.canEdit&&<p className={s.alert}>{history?"Viewing a prior revision. Return to latest to save.":"Review only. Download a private draft to resume later."}</p>}
    {unsaved&&compare&&differences.length>0&&<div className={s.alert}>
      <b>Since revision {w.revision}</b> · {differences.join(", ")}.
      <p>Plan per charge {cost(compare)} → {cost(o)}. Recheck any recorded authority before proceeding.</p>
    </div>}
    {changed&&<p role="alert" className={s.alert}>The selected case changed. Download your work and refresh the site.</p>}
    {w.stale&&<div className={s.alert}>Site evidence has changed. Review the new inputs and revisit any prior limits.
      {w.canEdit&&<label className={s.inline}><input type="checkbox" className="check" checked={reviewed} onChange={e=>setReviewed(e.target.checked)}/>I reconciled this proposal with the latest sources.</label>}
    </div>}
    <details className="disclosure"><summary className="disclosure">History and private draft files</summary>
      <p>Each alternative uses the charging revision saved with this draft. Site {site} · Current case {w.selectedCase||"No selection"}. Importing a file does not save it. Download unsaved work before leaving this site.</p>
      <div className={s.actions}>
        <button className="paper-btn" type="button" disabled={busy} onClick={backup}>Download draft</button>
        {!history&&<button type="button" className="paper-btn" disabled={busy} onClick={()=>file.current?.click()}>Import draft</button>}
        <input type="file" className="field" hidden ref={file} accept=".json,application/json" onChange={e=>{const f=e.target.files?.[0];e.target.value="";if(f)void restore(f)}}/>
        <button className="text-link" type="button" disabled={busy} onClick={()=>void load()}>Reload latest</button>
      </div>
      {w.history.map(r=><p key={r.revision}><button className="text-link" type="button" disabled={busy||r.revision===w.revision} onClick={()=>void load(r.revision===w.history[0].revision?undefined:r.revision)}>{revisionLabel(r.revision)}</button> · {r.actor} · {r.at.slice(0,10)} · {r.sourceRevision.slice(0,8)}</p>)}
    </details>
    <fieldset className={s.fieldset} disabled={busy}>
      <div className={s.options}>{p.options.map((a,i)=>{
        const plan=evaluate(a.base),worst=evaluate(a.base,a.stress);
        return <button key={i} type="button" className="paper-btn" aria-pressed={i===p.selected}
          onClick={()=>{if(i!==p.selected){if(history)setDraft({...p,selected:i});else update({selected:i})}}}>
          <span>{i+1}. {structures[a.base.structure]}</span>
          <b>{dollars(a.base.price)}{a.base.structure==="area-lease"?"/mo":""}</b>
          <small>Plan {plan.ok?dollars(plan.result.cpc):"—"} · Downside {worst.ok&&Object.keys(a.stress).length?dollars(worst.result.cpc):"—"}</small>
        </button>;
      })}</div>
      {!history&&<div className={s.actions}>
        <select className="secondary" aria-label="Structure to add" value={next} onChange={e=>setNext(e.target.value as Structure)}>
          {Object.entries(structures).map(([k,v])=><option key={k} value={k}>{v}</option>)}
        </select>
        <button type="button" className="paper-btn" disabled={p.options.length>=8} onClick={()=>{
          update({options:[...p.options,alternate(o,next)],selected:p.options.length});setPage("Terms");
        }}>Add option</button>
        {p.options.length>1&&<button type="button" className="text-link" onClick={()=>{if(window.confirm("Remove the selected option from this draft?"))update({options:p.options.filter((_,i)=>i!==p.selected),selected:0})}}>Remove selected</button>}
      </div>}
      <div className={s.actions} role="group" aria-label="Proposal sections">{pages.map(t=>
        <button type="button" className="paper-btn" key={t} aria-pressed={page===t} onClick={()=>setPage(t)}>{t}</button>)}</div>
      <fieldset className={s.fieldset} disabled={history}>
      {page==="Terms"&&<>
        <Commercial {...props}/>
        <details className="disclosure"><summary className="disclosure">Original site price evidence</summary>
          {acquisitionPrice(deal).facts.map((f,i)=><p key={i}>{f.kind} · {dollars(f.value)} · {f.label} · {f.date||"Undated"}</p>)}
          <p>Review scope and date before entering a comparable quote for this option.</p>
        </details></>}
      {page==="Operations"&&<Operating {...props}/>}
      {page==="Downside"&&<Stress {...props}/>}
      {page==="Diligence"&&<Diligence {...props}/>}
      </fieldset>
    </fieldset>
    <div hidden={page!=="Packet"}><Packet key={w.revision} report={report}/></div>
    <Results o={o}/>
    {warnings.length>0&&<Section title="Before proceeding"><ul>{warnings.map(x=><li key={x}>{x}</li>)}</ul></Section>}
    {page==="Downside"&&<><Matrix title="Plan · cost per charge" o={o} e={o.base}/><Matrix title="Joint downside · cost per charge" o={o} e={{...o.base,...o.stress}}/></>}
    <p>Draft only. Gate 3 approval and final authorization are separate. Nothing is sent.</p>
  </section>;
}
