"use client";
import { useEffect,useRef,useState, type FormEvent } from "react";
import { PlugZap, Warehouse, SquareParking } from "lucide-react";
import type { DepotDocumentView } from "@/lib/acquisition/depotDocuments";
import { depotCriterionForUse } from "@/lib/acquisition/depotAssessmentPassages";
import UseAssessmentReadings from "./UseAssessmentReadings";
import type { PropertyResearchView } from "@/lib/acquisition/propertyResearch";
import { assessmentUse, assessmentUses, type AssessmentUse } from "@/lib/acquisition/useAssessment";
import type { AcquisitionSite } from "@/lib/acquisition/serverTypes";
import { screeningUseLabels,screeningUses,verificationChecklist,type ScreeningUse } from "@/lib/acquisition/screening";
import { verificationCommand,verificationStates,type VerificationFinding,type VerificationPage,type VerificationRow } from "@/lib/acquisition/verification";
import { displayDate } from "./presentation";
import { DepotFinding, type DepotReviewDraft } from "./DepotFinding";

const methods={ "site-inspection":"Site inspection","official-record":"Official record","signed-document":"Signed document","independent-measurement":"Independent measurement" };
function Finding({row,siteId}:{row:VerificationRow;siteId:string}) {
  if (row.withheld) return <p className="acq-meta">The source for this finding is no longer available to this review.</p>;
  const f=row.finding;
  return <div className="acq-finding"><strong>{row.currentSource ? verificationStates[f.state] : "Earlier source revision · "+verificationStates[f.state]}</strong> · {displayDate(f.asOf)}
    <p>{f.note}</p><p>{f.method && methods[f.method]+" · "}{f.sourceUrl ? <a className="text-link" href={f.sourceUrl} rel="noreferrer" target="_blank">{f.source} ↗</a> : f.source}</p>
    {f.nextSource && !f.depotCitation && <p>Next source · {f.nextSource}</p>}
    <DepotFinding siteId={siteId} finding={f}/>
    {!row.currentSource && <p className="acq-meta">This finding needs a new review for the current premises.</p>}
    <small className="acq-meta">{row.actor} · {displayDate(row.at)} · Revision {row.revision} · {row.scope==="project"?"Project review":"Full-source review"}</small>
  </div>;
}

const useIcons = {charging:PlugZap,service:Warehouse,parking:SquareParking};
export default function PropertyVerification({site,documents,charging,draft,onCloseDraft,onSaved}:{site:AcquisitionSite;documents:DepotDocumentView[];charging:PropertyResearchView["linkedCharging"];draft:DepotReviewDraft|null;onCloseDraft:()=>void;onSaved:(criterion:string)=>void}) {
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
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (draft) heading.current?.focus(); }, [draft]);
  return <section id="property-use-assessments" aria-label="Use assessments">
    <h3 ref={heading} tabIndex={-1}>Use assessments</h3>
    {draft && <p className="depot-review-context"><strong>{draft.title}</strong> · Page {draft.page} · {draft.region === null ? "Marked area" : "Passage " + (draft.region + 1)} <button className="text-link" type="button" onClick={onCloseDraft}>Cancel page review</button></p>}
    <div className="segmented assessment-use-switch" role="group" aria-label="Assessment use">{(Object.keys(assessmentUses) as AssessmentUse[]).map(key=>{
      const Icon=useIcons[key];
      return <button key={key} type="button" className={key===family ? "segmented on" : "segmented"} aria-pressed={key===family}
        onClick={()=>chooseFamily(key)}><Icon size={15} aria-hidden="true"/>{assessmentUses[key]}</button>;
    })}</div>
    <p className="assessment-intent">{reported.length ? "Reported use on this referral · "+reported.join(", ") : "Exploring an additional use · "+assessmentUses[family]}</p>
    <Checklist key={[site.id,family,use,draft?.resultId,draft?.page,draft?.region,draft?.box].join(":")} site={site} documents={documents} family={family} use={use} draft={draft} onCloseDraft={onCloseDraft} charging={charging} chooseUse={chooseUse} onSaved={onSaved}/>
  </section>;
}

function Checklist({site,documents,family,use,charging,chooseUse,onSaved,draft,onCloseDraft}:{site:AcquisitionSite;documents:DepotDocumentView[];family:AssessmentUse;use:ScreeningUse|"";
  draft:DepotReviewDraft|null;onCloseDraft:()=>void;
  charging:PropertyResearchView["linkedCharging"];chooseUse:(use:ScreeningUse|"")=>void;onSaved:(criterion:string)=>void}) {
  const siteId=site.id,siteVersion=site.version;
  const checks=use ? verificationChecklist(use) : [];
  const suggestedCriterion = depotCriterionForUse(draft?.criterion,family);
  const [criterion,setCriterion]=useState(checks.find(c => c.id === suggestedCriterion)?.id ?? checks[0]?.id ?? "");
  const selectRef=useRef<HTMLSelectElement>(null);
  const [data,setData]=useState<VerificationPage|null>(null);
  const [epoch,refresh]=useState(0);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [edit,setEdit]=useState(Boolean(draft));
  const [history,setHistory]=useState<{rows:VerificationRow[];nextCursor:string|null}|null>(null);
  const [loadingHistory,setLoadingHistory]=useState(false);
  const historyRequest=useRef<AbortController|null>(null);
  const check=checks.find(c=>c.id===criterion);
  const entries=data?.rows.filter(row=>row.criterion===criterion)??[];
  const own=entries.find(row=>row.scope===data?.ownScope);
  useEffect(()=>{
    if(!use) return;
    const controller=new AbortController();
    let sequence=0;
    setData(null);setError("");
    async function read() {
      const request=++sequence;
      try {
        const res=await fetch("/api/acquisition/verification?"+new URLSearchParams({siteId,use}),{cache:"no-store",signal:controller.signal});
        if(!res.ok) throw Error("Could not load the verification checklist.");
        const result:VerificationPage=await res.json();
        if(!controller.signal.aborted && request===sequence) {setData(result);setError("");}
      } catch(err) {
        if(!controller.signal.aborted && request===sequence) {setData(null);setError(err instanceof Error?err.message:"The review is unavailable.");}
      }
    }
    const onReturn=()=>{
      if(document.visibilityState!=="visible") return;
      historyRequest.current?.abort();setHistory(null);setLoadingHistory(false);
      void read();
    };
    void read();document.addEventListener("visibilitychange",onReturn);
    return ()=>{controller.abort();document.removeEventListener("visibilitychange",onReturn);};
  },[siteId,use,siteVersion,epoch]);
  useEffect(()=>()=>historyRequest.current?.abort(),[]);
  function changeCheck(id:string) {
    historyRequest.current?.abort();
    setCriterion(id);setHistory(null);setLoadingHistory(false);setEdit(Boolean(draft));setError("");setNotice("");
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
  const readings=<UseAssessmentReadings site={site} documents={documents} family={family} findings={data?.rows ?? []} charging={charging} onReview={use ? id=>{
      changeCheck(id);selectRef.current?.focus();
    } : undefined}/>;
  return <>
    {!draft && readings}
    <section className="assessment-verification" aria-label="Verification checklist"><h3>Verification checklist</h3>
    <label>Use to verify<select aria-label="Use to verify" className="secondary" value={use} onChange={e=>chooseUse(e.target.value as ScreeningUse)}>
      <option value="">Choose an intended use</option>{Object.entries(screeningUseLabels).map(([k,v])=><option value={k} key={k}>{v}</option>)}</select></label>
    {use && check && <><label>Property check<select aria-label="Property check" ref={selectRef} className="secondary" value={criterion} onChange={e=>changeCheck(e.target.value)}>{checks.map(c=>{
      const latest=data?.rows.find(r=>r.criterion===c.id && r.currentSource);
      return <option key={c.id} value={c.id}>{c.label}{latest?" · "+verificationStates[latest.finding.state]:""}</option>;
    })}</select></label>
    <p>{check.question}</p><p className="acq-meta">Suggested evidence · {check.nextSource}</p>
    {error && <p role="alert">{error} <button className="text-link" type="button" onClick={()=>refresh(n=>n+1)}>Retry</button></p>}
    {!data && !error && <p role="status">Loading recorded checks…</p>}
    {data && <>{entries.length ? entries.map(row=><Finding key={row.id} row={row} siteId={siteId}/>) : <p>No reviewer finding recorded for this check.</p>}
      {data.canEdit && !edit && <button type="button" className="paper-btn" onClick={()=>setEdit(true)}>{own?"Revise finding":"Record finding"}</button>}
      {edit && data.canEdit && <ReviewForm key={[criterion,own?.revision??0,own?.withheld??false].join(":")} siteId={siteId} siteVersion={data.siteVersion} use={use} criterion={criterion}
        previous={own} draft={draft} suggestedSource={check.nextSource} onCancel={()=>{setEdit(false);if(draft)onCloseDraft();}} onChange={()=>{
          setEdit(false);historyRequest.current?.abort();setHistory(null);setLoadingHistory(false);
          setNotice("Finding saved.");refresh(n=>n+1);onSaved(check.id);if(draft)onCloseDraft();
        }}/>}
      {entries.length>0 && !history && <button type="button" className="text-link" disabled={loadingHistory} onClick={loadHistory}>Finding history</button>}
      {history && <><h4>Finding history</h4>{history.rows.map(row=><Finding key={row.id} row={row} siteId={siteId}/>)}{history.nextCursor && <button className="text-link" type="button" disabled={loadingHistory} onClick={loadHistory}>Earlier findings</button>}</>}
    </>}
    {notice && <p role="status">{notice}</p>}</>}</section>
    {draft && readings}
  </>;
}

function ReviewForm({siteId,siteVersion,use,criterion,previous,suggestedSource,onChange,onCancel,draft}:{
  draft:DepotReviewDraft|null;
  siteId:string;siteVersion:number;use:ScreeningUse;criterion:string;previous?:VerificationRow;suggestedSource:string;onChange:()=>void;onCancel:()=>void
}) {
  const prior=previous?.currentSource && !previous.withheld ? previous.finding : undefined;
  // Replacing a citation starts a fresh finding. A revision can also retain an earlier accessible citation.
  const citation = draft || prior?.depotCitation;
  const replaced = Boolean(draft && (!prior?.depotCitation || prior.depotCitation.resultId !== draft.resultId ||
    prior.depotCitation.page !== draft.page || prior.depotCitation.region !== draft.region ||
    JSON.stringify(prior.depotCitation.box) !== JSON.stringify(draft.box)));
  const retained = replaced ? undefined : prior;
  const [outcome,setOutcome]=useState<"measured"|"conditional"|"unresolved">(retained?.depotCitation?.outcome ?? "unresolved");
  const [state,setState]=useState<VerificationFinding["state"]>(retained?.state??"open");
  const [method,setMethod]=useState(retained?.method ?? "");
  const [mapParcel,setMapParcel]=useState(Boolean(retained?.officialLocation));
  const [busy,setBusy]=useState(false),[error,setError]=useState("");
  const [base,setBase]=useState({siteVersion,revision:previous?.revision??0});
  const [conflict,setConflict]=useState<{siteVersion:number;row?:VerificationRow}|null>(null);
  const receipt=useRef({body:"",key:""});
  const sending=useRef(false);
  async function save(e:FormEvent<HTMLFormElement>) {
    e.preventDefault(); if(sending.current || conflict)return;
    const f=new FormData(e.currentTarget),get=(k:string)=>String(f.get(k)||"").trim();
    const measured=get("amount");
    const depotCitation=citation && {documentId:citation.documentId,resultId:citation.resultId,page:citation.page,region:citation.region,
      ...(citation.region===null && citation.box ? {box:citation.box} : {}),outcome,
      ...(outcome!=="unresolved" && measured!=="" ? {measurement:{value:Number(measured),unit:get("unit")}} : {}),
      ...(outcome==="conditional" ? {condition:get("condition")} : {})};
    const officialLocation=f.has("parcelAddress") ? {address:get("parcelAddress"),parcel:get("parcelNumber"),
      latitude:Number(get("latitude")),longitude:Number(get("longitude"))} : undefined;
    const command=verificationCommand.safeParse({siteId,siteVersion:base.siteVersion,use,criterion,expectedRevision:base.revision,
      finding:{state,...(officialLocation && {officialLocation}),note:get("note"),asOf:get("asOf"),source:get("source"),sourceUrl:get("link")||null,method:get("method")||null,nextSource:get("next")||null,...(depotCitation ? {depotCitation} : {})}});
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
      if(citation && (res.status===403 || res.status===404)) throw Error("This page is unavailable under its current source revision or access. Cancel this review and choose a current source.");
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
    {citation && <fieldset className="depot-review-fields"><legend>Page-based assessment</legend>
      <p>Page {citation.page} · {citation.region === null ? "Marked area" : "Passage " + (citation.region + 1)}</p>
      <label>Assessment outcome<select aria-label="Assessment outcome" className="secondary" value={outcome} onChange={e=>setOutcome(e.target.value as typeof outcome)}>
        <option value="unresolved">Needs validation</option><option value="conditional">Conditional</option><option value="measured">Measured</option>
      </select></label>
      {outcome !== "unresolved" && <div className="acq-fields"><label>Measurement<input type="number" step="any" min="0" className="field"
        name="amount" required={outcome==="measured"} defaultValue={retained?.depotCitation?.measurement?.value}/></label>
        <label>Unit<input className="field" name="unit" maxLength={40} required={outcome==="measured"}
          placeholder="ft, spaces, kW…" defaultValue={retained?.depotCitation?.measurement?.unit}/></label></div>}
      {outcome === "conditional" && <label>Condition for this use<input className="field" name="condition" required maxLength={300}
        defaultValue={retained?.depotCitation?.condition ?? ""}/></label>}
    </fieldset>}
    <label>Finding status<select aria-label="Finding status" className="secondary" value={state} onChange={e=>setState(e.target.value as VerificationFinding["state"])}>{Object.entries(verificationStates).map(([key,value])=><option key={key} value={key}>{value}</option>)}</select></label>
    <label>What the evidence establishes<textarea className="field" name="note" required maxLength={2000} defaultValue={retained?.note}/></label>
    <div className="acq-fields"><label>Evidence date<input className="field" name="asOf" type="date" required defaultValue={retained?.asOf ?? draft?.date?.slice(0,10) ?? new Date().toISOString().slice(0,10)}/></label>
    <label>Evidence source or reference<input className="field" name="source" required maxLength={300} defaultValue={retained?.source ?? (draft ? ("Flyer · page " + draft.page + (draft.region === null ? " · marked area" : " · passage " + (draft.region+1))) : "")}/></label>
    <label>Evidence link, if available<input className="field" name="link" type="url" maxLength={2000} defaultValue={retained?.sourceUrl??""}/></label>
    {state==="verified" && <label>Independent verification method<select aria-label="Independent verification method" className="secondary" name="method" required value={method} onChange={e=>setMethod(e.target.value as typeof method)}>
      <option value="">Choose method</option>{Object.entries(methods).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>}</div>
    {criterion==="location" && state==="verified" && method==="official-record" && !citation && <fieldset className="depot-review-fields">
      <legend>Official U.S. parcel location</legend>
      <label><input type="checkbox" className="check" checked={mapParcel} onChange={e=>setMapParcel(e.target.checked)}/> Use the official parcel location on the property map</label>
      {mapParcel && <><p>Enter the full civic address and a point inside the assessed parcel. Cite its government record in the evidence link.</p>
        <label>Official street, city, state and ZIP<input className="field" name="parcelAddress" required maxLength={180} defaultValue={retained?.officialLocation?.address}/></label>
        <label>Assessor parcel number<input className="field" name="parcelNumber" required maxLength={60} defaultValue={retained?.officialLocation?.parcel}/></label>
        <div className="acq-fields"><label>Parcel latitude<input className="field" type="number" step="any" min="-90" max="90" name="latitude" required defaultValue={retained?.officialLocation?.latitude}/></label>
          <label>Parcel longitude<input className="field" type="number" step="any" min="-180" max="180" name="longitude" required defaultValue={retained?.officialLocation?.longitude}/></label></div></>}
    </fieldset>}
    <label>{citation?"Next validation":"Next evidence source"}<input className="field" name="next" required={state!=="verified" || Boolean(citation && outcome!=="measured")} maxLength={300} defaultValue={retained?.nextSource??""} placeholder={suggestedSource}/></label>
    {error && <p role="alert">{error}</p>}
    {conflict && <section className="acq-alert" aria-label="Review intervening change">
      <h4>The record changed while you were editing</h4>
      {conflict.row && <Finding row={conflict.row} siteId={siteId}/>}
      <p>Review the latest property evidence before saving. Your draft is preserved above.</p>
      <a className="text-link" target="_blank" rel="noreferrer" href={"/acquisition?"+new URLSearchParams({site:siteId,section:"evidence"})}>Open latest property evidence ↗</a>{" · "}
      <button className="text-link" type="button" onClick={()=>{setBase({siteVersion:conflict.siteVersion,revision:conflict.row?.revision??0});setConflict(null);}}>Use latest revision and keep draft</button>
    </section>}
    <div className="acq-tools"><button className="primary" type="submit" disabled={busy || Boolean(conflict)}>Save finding</button><button type="button" className="text-link" disabled={busy} onClick={onCancel}>Cancel</button></div>
  </form>;
}
