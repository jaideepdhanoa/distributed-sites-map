"use client";

import { useState, type FormEvent } from "react";
import { capacityUnits, capacityUses, marketKey, type CapacityReport } from "@/lib/acquisition/capacity";
import { displayDate } from "./presentation";

type Requirement = CapacityReport["requirements"][number];
type Allocation = CapacityReport["allocations"][number];
type Evidence = Pick<Requirement,"observedOn" | "owner" | "evidence" | "source">;
type Save = (body: Record<string,unknown>) => Promise<void>;

function dateToday() { return new Date().toISOString().slice(0,10); }

function EvidenceFields({ prior }: { prior?: Evidence }) {
  return <>
    <label>Evidence date<input className="field" type="date" name="observedOn" required max={dateToday()} defaultValue={prior?.observedOn ?? ""}/></label>
    <label>Evidence owner<input className="field" name="owner" required maxLength={180} defaultValue={prior?.owner ?? ""}/></label>
    <label className="acq-wide">Source link<input className="field" type="url" name="source" required pattern="https://.+" maxLength={2000} defaultValue={prior?.source ?? ""}/></label>
    <label className="acq-wide">Evidence and conditions<textarea className="field" name="evidence" rows={3} required maxLength={2000} defaultValue={prior?.evidence ?? ""}/></label>
  </>;
}

function numberOrUnknown(value: FormDataEntryValue | null) {
  return String(value ?? "").trim() === "" ? null : Number(value);
}

function evidenceFields(form: FormData) {
  return {observedOn:form.get("observedOn"), owner:form.get("owner"), source:form.get("source"), evidence:form.get("evidence")};
}

export function requirementLabel(row: Requirement) {
  return [row.market,row.use,row.unit,displayDate(row.needBy)].join(" · ");
}

export function RequirementForm({ prior, markets, busy, save, cancel }: {
  prior?:Requirement; markets:string[]; busy:boolean; save:Save; cancel:()=>void;
}) {
  function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void save({action:"requirement", ...(prior && {requirementId:prior.id}), expectedVersion:prior?.version ?? 0,
      market:prior?.market ?? form.get("market"), use:prior?.use ?? form.get("use"), unit:prior?.unit ?? form.get("unit"), needBy:prior?.needBy ?? form.get("needBy"),
      quantity:numberOrUnknown(form.get("quantity")), status:form.get("status"), ...evidenceFields(form)});
  }
  return <form className="acq-form" onSubmit={submit} aria-label="Market requirement">
    <h3>{prior ? "Revise market requirement" : "New market requirement"}</h3>
    <fieldset className="acq-fields" disabled={busy}>
      <legend>Demand</legend>
      <label>Market<input className="field" name="market" required readOnly={Boolean(prior)} maxLength={120} list="capacity-markets" defaultValue={prior?.market ?? ""}/>
        <datalist id="capacity-markets">{markets.map(m=><option key={m} value={m}/>)}</datalist>
      </label>
      <label>Operating use<select className="secondary" name="use" required disabled={Boolean(prior)} defaultValue={prior?.use ?? ""}>
        <option value="">Choose a use</option>{capacityUses.map(use=><option key={use}>{use}</option>)}
      </select></label>
      <label>Capacity unit<select className="secondary" name="unit" required disabled={Boolean(prior)} defaultValue={prior?.unit ?? ""}>
        <option value="">Choose a unit</option>{capacityUnits.map(unit=><option key={unit}>{unit}</option>)}
      </select></label>
      <label>Required by<input className="field" type="date" name="needBy" required readOnly={Boolean(prior)} defaultValue={prior?.needBy ?? ""}/></label>
      <label>Required quantity<input className="field" type="number" name="quantity" min={0} max={1000000} step={1} placeholder="Unknown" defaultValue={prior?.quantity ?? ""}/></label>
      <label>Requirement status<select className="secondary" name="status" defaultValue={prior?.status ?? "active"}>
        <option value="active">Active</option><option value="withdrawn">Withdrawn</option>
      </select></label>
    </fieldset>
    <fieldset className="acq-fields" disabled={busy}><legend>Supporting evidence</legend><EvidenceFields prior={prior}/></fieldset>
    <div className="acq-tools"><button type="submit" className="primary" disabled={busy}>{busy ? "Saving…" : "Save requirement"}</button>
      <button type="button" className="text-link" onClick={cancel} disabled={busy}>Cancel</button></div>
  </form>;
}

export function AllocationForm({report,initialCaseId,busy,save,cancel}:{
  report:CapacityReport; initialCaseId:string; busy:boolean; save:Save; cancel:()=>void;
}) {
  const [caseId,setCaseId] = useState(initialCaseId);
  const [selectedNeed,setSelectedNeed] = useState("");
  const pursuit = report.pursuits.find(row=>row.caseId===caseId);
  const claims = report.allocations.filter(row=>row.caseId===caseId);
  const needs = report.requirements.filter(row=>pursuit && (
    (row.status==="active" && (pursuit.use==="Combined use" || row.use===pursuit.use) && marketKey(row.market)===marketKey(pursuit.market)) ||
    claims.some(claim=>claim.requirementId===row.id)
  ));
  const selected = needs.find(r=>r.id===selectedNeed) ?? (needs.length===1 ? needs[0] : undefined);
  const prior = selected && claims.find(row=>row.unit===selected.unit && row.use===selected.use);
  return <section className="acq-form" aria-label="Pursuit capacity evidence">
    <h3>Record pursuit capacity</h3>
    <div className="acq-fields">
      <label>Pursuit<select className="secondary" value={caseId} disabled={busy} onChange={e=>{setCaseId(e.target.value);setSelectedNeed("");}}>
        <option value="">Choose a pursuit</option>{report.pursuits.map(p=><option key={p.caseId} value={p.caseId}>{p.market} · {p.siteName} · {p.caseName}</option>)}
      </select></label>
      <label>Market requirement<select className="secondary" value={selected?.id ?? ""} disabled={busy || !needs.length} onChange={e=>setSelectedNeed(e.target.value)}>
        <option value="">Choose a requirement</option>{needs.map(r=><option key={r.id} value={r.id}>{requirementLabel(r)}</option>)}
      </select></label>
    </div>
    {!report.pursuits.length && <p>Create a pursuit in a property’s diligence record before recording its capacity.</p>}
    {pursuit && !needs.length && <p>No active requirement for this pursuit’s market and use appears in this date range.</p>}
    {pursuit && selected ? <AllocationEvidence key={pursuit.caseId+selected.id+(prior?.version ?? 0)} requirement={selected} caseId={pursuit.caseId}
      prior={prior} withdrawalOnly={selected.status==="withdrawn" || marketKey(pursuit.market)!==marketKey(selected.market)} busy={busy} save={save} cancel={cancel}/> : <button type="button" className="text-link" disabled={busy} onClick={cancel}>Cancel</button>}
  </section>;
}

function AllocationEvidence({requirement,caseId,prior,withdrawalOnly,busy,save,cancel}:{
  requirement:Requirement; caseId:string; prior?:Allocation; withdrawalOnly:boolean; busy:boolean; save:Save; cancel:()=>void;
}) {
  const [status,setStatus] = useState<string>(withdrawalOnly ? "withdrawn" : prior?.status ?? "unknown");
  function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void save({action:"allocation", caseId, requirementId:requirement.id, expectedVersion:prior?.version ?? 0,
      role:form.get("role"), status, quantity:numberOrUnknown(form.get("quantity")), readyOn:form.get("readyOn") || null,
      alternativeGroup:String(form.get("alternativeGroup") ?? "").trim() || null,...evidenceFields(form)});
  }
  return <form onSubmit={submit}>
    <fieldset className="acq-fields" disabled={busy}>
      <legend>Capacity toward this requirement</legend>
      <label>Portfolio role<select className="secondary" required name="role" defaultValue={prior?.role ?? ""}>
        <option value="">Choose a role</option><option value="lead">Lead</option><option value="backup">Backup</option>
      </select></label>
      <label>Evidence status<select className="secondary" value={status} disabled={withdrawalOnly} onChange={e=>setStatus(e.target.value)}>
        <option value="unknown">Unknown</option><option value="proposed">Proposed</option><option value="confirmed">Confirmed</option><option value="withdrawn">Withdrawn</option>
      </select></label>
      <label>Available quantity ({requirement.unit})<input className="field" type="number" name="quantity" min={status==="confirmed" ? 1 : 0}
        max={1000000} step={1} required={status==="confirmed"} defaultValue={prior?.quantity ?? ""} placeholder="Unknown"/></label>
      <label>Ready for use on<input className="field" type="date" name="readyOn" defaultValue={prior?.readyOn ?? ""}/></label>
      <label className="acq-wide">Mutually exclusive alternative group (optional)<input className="field" name="alternativeGroup" maxLength={180}
        defaultValue={prior?.alternativeGroup ?? ""} aria-describedby="capacity-alternative-help"/>
        <span id="capacity-alternative-help">Use the same group for options that cannot operate together.</span>
      </label>
    </fieldset>
    <fieldset className="acq-fields" disabled={busy}><legend>Supporting evidence</legend><EvidenceFields prior={prior}/></fieldset>
    <div className="acq-tools"><button type="submit" className="primary" disabled={busy}>{busy ? "Saving…" : "Save capacity evidence"}</button>
      <button type="button" className="text-link" disabled={busy} onClick={cancel}>Cancel</button></div>
  </form>;
}
