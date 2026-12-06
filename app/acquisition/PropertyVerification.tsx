"use client";
import { useEffect,useRef,useState, type FormEvent } from "react";
import { PlugZap, Warehouse, SquareParking } from "lucide-react";
import UseAssessmentReadings from "./UseAssessmentReadings";
import type { PropertyResearchView } from "@/lib/acquisition/propertyResearch";
import { assessmentUse, assessmentUses, type AssessmentUse } from "@/lib/acquisition/useAssessment";
import type { AcquisitionSite } from "@/lib/acquisition/serverTypes";
import { screeningUseLabels,screeningUses,verificationChecklist,type ScreeningUse } from "@/lib/acquisition/screening";
import { verificationCommand,verificationStates,type VerificationFinding,type VerificationPage,type VerificationRow } from "@/lib/acquisition/verification";
import { displayDate } from "./presentation";

const methods={ "site-inspection":"Site inspection","official-record":"Official record","signed-document":"Signed document","independent-measurement":"Independent measurement" };
function Finding({row}:{row:VerificationRow}) {
  const f=row.finding;
  return <div className="acq-finding"><strong>{row.currentSource ? verificationStates[f.state] : "Earlier source revision · "+verificationStates[f.state]}</strong> · {displayDate(f.asOf)}
    <p>{f.note}</p><p>{f.method && methods[f.method]+" · "}{f.sourceUrl ? <a className="text-link" href={f.sourceUrl} rel="noreferrer" target="_blank">{f.source} ↗</a> : f.source}</p>
    {f.nextSource && <p>Next source · {f.nextSource}</p>}
    {!row.currentSource && <p className="acq-meta">This finding needs a new review for the current premises.</p>}
    <small className="acq-meta">{row.actor} · {displayDate(row.at)} · Revision {row.revision} · {row.scope==="project"?"Project review":"Full-source review"}</small>
  </div>;
}

const useIcons = {charging:PlugZap,service:Warehouse,parking:SquareParking};
export default function PropertyVerification({site,charging,onSaved}:{site:AcquisitionSite;charging:PropertyResearchView["linkedCharging"];onSaved:()=>void}) {
  const labels=[...new Set(site.sources.filter(source=>source.isCurrent && source.recordKind==="lead").flatMap(source=>source.uses))];
  const suggested=[...new Set(labels.flatMap(label=>screeningUses([label])))];
  const [family,setFamily]=useState<AssessmentUse>(suggested[0] ? assessmentUse(suggested[0]) :
    labels.some(label=>/\bparking\b/i.test(label)) ? "parking" : "charging");
  const reported=labels.filter(label=>screeningUses([label]).some(use=>assessmentUse(use)===family) ||
    (family==="parking" && /\bparking\b/i.test(label)));
  const [use,setUse]=useState<ScreeningUse|"">(suggested[0]??"");
  function chooseFamily(next:AssessmentUse) {
    setFamily(next);
    setUse(suggested.find(value=>assessmentUse(value)===next) ?? (next==="parking" ? "" : next));
  }
  function chooseUse(value:ScreeningUse|"") {
    if(value) setFamily(assessmentUse(value));
    setUse(value);
  }
  return <section aria-label="Use assessments">
    <h3>Use assessments</h3>
    <div className="segmented assessment-use-switch" role="group" aria-label="Assessment use">{(Object.keys(assessmentUses) as AssessmentUse[]).map(key=>{
      const Icon=useIcons[key];
      return <button key={key} type="button" className={key===family ? "segmented on" : "segmented"} aria-pressed={key===family}
        onClick={()=>chooseFamily(key)}><Icon size={15} aria-hidden="true"/>{assessmentUses[key]}</button>;
    })}</div>
    <p className="assessment-intent">{reported.length ? "Reported use on this referral · "+reported.join(", ") : "Exploring an additional use · "+assessmentUses[family]}</p>
    <Checklist key={site.id+":"+family+":"+use} site={site} family={family} use={use} charging={charging} chooseUse={chooseUse} onSaved={onSaved}/>
  </section>;
}

function Checklist({site,family,use,charging,chooseUse,onSaved}:{site:AcquisitionSite;family:AssessmentUse;use:ScreeningUse|"";
  charging:PropertyResearchView["linkedCharging"];chooseUse:(use:ScreeningUse|"")=>void;onSaved:()=>void}) {
  const siteId=site.id,siteVersion=site.version;
  const checks=use ? verificationChecklist(use) : [];
  const [criterion,setCriterion]=useState(checks[0]?.id ?? "");
  const selectRef=useRef<HTMLSelectElement>(null);
  const [data,setData]=useState<VerificationPage|null>(null);
  const [epoch,refresh]=useState(0);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [edit,setEdit]=useState(false);
  const [history,setHistory]=useState<{rows:VerificationRow[];nextCursor:string|null}|null>(null);
  const [loadingHistory,setLoadingHistory]=useState(false);
  const historyRequest=useRef<AbortController|null>(null);
  const check=checks.find(c=>c.id===criterion);
  const entries=data?.rows.filter(row=>row.criterion===criterion)??[];
  const own=entries.find(row=>row.scope===data?.ownScope);
  useEffect(()=>{
    if(!use) return;
    const controller=new AbortController();
    setData(null);setError("");
    fetch("/api/acquisition/verification?"+new URLSearchParams({siteId,use}),{cache:"no-store",signal:controller.signal}).then(async res=>{
      if(!res.ok) throw Error("Could not load the verification checklist.");
      const result:VerificationPage=await res.json();
      if(!controller.signal.aborted) setData(result);
    }).catch(err=>{if(!controller.signal.aborted)setError(err.message);});
    return ()=>controller.abort();
  },[siteId,use,siteVersion,epoch]);
  useEffect(()=>()=>historyRequest.current?.abort(),[]);
  function changeCheck(id:string) {
    historyRequest.current?.abort();
    setCriterion(id);setHistory(null);setLoadingHistory(false);setEdit(false);setError("");setNotice("");
  }
  async function loadHistory() {
    historyRequest.current?.abort();
    const controller=new AbortController(); historyRequest.current=controller;
    setLoadingHistory(true);setError("");
    try {
      const query=new URLSearchParams({siteId,use,criterion});
      if(history?.nextCursor)query.set("before",history.nextCursor);
      const res=await fetch("/api/acquisition/verification?"+query,{cache:"no-store",signal:controller.signal});
      if(!res.ok) throw Error("Could not read verification history.");
      const result:VerificationPage=await res.json();
      if(!controller.signal.aborted)setHistory({rows:[...(history?.rows??[]),...result.rows],nextCursor:result.nextCursor});
    } catch(err){if(!controller.signal.aborted)setError(err instanceof Error?err.message:"Could not load history.");}
    finally{if(!controller.signal.aborted)setLoadingHistory(false);}
  }
  return <>
    <UseAssessmentReadings site={site} family={family} findings={data?.rows ?? []} charging={charging} onReview={use ? id=>{
      changeCheck(id);selectRef.current?.focus();
    } : undefined}/>
    <section className="assessment-verification" aria-label="Verification checklist"><h3>Verification checklist</h3>
    <label>Use to verify<select className="secondary" value={use} onChange={e=>chooseUse(e.target.value as ScreeningUse)}>
      <option value="">Choose an intended use</option>{Object.entries(screeningUseLabels).map(([k,v])=><option value={k} key={k}>{v}</option>)}</select></label>
    {use && check && <><label>Property check<select ref={selectRef} className="secondary" value={criterion} onChange={e=>changeCheck(e.target.value)}>{checks.map(c=>{
      const latest=data?.rows.find(r=>r.criterion===c.id && r.currentSource);
      return <option key={c.id} value={c.id}>{c.label}{latest?" · "+verificationStates[latest.finding.state]:""}</option>;
    })}</select></label>
    <p>{check.question}</p><p className="acq-meta">Suggested evidence · {check.nextSource}</p>
    {error && <p role="alert">{error} <button className="text-link" type="button" onClick={()=>refresh(n=>n+1)}>Retry</button></p>}
    {!data && !error && <p role="status">Loading recorded checks…</p>}
    {data && <>{entries.length ? entries.map(row=><Finding key={row.id} row={row}/>) : <p>No reviewer finding recorded for this check.</p>}
      {data.canEdit && !edit && <button type="button" className="paper-btn" onClick={()=>setEdit(true)}>{own?"Revise finding":"Record finding"}</button>}
      {edit && data.canEdit && <ReviewForm key={criterion+":"+(own?.revision??0)} siteId={siteId} siteVersion={data.siteVersion} use={use} criterion={criterion}
        previous={own} suggestedSource={check.nextSource} onCancel={()=>setEdit(false)} onChange={()=>{
          setEdit(false);historyRequest.current?.abort();setHistory(null);setLoadingHistory(false);
          setNotice("Finding saved.");refresh(n=>n+1);onSaved();
        }}/>}
      {entries.length>0 && !history && <button type="button" className="text-link" disabled={loadingHistory} onClick={loadHistory}>Finding history</button>}
      {history && <><h4>Finding history</h4>{history.rows.map(row=><Finding key={row.id} row={row}/>)}{history.nextCursor && <button className="text-link" type="button" disabled={loadingHistory} onClick={loadHistory}>Earlier findings</button>}</>}
    </>}
    {notice && <p role="status">{notice}</p>}</>}</section>
  </>;
}

function ReviewForm({siteId,siteVersion,use,criterion,previous,suggestedSource,onChange,onCancel}:{
  siteId:string;siteVersion:number;use:ScreeningUse;criterion:string;previous?:VerificationRow;suggestedSource:string;onChange:()=>void;onCancel:()=>void
}) {
  const prior=previous?.currentSource ? previous.finding : undefined;
  const [state,setState]=useState<VerificationFinding["state"]>(prior?.state??"open");
  const [busy,setBusy]=useState(false),[error,setError]=useState("");
  const [base,setBase]=useState({siteVersion,revision:previous?.revision??0});
  const [conflict,setConflict]=useState<{siteVersion:number;row?:VerificationRow}|null>(null);
  const receipt=useRef({body:"",key:""});
  const sending=useRef(false);
  async function save(e:FormEvent<HTMLFormElement>) {
    e.preventDefault(); if(sending.current || conflict)return;
    const f=new FormData(e.currentTarget),get=(k:string)=>String(f.get(k)||"").trim();
    const command=verificationCommand.safeParse({siteId,siteVersion:base.siteVersion,use,criterion,expectedRevision:base.revision,
      finding:{state,note:get("note"),asOf:get("asOf"),source:get("source"),sourceUrl:get("link")||null,method:get("method")||null,nextSource:get("next")||null}});
    if(!command.success){setError(command.error.issues[0].message);return;}
    const body=JSON.stringify(command.data);if(receipt.current.body!==body)receipt.current={body,key:crypto.randomUUID()};
    sending.current=true;setBusy(true);setError("");
    try {
      const res=await fetch("/api/acquisition/verification",{method:"POST",headers:{"Content-Type":"application/json","Idempotency-Key":receipt.current.key},body});
      if(res.status===409){
        const latest=await fetch("/api/acquisition/verification?"+new URLSearchParams({siteId,use}),{cache:"no-store"});
        if(!latest.ok)throw Error("This property changed. Your draft is still here, but the current record could not be read.");
        const page:VerificationPage=await latest.json();
        setConflict({siteVersion:page.siteVersion,row:page.rows.find(r=>r.criterion===criterion && r.scope===page.ownScope)});
        return;
      }
      if(!res.ok)throw Error("The finding could not be saved.");
      const saved=await res.json();
      const reread=await fetch("/api/acquisition/verification?"+new URLSearchParams({siteId,use,criterion}),{cache:"no-store"});
      if(!reread.ok)throw Error("The save was received. Retry to verify it.");
      const page:VerificationPage=await reread.json();
      if(!page.rows.some(r=>r.id===saved.id && r.revision===saved.revision))throw Error("The saved revision could not be verified. Reload its history.");
      onChange();
    } catch(err){setError(err instanceof Error?err.message:"Unable to save finding.");}
    finally{sending.current=false;setBusy(false);}
  }
  return <form className="acq-form" onSubmit={save}>
    <label>Finding status<select className="secondary" value={state} onChange={e=>setState(e.target.value as VerificationFinding["state"])}>{Object.entries(verificationStates).map(([key,value])=><option key={key} value={key}>{value}</option>)}</select></label>
    <label>What the evidence establishes<textarea className="field" name="note" required maxLength={2000} defaultValue={prior?.note}/></label>
    <div className="acq-fields"><label>Evidence date<input className="field" name="asOf" type="date" required defaultValue={prior?.asOf??new Date().toISOString().slice(0,10)}/></label>
    <label>Evidence source or reference<input className="field" name="source" required maxLength={300} defaultValue={prior?.source}/></label>
    <label>Evidence link, if available<input className="field" name="link" type="url" maxLength={2000} defaultValue={prior?.sourceUrl??""}/></label>
    {state==="verified" && <label>Independent verification method<select className="secondary" name="method" required defaultValue={prior?.method??""}>
      <option value="">Choose method</option>{Object.entries(methods).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>}</div>
    <label>Next evidence source<input className="field" name="next" required={state!=="verified"} maxLength={300} defaultValue={prior?.nextSource??""} placeholder={suggestedSource}/></label>
    {error && <p role="alert">{error}</p>}
    {conflict && <section className="acq-alert" aria-label="Review intervening change">
      <h4>The record changed while you were editing</h4>
      {conflict.row && <Finding row={conflict.row}/>}
      <p>Review the latest property evidence before saving. Your draft is preserved above.</p>
      <a className="text-link" target="_blank" rel="noreferrer" href={"/acquisition?"+new URLSearchParams({site:siteId,section:"evidence"})}>Open latest property evidence ↗</a>{" · "}
      <button className="text-link" type="button" onClick={()=>{setBase({siteVersion:conflict.siteVersion,revision:conflict.row?.revision??0});setConflict(null);}}>Use latest revision and keep draft</button>
    </section>}
    <div className="acq-tools"><button className="primary" type="submit" disabled={busy || Boolean(conflict)}>Save finding</button><button type="button" className="text-link" disabled={busy} onClick={onCancel}>Cancel</button></div>
  </form>;
}
