import type { SelectionRow } from "@/lib/selection/screen";
import type { VisitRecommendation } from "@/lib/selection/visitRecommendations";
import { useEffect, useState } from "react";
import type { NativeVisit, NativeVisitCommand, VisitChoice, VisitBooking as Booking } from "@/lib/selection/nativeVisit";
import { visitReadiness } from "@/lib/selection/visitShortlist";

export type VisitRegister={visits:Record<string,NativeVisit>;canChoose:boolean;canCoordinate:boolean;row?:SelectionRow|null;recommendation?:VisitRecommendation|null};
const endpoint="/api/actions/field-visits";
export function useVisitRegister(siteId?:string) {
  const [register,setRegister]=useState<VisitRegister|null>(null),[failed,setFailed]=useState(false),[attempt,setAttempt]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    fetch(siteId ? endpoint+"?"+new URLSearchParams({site:siteId}) : endpoint,{cache:"no-store",signal:controller.signal}).then(async response=>{
      if(!response.ok)throw Error();
      const data=await response.json() as VisitRegister;
      if(!data.visits || typeof data.canChoose!=="boolean" || typeof data.canCoordinate!=="boolean")throw Error();
      if(!controller.signal.aborted)setRegister(data);
    }).catch(()=>{if(!controller.signal.aborted)setFailed(true);});
    return ()=>controller.abort();
  },[attempt,siteId]);
  return {register,failed,reload:()=>{setRegister(null);setFailed(false);setAttempt(n=>n+1);},
    updated:(visit:NativeVisit)=>setRegister(current=>current ? {...current,visits:{...current.visits,[visit.siteId]:visit}} : null)};
}

type Props={siteId:string;visit?:NativeVisit;register:VisitRegister;held:boolean;readOnly?:boolean;activityConfirmed?:boolean;updated:(v:NativeVisit)=>void;reload:()=>void};
export function VisitBooking({siteId,visit,register,held,readOnly=false,activityConfirmed=false,updated,reload}:Props) {
  const [edit,setEdit]=useState<{mode:"choice"|"booking";version:number}|null>(null);
  const [message,setMessage]=useState(""),[saving,setSaving]=useState(false),[conflict,setConflict]=useState(false);
  const [retry,setRetry]=useState<{body:string;key:string}|null>(null);
  const start=(mode:"choice"|"booking")=>{setEdit({mode,version:visit?.version ?? 0});setMessage("");setConflict(false);setRetry(null);};
  async function save(event:React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(!edit || saving || conflict)return;
    const data=new FormData(event.currentTarget);
    const value=(name:string)=>String(data.get(name) ?? "").trim();
    const common={siteId,expectedVersion:edit.version};
    const command:NativeVisitCommand=edit.mode==="choice" ? {...common,choice:{decision:value("decision") as VisitChoice["decision"],
      preferredDate:value("preferredDate") || null,note:value("note") || null}} : {...common,booking:{status:value("status") as Booking["status"],
      condition:value("condition"),confirmedDate:value("confirmedDate") || null,sourceRef:value("sourceRef") || null,sourceDate:value("sourceDate") || null}};
    if("booking" in command && command.booking.confirmedDate && command.booking.status!=="Ready to arrange"){
      setMessage("Clear the confirmed date or record booking clearance before saving.");return;
    }
    if("booking" in command && command.booking.sourceDate && !command.booking.sourceRef){
      setMessage("Include the evidence reference for this source date.");return;
    }
    const body=JSON.stringify(command),key=retry?.body===body ? retry.key : crypto.randomUUID();
    setRetry({body,key});setSaving(true);setMessage("");
    try {
      const response=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json","Idempotency-Key":key},body});
      const result=await response.json();
      if(response.status===409){setConflict(true);throw Error((result.error || "The visit record changed.")+" Reload before editing again.");}
      if(!response.ok || result.visit?.siteId!==siteId)throw Error(result.error || "The visit update could not be saved.");
      updated(result.visit);setMessage(edit.mode==="choice" ? "Visit choice saved." : "Booking update saved.");setEdit(null);setRetry(null);
    } catch(error) {setMessage(error instanceof Error ? error.message : "The visit update could not be saved.");}
    finally {setSaving(false);}
  }
  const booking=visit?.booking,choice=visit?.choice;
  return <section className="visit-booking" aria-label="Visit coordination">
    <VisitDates visit={visit} activityConfirmed={activityConfirmed}/>
    {choice?.note && <p><b>Visitor note</b> · {choice.note}</p>}
    {booking && <p><b>Coordinator’s record</b> · {booking.status} · {booking.condition}</p>}
    {booking?.sourceRef && <p><b>Booking evidence</b> · {/^https:\/\//i.test(booking.sourceRef) ?
      <a className="text-link" target="_blank" rel="noreferrer" href={booking.sourceRef}>Open evidence ↗</a> : booking.sourceRef}</p>}
    {booking?.sourceDate && <p><b>Evidence as of</b> · {booking.sourceDate}</p>}
    {(choice || booking) && <p className="visit-attribution">{[choice,booking].map((entry,i)=>entry &&
      <small key={i}>{i===0?"Choice":"Booking"} recorded by {entry.actor} · <time dateTime={entry.updatedAt}>{entry.updatedAt.slice(0,10)}</time> </small>)}</p>}
    {!readOnly && !edit && <div className="visit-buttons">
      {register.canChoose && <button type="button" className="paper-btn" onClick={()=>start("choice")}>Edit visit choice</button>}
      {register.canCoordinate && <button type="button" className="paper-btn" onClick={()=>start("booking")}>Update booking</button>}
    </div>}
    {edit && <form className="visit-edit" aria-label={edit.mode==="choice" ? "Edit visit choice" : "Update booking"} onSubmit={save}>
      <fieldset disabled={saving || conflict}><legend>{edit.mode==="choice" ? "Visit choice" : "Broker coordination"}</legend>
      {edit.mode==="choice" ? <>
        <label>Visit decision<select className="secondary" name="decision" defaultValue={choice?.decision || "To decide"}>
          {["To decide","Visit","Maybe","Pass"].map(s=><option key={s}>{s}</option>)}</select></label>
        <label>Preferred visit date<input className="field" type="date" name="preferredDate" defaultValue={choice?.preferredDate ?? ""}/></label>
        <label>Visit note<textarea className="field" name="note" maxLength={1000} defaultValue={choice?.note ?? ""}/></label>
      </> : <>
        <p>Review the broker thread and current permission before recording clearance.</p>
        <label>Booking status<select className="secondary" name="status" defaultValue={held && booking?.status==="Ready to arrange" ? "On hold" : booking?.status || "Evidence needed first"}>
          {visitReadiness.map(s=><option key={s} disabled={held && s==="Ready to arrange"}>{s}</option>)}</select></label>
        <label>Evidence or booking condition<textarea className="field" name="condition" maxLength={1000} required defaultValue={booking?.condition ?? ""}/></label>
        <label>Broker-confirmed visit date<input className="field" type="date" name="confirmedDate" defaultValue={booking?.confirmedDate ?? ""}/></label>
        <label>Evidence URL or internal reference<input className="field" name="sourceRef" maxLength={1200} placeholder="HTTPS link or Run Log reference" defaultValue={booking?.sourceRef ?? ""}/></label>
        <label>Evidence date<input className="field" type="date" name="sourceDate" defaultValue={booking?.sourceDate ?? ""}/></label>
      </>}
      <div className="visit-buttons"><button className="paper-btn">{saving ? "Saving…" : edit.mode==="choice" ? "Save choice" : "Save booking"}</button>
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
