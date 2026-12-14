import type { SelectionRow } from "@/lib/selection/screen";
import type { VisitRecommendation } from "@/lib/selection/visitRecommendations";
import { useEffect, useRef, useState } from "react";
import type { NativeVisit, NativeVisitCommand, VisitChoice, VisitBooking as Booking } from "@/lib/selection/nativeVisit";
import { isActiveChargingVisit, visitReadiness } from "@/lib/selection/visitShortlist";
import { readVisitEvidence, SavedVisitEvidence, VisitEvidenceFields } from "./VisitEvidence";

export type VisitRegister={visits:Record<string,NativeVisit>;canChoose:boolean;canCoordinate:boolean;row?:SelectionRow|null;recommendation?:VisitRecommendation|null};
const endpoint="/api/actions/field-visits";
async function loadRegister(siteId?:string,signal?:AbortSignal) {
  const response=await fetch(siteId ? endpoint+"?"+new URLSearchParams({site:siteId}) : endpoint,{cache:"no-store",signal});
  if (!response.ok) throw Error("Visit records are unavailable.");
  const data=await response.json() as VisitRegister;
  if (!data.visits || typeof data.canChoose!=="boolean" || typeof data.canCoordinate!=="boolean") throw Error("Visit records are incomplete.");
  return data;
}
export function useVisitRegister(siteId?:string) {
  const [register,setRegister]=useState<VisitRegister|null>(null),[failed,setFailed]=useState(false),[attempt,setAttempt]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    loadRegister(siteId,controller.signal).then(data=>{
      if(!controller.signal.aborted)setRegister(data);
    }).catch(()=>{if(!controller.signal.aborted)setFailed(true);});
    return ()=>controller.abort();
  },[attempt,siteId]);
  return {register,failed,reload:()=>{setRegister(null);setFailed(false);setAttempt(n=>n+1);},
    readBack:async (version:number,scopeKey:string)=>{
      if (!siteId) return false;
      const fresh=await loadRegister(siteId).catch(()=>null);
      const saved=fresh?.visits[siteId];
      if (fresh?.row?.id!==siteId || fresh.recommendation?.siteId!==siteId ||
          saved?.version!==version || saved.evidence?.version!==version || saved.evidence.scopeKey!==scopeKey) return false;
      setRegister(fresh);
      return true;
    },
    updated:(visit:NativeVisit)=>setRegister(current=>current ? {...current,visits:{...current.visits,[visit.siteId]:visit}} : null)};
}

type Mode="choice"|"booking"|"evidence";
const formNames={choice:"Edit visit choice",booking:"Update booking",evidence:"Visit evidence"};
const legends={choice:"Visit choice",booking:"Broker coordination",evidence:"Review the proposed layout"};
const submitLabels={choice:"Save choice",booking:"Save booking",evidence:"Save evidence"};
type Props={siteId:string;visit?:NativeVisit;register:VisitRegister;held:boolean;readOnly?:boolean;activityConfirmed?:boolean;updated:(v:NativeVisit)=>void;reload:()=>void;readBack:ReturnType<typeof useVisitRegister>["readBack"]};
export function VisitBooking({siteId,visit,register,held,readOnly=false,activityConfirmed=false,updated,reload,readBack}:Props) {
  const [edit,setEdit]=useState<{mode:Mode;version:number}|null>(null);
  const [message,setMessage]=useState(""),[saving,setSaving]=useState(false),[conflict,setConflict]=useState(false);
  const receipt=useRef({body:"",key:""}),locked=useRef(false);
  const start=(mode:Mode)=>{setEdit({mode,version:visit?.version ?? 0});setMessage("");setConflict(false);receipt.current={body:"",key:""};};
  const review=!readOnly && register.canCoordinate && register.row?.id===siteId && isActiveChargingVisit(register.row) &&
    register.recommendation?.siteId===siteId && register.recommendation.alternatives.some(a=>a.screen?.scopeKey) ? register.recommendation : null;
  async function save(event:React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(!edit || readOnly || locked.current || conflict)return;
    const data=new FormData(event.currentTarget);
    const value=(name:string)=>String(data.get(name) ?? "").trim();
    const common={siteId,expectedVersion:edit.version};
    let command:NativeVisitCommand;
    if(edit.mode==="evidence"){
      if(!review)return;
      const result=readVisitEvidence(data);
      if(!result.success){setMessage(result.error.issues[0].message);return;}
      command={...common,evidence:result.data};
    } else command=edit.mode==="choice" ? {...common,choice:{decision:value("decision") as VisitChoice["decision"],
      preferredDate:value("preferredDate") || null,note:value("note") || null}} : {...common,booking:{status:value("status") as Booking["status"],
      condition:value("condition"),confirmedDate:value("confirmedDate") || null,sourceRef:value("sourceRef") || null,sourceDate:value("sourceDate") || null}};
    if("booking" in command && command.booking.confirmedDate && command.booking.status!=="Ready to arrange"){
      setMessage("Clear the confirmed date or record booking clearance before saving.");return;
    }
    if("booking" in command && command.booking.sourceDate && !command.booking.sourceRef){
      setMessage("Include the evidence reference for this source date.");return;
    }
    const body=JSON.stringify(command),key=receipt.current.body===body ? receipt.current.key : crypto.randomUUID();
    receipt.current={body,key};locked.current=true;setSaving(true);setMessage("");
    try {
      const response=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json","Idempotency-Key":key},body});
      const result=await response.json();
      if(response.status===409){setConflict(true);throw Error((result.error || "The visit record changed.")+" Reload before editing again.");}
      if(!response.ok || result.visit?.siteId!==siteId)throw Error(result.error || "The visit update could not be saved.");
      if ("evidence" in command) {
        // A new review can switch the selected alternative and change booking eligibility.
        if (!(await readBack(edit.version+1,command.evidence.scopeKey))) {
          setConflict(true);
          throw Error("The saved assessment could not be confirmed. Reload to check the latest record.");
        }
        setMessage("Visit evidence saved.");
      } else {
        updated(result.visit);setMessage(edit.mode==="choice" ? "Visit choice saved." : "Booking update saved.");
      }
      setEdit(null);
    } catch(error) {setMessage(error instanceof Error ? error.message : "The visit update could not be saved.");}
    finally {locked.current=false;setSaving(false);}
  }
  const booking=visit?.booking,choice=visit?.choice;
  return <section className="visit-booking" aria-label="Visit coordination">
    <VisitDates visit={visit} activityConfirmed={activityConfirmed}/>
    {visit?.evidence && <SavedVisitEvidence evidence={visit.evidence} recommendation={register.recommendation}/>}
    {choice?.note && <p><b>Visitor note</b> · {choice.note}</p>}
    {booking && <p><b>Coordinator’s record</b> · {booking.status} · {booking.condition}</p>}
    {booking?.sourceRef && <p><b>Booking evidence</b> · {/^https:\/\//i.test(booking.sourceRef) ?
      <a className="text-link" target="_blank" rel="noreferrer" href={booking.sourceRef}>Open evidence ↗</a> : booking.sourceRef}</p>}
    {booking?.sourceDate && <p><b>Evidence as of</b> · {booking.sourceDate}</p>}
    {(choice || booking) && <p className="visit-attribution">{[choice,booking].map((entry,i)=>entry &&
      <small key={i}>{i===0?"Choice":"Booking"} recorded by {entry.actor} · <time dateTime={entry.updatedAt}>{entry.updatedAt.slice(0,10)}</time> </small>)}</p>}
    {!readOnly && !edit && <div className="visit-buttons">
      {review && <button type="button" className="paper-btn" onClick={()=>start("evidence")}>{visit?.evidence ? "Update visit evidence" : "Record visit evidence"}</button>}
      {register.canChoose && <button type="button" className="paper-btn" onClick={()=>start("choice")}>Edit visit choice</button>}
      {register.canCoordinate && <button type="button" className="paper-btn" onClick={()=>start("booking")}>Update booking</button>}
    </div>}
    {edit && !readOnly && <form className="visit-edit" aria-label={formNames[edit.mode]} onSubmit={save}>
      <fieldset disabled={saving || conflict}><legend>{legends[edit.mode]}</legend>
      {edit.mode==="evidence" ? review && <VisitEvidenceFields recommendation={review} previous={visit?.evidence}/> : edit.mode==="choice" ? <>
        <label>Visit decision<select className="secondary" name="decision" defaultValue={choice?.decision || "To decide"}>
          {["To decide","Visit","Maybe","Pass"].map(s=><option key={s}>{s}</option>)}</select></label>
        <label>Preferred visit date<input className="field" type="date" name="preferredDate" defaultValue={choice?.preferredDate ?? ""}/></label>
        <label>Visit note<textarea className="field" name="note" maxLength={1000} defaultValue={choice?.note ?? ""}/></label>
      </> : <>
        <p>Review the broker thread and current permission before recording clearance.</p>
        <label>Booking status<select className="secondary" name="status" defaultValue={held && booking?.status==="Ready to arrange" ? "On hold" : booking?.status || "Evidence needed first"}>
          {visitReadiness.map(s=><option key={s} value={s} disabled={held && s==="Ready to arrange"}>{s}</option>)}</select></label>
        <label>Evidence or booking condition<textarea className="field" name="condition" maxLength={1000} required defaultValue={booking?.condition ?? ""}/></label>
        <label>Broker-confirmed visit date<input className="field" type="date" name="confirmedDate" defaultValue={booking?.confirmedDate ?? ""}/></label>
        <label>Evidence URL or internal reference<input className="field" name="sourceRef" maxLength={1200} placeholder="HTTPS link or Run Log reference" defaultValue={booking?.sourceRef ?? ""}/></label>
        <label>Evidence date<input className="field" type="date" name="sourceDate" defaultValue={booking?.sourceDate ?? ""}/></label>
      </>}
      <div className="visit-buttons"><button className="paper-btn">{saving ? "Saving…" : submitLabels[edit.mode]}</button>
        <button type="button" className="text-link" onClick={()=>{setEdit(null);setMessage("");}}>Cancel</button></div></fieldset>
    </form>}
    {message && <p role="status">{message} {conflict && <button type="button" className="text-link" onClick={reload}>Reload visit record</button>}</p>}
  </section>;
}

export function VisitDates({visit, activityConfirmed=false}:{visit?:NativeVisit; activityConfirmed?:boolean}) {
  const registered = visit?.booking?.confirmedDate || "";
  return (
    <dl className="visit-metrics">
      <div><dt>Visitor choice</dt><dd>{visit?.choice?.decision || "To decide"}</dd></div>
      <div><dt>Preferred date</dt><dd>{visit?.choice?.preferredDate || "Not requested"}</dd></div>
      <div><dt>{activityConfirmed && !registered ? "Fieldwork register" : "Broker-confirmed date"}</dt><dd>{registered || (activityConfirmed ? "Register not yet updated" : "Unconfirmed")}</dd></div>
    </dl>
  );
}
