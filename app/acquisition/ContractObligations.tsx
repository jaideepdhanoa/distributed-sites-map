"use client";

import { useRef, useState, type FormEvent } from "react";
import { caseCommand, type CaseRecord } from "@/lib/acquisition/caseReview";
import { obligationCategories, obligationStates, obligationsAt, type ObligationVersion } from "@/lib/acquisition/contractObligations";
import { displayDate } from "./presentation";

type Edit={baseVersion:number;prior:ObligationVersion|null};
type Props={siteId:string;pursuit:CaseRecord;ready:boolean;onChange:()=>void};

export default function ContractObligations({siteId,pursuit,ready,onChange}:Props) {
  const [edit,setEdit]=useState<Edit|null>(null);
  const [busy,setBusy]=useState(false);
  const [feedback,setFeedback]=useState("");
  const receipt=useRef({body:"",key:""});
  const saving=useRef(false);
  const obligations=obligationsAt(pursuit.events,pursuit.version);
  const previous=edit?.prior?.event;
  function begin(prior:ObligationVersion|null) {
    setEdit({baseVersion:pursuit.version,prior});setFeedback("");
  }
  async function save(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!edit || !ready || saving.current) return;
    const form=new FormData(e.currentTarget);
    const field=(k:string)=>String(form.get(k)??"").trim();
    const command=caseCommand.safeParse({action:"record",siteId,caseId:pursuit.id,version:edit.baseVersion,
      event:{kind:"obligation",owner:field("owner"),date:field("date"),evidence:field("evidence"),source:field("source"),nextCheck:field("nextCheck"),
        terms:{originRevision:edit.prior?.origin??null,previousRevision:edit.prior?.revision??null,title:field("title"),category:field("category"),
          state:field("state"),clause:field("clause"),contractVersion:field("contractVersion"),contractSource:field("contractSource"),
          dueOn:field("dueOn")||null,trigger:field("trigger")||null}}});
    if (!command.success) {setFeedback(command.error.issues[0].message);return;}
    const body=JSON.stringify(command.data);
    if (receipt.current.body!==body) receipt.current={body,key:crypto.randomUUID()};
    saving.current=true;setBusy(true);setFeedback("");
    try {
      const response=await fetch("/api/acquisition/cases",{method:"POST",headers:{"content-type":"application/json","idempotency-key":receipt.current.key},body});
      const data=await response.json();
      if (!response.ok) {
        if (response.status===409) {onChange();setEdit(null);}
        throw Error(data.error||"The obligation could not be saved.");
      }
      receipt.current={body:"",key:""};setEdit(null);setFeedback("Obligation recorded.");onChange();
    } catch(error) {setFeedback(error instanceof Error?error.message:"The obligation could not be saved.");}
    finally {saving.current=false;setBusy(false);}
  }
  const today=new Date().toISOString().slice(0,10);
  return <section aria-label="Contract obligations">
    <div className="acq-heading"><h4>Contract obligations</h4>
      <button type="button" className="paper-btn" onClick={()=>begin(null)} disabled={!ready||busy||!!edit}>Add obligation</button></div>
    {obligations.length>0 ? <div className="acq-table-wrap"><table className="acq-table"><caption>Latest clause and accountable owner</caption>
      <thead><tr><th>Obligation</th><th>Deadline or trigger</th><th>Owner</th><th>Documented status</th><th>Review</th></tr></thead>
      <tbody>{obligations.map(o=>{
        const e=o.event,t=e.terms,overdue=t.state==="Open" && t.dueOn && t.dueOn<today;
        return <tr key={o.origin}><th>{t.title}<br/><a className="text-link" href={t.contractSource} target="_blank" rel="noreferrer">{t.contractVersion} · {t.clause}</a></th>
          <td>{t.dueOn?displayDate(t.dueOn):"Condition-based"}{t.trigger && <><br/>{t.trigger}</>}{overdue&&<><br/>Past due date</>}</td>
          <td>{e.owner}</td><td>{t.state} · <a className="text-link" href={e.source} target="_blank" rel="noreferrer">Evidence</a></td>
          <td><button type="button" className="text-link" disabled={!ready||busy||!!edit} onClick={()=>begin(o)}>Update obligation</button></td></tr>;
      })}</tbody></table></div> : <p>No contract obligations recorded for this pursuit.</p>}
    {edit && <form key={edit.prior?.revision??"new"} onSubmit={save}>
      <fieldset disabled={busy||!ready}><legend>{edit.prior?"Update documented obligation":"New contract obligation"}</legend>
        <div className="acq-filters">
          <label>Obligation name<input className="field" name="title" required maxLength={180} defaultValue={previous?.terms.title}/></label>
          <label>Type<select className="secondary" name="category" defaultValue={previous?.terms.category}>{obligationCategories.map(s=><option key={s}>{s}</option>)}</select></label>
          <label>Status in source<select className="secondary" name="state" defaultValue={previous?.terms.state}>{obligationStates.map(s=><option key={s}>{s}</option>)}</select></label>
          <label>Accountable owner<input className="field" name="owner" required maxLength={180} defaultValue={previous?.owner}/></label>
          <label>Due date<input className="field" name="dueOn" type="date" defaultValue={previous?.terms.dueOn??""}/></label>
          <label>Trigger or notice condition<input className="field" name="trigger" maxLength={180} defaultValue={previous?.terms.trigger??""}/></label>
          <label>Agreement or amendment version<input className="field" name="contractVersion" required maxLength={180} defaultValue={previous?.terms.contractVersion}/></label>
          <label>Clause or schedule<input className="field" name="clause" required maxLength={180} defaultValue={previous?.terms.clause}/></label>
          <label>Agreement link<input className="field" name="contractSource" type="url" required maxLength={2000} defaultValue={previous?.terms.contractSource}/></label>
          <label>Evidence date<input className="field" name="date" type="date" required max={today} defaultValue={today}/></label>
          <label>Evidence link for this status<input className="field" name="source" type="url" required maxLength={2000}/></label>
          <label>What the evidence establishes<textarea className="field" name="evidence" required maxLength={4000}/></label>
          <label>Next action<input className="field" name="nextCheck" required maxLength={180}/></label>
        </div>
        <button type="submit" className="paper-btn">Record obligation</button>{" "}
        <button type="button" className="text-link" onClick={()=>setEdit(null)}>Cancel</button>
      </fieldset>
    </form>}
    {feedback && <p role="status">{feedback}</p>}
  </section>;
}
