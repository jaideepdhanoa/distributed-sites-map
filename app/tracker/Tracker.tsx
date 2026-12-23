"use client";

import {useCallback,useEffect,useRef,useState} from "react";
import SiteWorkspaceNav from "@/components/SiteWorkspaceNav";
import type {HistoryEntry,Patch,Row,Save,Snapshot} from "@/lib/tracker/types";
import {makeBackup,parseImport,rebase,titleOf,undo,type Conflict} from "@/lib/tracker/client";
import {labels,monthLabels} from "./viewShared";
import Views from "./Views";

const endpoint="/api/acquisition/tracker";
const tabs={dashboard:"Dashboard",outlook:"Outlook",sites:"Sites",add:"Add site",performance:"Performance",reports:"Reports"};
type Sheet={kind:"archive"}|{kind:"history";row:Row;entries:HistoryEntry[]}|{kind:"import";batch:Save};
type Review={items:Conflict[];reply:(value:boolean)=>void};
const label=(key:string)=>monthLabels[key]||labels[key]||key;
const shown=(value:unknown)=>value===null||value===undefined||value===""?"Blank":String(value);
const fail=(error:unknown)=>error instanceof Error?error.message:"Unable to complete that action.";
function Panel({title,children,close}:{title:string;children:React.ReactNode;close:()=>void}){
  const box=useRef<HTMLDialogElement>(null);
  useEffect(()=>{const el=box.current;el?.showModal();return ()=>el?.close()},[]);
  return <dialog ref={box} className="trk-dialog" aria-label={title} onCancel={e=>{e.preventDefault();close()}}>
    <header><h2>{title}</h2><button className="close" aria-label="Dismiss" onClick={close}>×</button></header>
    {children}
  </dialog>;
}
function BatchSummary({batch}:{batch:Save}){
  const count=(kind:string)=>batch.patches.filter(p=>p.kind===kind).length;
  return <><p>{batch.reason}</p>
    <p><strong>{count("site")} sites · {count("group")} schedules · {count("demand")} demand rows</strong></p>
    <p>Review the records before sharing them with signed-in users. The server checks versions and saves the entire batch together.</p>
    <details className="disclosure"><summary className="disclosure">Inspect rows</summary>
      <ul>{batch.patches.map(p=><li key={p.id}>{String(p.changes.address||p.changes.site||p.id)} · {String(p.changes.market||"")} · {Object.keys(p.changes).length} fields</li>)}</ul>
    </details></>;
}

export default function Tracker(){
  const [snapshot,setSnapshot]=useState<Snapshot|null>(null);
  const [tab,setTab]=useState("dashboard");
  const [alert,setAlert]=useState("");
  const [online,setOnline]=useState(false);
  const [busy,setBusy]=useState(false);
  const [dirty,setDirty]=useState(false);
  const [sheet,setSheet]=useState<Sheet|null>(null);
  const [review,setReview]=useState<Review|null>(null);
  const [saved,setSaved]=useState("");
  const current=useRef<Snapshot|null>(null),ticket=useRef(0),working=useRef(false),draft=useRef(false);
  const decision=useRef<((v:boolean)=>void)|null>(null);
  const retry=useRef<{body:string;key:string}|null>(null);
  const file=useRef<HTMLInputElement>(null);
  const markDirty=useCallback((value:boolean)=>{draft.current=value;setDirty(value)},[]);
  const clear=useCallback(()=>{
    setSheet(null);decision.current?.(false);decision.current=null;setReview(null);
    retry.current=null;markDirty(false);setSaved("");
  },[markDirty]);

  const refresh=useCallback(async(force=false):Promise<Snapshot|null>=>{
    const seq=++ticket.current;
    const prior=current.current;
    try {
      const res=await fetch(endpoint+(prior&&!force?"?since="+prior.revision:""),{cache:"no-store",signal:AbortSignal.timeout(12000)});
      if(seq!==ticket.current)return null;
      if(res.status===401||res.status===403){
        clear();current.current=null;setSnapshot(null);setOnline(false);
        setAlert(res.status===401?"Sign in again to use the site tracker.":"The tracker is not enabled for this account.");return null;
      }
      if(!res.ok)throw Error("The tracker is temporarily unavailable.");
      const data=await res.json();
      if(seq!==ticket.current)return null;
      if(data.unchanged&&(data.role!==prior?.role||data.canLink!==prior?.canLink||data.readOnly!==prior?.readOnly))return refresh(true);
      const snap:Snapshot=data.unchanged?prior:data;
      if(!snap||!Array.isArray(snap.rows))throw Error("The tracker returned an incomplete update.");
      if(prior&&(prior.role!==snap.role||prior.canLink!==snap.canLink))clear();
      current.current=snap;setSnapshot(snap);setOnline(true);
      if(!prior)setAlert("");
      return snap;
    }catch{
      if(seq===ticket.current){setOnline(false);if(!prior)setAlert("Could not load the tracker. Reconnecting…")}
      return null;
    }
  },[clear]);
  useEffect(()=>{
    let polling=false,active=true;
    const poll=async()=>{
      if(working.current||polling||document.hidden||!active)return;
      polling=true;
      try{await refresh()}finally{polling=false}
    };
    const leave=(e:BeforeUnloadEvent)=>{if(draft.current||working.current){e.preventDefault();e.returnValue=true}};
    const offline=()=>setOnline(false);
    void poll();
    const timer=setInterval(poll,3000);
    window.addEventListener("beforeunload",leave);window.addEventListener("focus",poll);
    window.addEventListener("online",poll);window.addEventListener("offline",offline);
    document.addEventListener("visibilitychange",poll);
    return ()=>{active=false;ticket.current++;clearInterval(timer);
      window.removeEventListener("beforeunload",leave);window.removeEventListener("focus",poll);
      window.removeEventListener("online",poll);window.removeEventListener("offline",offline);
      document.removeEventListener("visibilitychange",poll)};
  },[refresh]);

  function navigate(next:string){
    if(next===tab||working.current)return;
    if(draft.current&&!window.confirm("Discard the unsaved changes and switch tabs?"))return;
    markDirty(false);setTab(next);setAlert("");
  }

  async function save(patches:Patch[],reason?:string,importHash?:string):Promise<boolean>{
    if(working.current||!patches.length)return false;
    working.current=true;ticket.current++;setBusy(true);setAlert("");setSaved("");
    try{
      let pending=patches;
      for(;;){
        const body=JSON.stringify({patches:pending,reason,importHash});
        const key=retry.current?.body===body?retry.current.key:crypto.randomUUID();
        retry.current={body,key};
        const res=await fetch(endpoint,{method:"POST",body,headers:{"Content-Type":"application/json","Idempotency-Key":key},signal:AbortSignal.timeout(30000)});
        const result=await res.json();
        if(res.status===409&&!importHash){
          const next=await refresh(true);
          if(next&&!next.readOnly&&next.role!=="viewer"){
            const state=rebase(pending,next);
            if(state.conflicts.length){
              const apply=await new Promise<boolean>(reply=>{decision.current=reply;setReview({items:state.conflicts,reply})});
              if(!apply)return false;
              pending=state.next;retry.current=null;continue;
            }
          }
        }
        if(!res.ok){
          if(res.status===401||res.status===403)await refresh(true);
          setAlert(result.error||"Save failed. Your changes have not been applied.");return false;
        }
        const next=await refresh(true);
        if(!next||next.revision<result.revision){
          setAlert("The server accepted this save. Reconnect to check it before editing again.");return false;
        }
        retry.current=null;
        setSaved(result.alreadyImported?"Already imported":"Saved");
        return true;
      }
    }catch{setOnline(false);setAlert("Save not confirmed. Keep this page open and retry when connected.");return false}
    finally{working.current=false;setBusy(false)}
  }
  async function history(row:Row){
    setAlert("");const scope=current.current;
    try{
      const res=await fetch(endpoint+"?history="+encodeURIComponent(row.id),{cache:"no-store",signal:AbortSignal.timeout(12000)});
      const data=await res.json();
      if(!res.ok)throw Error(data.error||"Could not load history.");
      if(current.current?.role===scope?.role&&current.current?.canLink===scope?.canLink)setSheet({kind:"history",row,entries:data.entries});
    }catch(error){setAlert(fail(error))}
  }
  async function backup(){
    try{
      const next=await refresh(true);
      if(!next)throw Error("Reconnect to get a current backup.");
      const backup=await makeBackup(next);
      const url=URL.createObjectURL(new Blob([JSON.stringify(backup)],{type:"application/json"}));
      const a=document.createElement("a");a.href=url;a.download="tracker-backup-r"+next.revision+".json";a.click();
      setTimeout(()=>URL.revokeObjectURL(url),5000);
    }catch(error){setAlert(fail(error))}
  }
  async function preview(f?:File){
    if(!f||!current.current)return;
    setAlert("");
    try{
      if(f.size>4*1024*1024)throw Error("Choose a smaller import file.");
      const batch=await parseImport(await f.text(),current.current);
      if(new TextEncoder().encode(JSON.stringify(batch)).byteLength>2*1024*1024)throw Error("The batch exceeds 2 MiB. Review a smaller batch.");
      if(current.current?.role==="admin")setSheet({kind:"import",batch});
    }catch(error){setAlert(fail(error))}
  }
  const locked=!snapshot||snapshot.readOnly||snapshot.role==="viewer";
  const admin=snapshot?.role==="admin";
  const archive=snapshot?.rows.filter(r=>r.fields.archived)??[];
  const close=()=>{if(!working.current)setSheet(null)};
  const decide=(v:boolean)=>{decision.current=null;setReview(null);review?.reply(v)};
  async function submit(patches:Patch[],reason?:string,hash?:string){
    if(await save(patches,reason,hash))setSheet(null);
  }
  return <main className="trk-shell">
    <div className="trk-wrap">
      <div className="trk-bar">
        <SiteWorkspaceNav current="tracker" both/>
        {snapshot&&<div className="trk-tools">
          <span className="trk-status" role="status" data-online={online}>
            {busy?"Saving…":!online?"Offline · reconnecting":dirty?"Unsaved changes":(saved||"Live")} · {locked?"Read only":admin?"Admin":"Editor"}
          </span>
          {admin&&<>
            <button className="paper-btn" onClick={backup} disabled={busy||dirty}>Backup</button>
            <button className="paper-btn" disabled={busy||dirty||locked} onClick={()=>file.current?.click()}>Import</button>
            <input hidden type="file" accept=".json" ref={file} onChange={e=>{void preview(e.target.files?.[0]);e.target.value=""}}/>
            {archive.length>0&&<button className="paper-btn" disabled={busy||dirty} onClick={()=>setSheet({kind:"archive"})}>Archive ({archive.length})</button>}
          </>}
        </div>}
      </div>
      <h1>Site Acquisition Tracker</h1>
      {!snapshot&&!alert&&<p role="status">Loading the shared tracker…</p>}
      {alert&&<div className="trk-warning" role="alert">{alert} {!snapshot&&<a className="text-link" href="/login?return=tracker">Sign in</a>}</div>}
      {snapshot&&<>
        <nav className="trk-tabs" aria-label="Tracker sections">
          {Object.entries(tabs).filter(([key])=>key!=="add"||!locked).map(([key,title])=>
            <button className="text-link" key={key} onClick={()=>navigate(key)} aria-current={tab===key?"page":undefined}>{title}</button>)}
        </nav>
        {!snapshot.rows.length&&<p className="trk-warning">No records yet. {admin?"Import a reviewed batch or add a site to begin.":"An administrator can import the starting data."}</p>}
        <Views {...{tab,snapshot,save,navigate,history,markDirty}} key={snapshot.role+String(snapshot.canLink)}/>
        <footer>Shared planning figures · Revision {snapshot.revision} · Confirmed capacity is reviewed separately in Site acquisition.</footer>
      </>}
      {sheet&&snapshot&&<Panel title={sheet.kind==="archive"?"Archived records":sheet.kind==="history"?titleOf(sheet.row):"Review import"} close={close}>
        {alert&&<div className="trk-warning" role="alert">{alert}</div>}
        {sheet.kind==="archive"&&archive.map(row=><section key={row.id}><strong>{titleOf(row)}</strong>
          <button className="paper-btn" disabled={busy||locked} onClick={()=>submit([{id:row.id,kind:row.kind,changes:{archived:false},expected:{archived:row.versions.archived}}],"Restore archived record")}>Restore</button></section>)}
        {sheet.kind==="import"&&<><BatchSummary batch={sheet.batch}/>
          <button className="primary" disabled={busy||locked} onClick={()=>submit(sheet.batch.patches,sheet.batch.reason,sheet.batch.importHash)}>{busy?"Importing…":"Confirm import"}</button></>}
        {sheet.kind==="history"&&<>
          <p>Recent changes · {sheet.entries.length} revisions</p>
          {sheet.entries.map(event=><article key={event.revision}>
            <strong>{event.actor} · {new Date(event.at).toLocaleString()}</strong>
            {event.reason&&<p>{event.reason}</p>}
            {Object.entries(event.after).map(([k,v])=><p key={k}>{label(k)} · {shown(event.before[k])} → <b>{shown(v)}</b></p>)}
            {admin&&Object.keys(event.before).length>0&&<button className="paper-btn" disabled={busy||locked||dirty} onClick={()=>{
              if(window.confirm("Reverse these fields? The correction will be recorded in history."))void submit([undo(sheet.row,event)],"Reverse revision "+event.revision);
            }}>Undo this change</button>}
          </article>)}
        </>}
      </Panel>}
      {review&&<Panel title="Another person edited the same fields" close={()=>decide(false)}>
        <p>Review the saved values before replacing them with your draft.</p>
        {review.items.map((item,i)=><article key={i}><strong>{item.label} · {label(item.field)}</strong>
          <p>Shared value · {shown(item.theirs)}</p><p>Your draft · {shown(item.mine)}</p></article>)}
        <div className="trk-tools"><button className="paper-btn" onClick={()=>decide(false)}>Keep editing</button>
          <button className="primary" onClick={()=>decide(true)}>Save my values</button></div>
      </Panel>}
    </div>
  </main>;
}
