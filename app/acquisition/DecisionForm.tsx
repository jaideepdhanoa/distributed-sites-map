"use client";
import { useRef, useState, type FormEvent } from "react";
import type { AcquisitionSite } from "@/lib/acquisition/serverTypes";
import { decisions, type Mutate } from "./presentation";

export default function DecisionForm({site,mutate,onSaved}:{site:AcquisitionSite;mutate:Mutate;onSaved:()=>void}) {
  const [outcome,setOutcome] = useState<keyof typeof decisions | "">("");
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const request = useRef({signature:"", key:""});
  const sending = useRef(false);
  async function submit(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (sending.current || !outcome) return;
    const data = new FormData(e.currentTarget);
    const field = (k:string) => String(data.get(k)||"").trim();
    const reason = field("reason"), owner = field("owner"), nextStep = field("nextStep"), dueDate = field("dueDate");
    if (!reason) { setError("Explain what supports this decision."); return; }
    const payload = {siteId:site.id, expectedVersion:site.version, decision:outcome, reason, ...(owner && {owner}), ...(nextStep && {nextStep}), ...(dueDate && {dueDate})};
    const signature = JSON.stringify(payload);
    if (request.current.signature !== signature) request.current = {signature,key:crypto.randomUUID()};
    setBusy(true); sending.current = true; setError("");
    try { await mutate("decision",payload,request.current.key); onSaved(); }
    catch(err) { setError(err instanceof Error ? err.message : "Unable to record the decision."); }
    finally { setBusy(false); sending.current = false; }
  }
  return <form className="acq-form" onSubmit={submit}><h3>Record first-pass decision</h3>
    <label>Outcome<select className="secondary" required value={outcome} onChange={e=>setOutcome(e.target.value as keyof typeof decisions)}>
      <option value="">Choose outcome</option>{Object.entries(decisions).map(([v,name])=><option key={v} value={v}>{name}</option>)}
    </select></label>
    <label>Reason<textarea className="field" name="reason" rows={3} required maxLength={1800} /></label>
    {outcome && outcome!=="pass" && <div className="acq-fields">
      <label>Owner<input className="field" name="owner" maxLength={120} defaultValue={site.owner || ""} required /></label>
      <label>Due date<input className="field" name="dueDate" type="date" defaultValue={site.dueDate || ""} required /></label>
      <label className="acq-wide">Next step<input className="field" name="nextStep" maxLength={1000} defaultValue={site.nextStep || ""} required /></label>
    </div>}
    {error && <p role="alert" className="acq-alert">{error}</p>}
    <div><button className="primary" type="submit" disabled={busy}>{busy ? "Saving…" : "Save decision"}</button></div>
  </form>;
}
