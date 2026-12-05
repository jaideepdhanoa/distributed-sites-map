"use client";

import Link from "next/link";

import ContractObligations from "./ContractObligations";
import ApprovalHandoff from "./ApprovalHandoff";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { monthlyCosts, routes, tourCategories, tourResult, uses, type CaseEvent, type CaseRecord } from "@/lib/acquisition/caseReview";

import EmployeeParking from "./EmployeeParking";
import type { ParkingPolicy } from "@/lib/acquisition/employeeParking";

const kinds = { demand: "Capacity need", tour: "Site tour", economics: "Monthly economics", review: "External review evidence", delivery: "Delivery handoff" };
type Kind = keyof typeof kinds;
type Field = { name: string; label: string; type?: "number" | "date" | "url"; options?: readonly string[]; optional?: boolean; min?: number; max?: number; step?: string };
const fields: Record<Kind, Field[]> = {
  demand: [
    { name: "marketNeed", label: "Market requirement" }, { name: "needBy", label: "Required by", type: "date" },
    { name: "unit", label: "Capacity unit", options: ["charging ports", "service bays", "parking spaces", "vehicles"] }, { name: "quantity", label: "Quantity", type: "number", min: 1 },
  ],
  tour: [...tourCategories.map(name => ({ name, label: name.charAt(0).toUpperCase()+name.slice(1)+" (1–5)", type: "number" as const, min: 1, max: 5, optional: true })),
    {name: "rubric", label: "Optional approved weights (%) in the order above, separated by commas", optional: true}],
  economics: [{ name: "currency", label: "Currency (3-letter code)" },
    ...[["rent","Real estate"], ["infrastructure","Infrastructure fee"], ["maintenance","Charger maintenance"], ["additional","Taxes, insurance, CAM and other"]].map(([name,label]) => ({name,label:label+" per month",type:"number" as const,min:0,step:"any"})),
    {name:"stalls",label:"Stalls covered",type:"number",min:1}],
  review: [{name:"route",label:"Review",options:["Partner initial review","Partner feasibility","Internal investment review","LOI review","Contract review"]},
    {name:"outcome",label:"Recorded outcome",options:["Submitted","Conditions outstanding","Approved in source","Declined in source"]},{name:"authority",label:"Decision authority in source"}],
  delivery: [{name:"status",label:"Documented state",options:["Agreement executed","Package submitted","Returned for evidence","Accepted in writing"]},{name:"receiver",label:"Receiving team or signatory"}],
};

function FieldInput({ field }: { field: Field }) {
  return <label style={{ display:"grid", gap:4 }}>{field.label}
    {field.options ? <select name={field.name} className="secondary" required={!field.optional}>{field.options.map(value => <option key={value}>{value}</option>)}</select> :
    <input className="field" name={field.name} type={field.type || "text"} required={!field.optional} min={field.min} max={field.max} step={field.step} maxLength={field.type ? undefined : 180} />}
  </label>;
}

function details(event: CaseEvent) {
  switch (event.kind) {
    case "obligation": return [event.terms.title,event.terms.state,event.terms.dueOn,event.terms.trigger].filter(Boolean).join(" · ");
    case "parking": return event.record.type === "comparison" ? "Market comparable · "+event.record.catchment+" · "+event.record.depot : event.record.type === "offer" ? "Parking offer · "+event.record.depot : "Demand window · "+event.record.reference+" · "+event.record.depot;
    case "demand": return event.marketNeed + " · " + event.quantity + " " + event.unit + " by " + event.needBy;
    case "review": return event.route + " · " + event.outcome + " · " + event.authority;
    case "delivery": return event.status + " · " + event.receiver;
    case "economics": {
      const costs = monthlyCosts(event);
      return event.currency + " " + costs.total.toLocaleString() + "/month · " + costs.perStall.toLocaleString(undefined,{maximumFractionDigits:2}) + " per stall/month";
    }
    case "tour": {
      const result = tourResult(event);
      const categories = tourCategories.filter(key => event[key] !== null).map(key => key + " " + event[key]).join(", ");
      return [categories || "No categories scored", result.score === null ? "" : result.score.toFixed(2) + "/5 on " + result.coverage + "% of rubric weight"].filter(Boolean).join(" · ");
    }
  }
}

export default function AcquisitionCaseReview({ opportunityId, editable }: { opportunityId: string; editable: boolean }) {
  return editable ? <ReviewEditor key={opportunityId} siteId={opportunityId} /> : <p>Detailed acquisition cases require reviewer access.</p>;
}

function ReviewEditor({siteId}:{siteId:string}) {
  const [cases,setCases]=useState<CaseRecord[]>([]);
  const [parkingPolicy,setParkingPolicy]=useState<ParkingPolicy|null>(null);
  const [selected,setSelected]=useState("");
  const [kind,setKind]=useState<Kind>("demand");
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState("");
  const [epoch,refresh]=useState(0);
  const [ready,setReady]=useState(false);
  const receipt=useRef({body:"",key:""});
  const pursuit=cases.find(item=>item.id===selected);
  useEffect(()=>{
    const controller=new AbortController();
    setReady(false);
    fetch("/api/acquisition/cases?siteId="+encodeURIComponent(siteId),{cache:"no-store",signal:controller.signal})
      .then(async res=>{
        const body=await res.json();
        if(!res.ok) throw Error(body.error || "Could not load pursuits.");
        if(!controller.signal.aborted){setCases(body.cases);setParkingPolicy(body.parkingPolicy??null);setReady(true);}
      }).catch((err:Error)=>{if(!controller.signal.aborted)setMessage(err.message);});
    return ()=>controller.abort();
  },[siteId,epoch]);

  async function submit(e:FormEvent<HTMLFormElement>) {
    e.preventDefault(); if(busy || !ready) return;
    const form=e.currentTarget;
    const entries=Object.fromEntries(new FormData(form));
    let command: unknown;
    if(!pursuit) command={action:"create",siteId,...entries};
    else {
      const event:Record<string,unknown>={...entries,kind};
      for(const field of fields[kind]) if(field.type==="number") event[field.name]=entries[field.name]==="" ? null : Number(entries[field.name]);
      if(kind==="tour"){
        const raw=String(entries.rubric||"").trim(); delete event.rubric;
        const parts=raw.split(",").map(x=>x.trim());
        if(raw && (parts.length!==5 || parts.some(x=>!/^\d+$/.test(x)) || parts.reduce((n,x)=>n+Number(x),0)!==100)){
          setMessage("Enter five whole-number weights totaling 100, or leave the rubric blank.");return;
        }
        event.weights=raw?Object.fromEntries(tourCategories.map((key,index)=>[key,Number(parts[index])])):null;
      }
      command={action:"record",siteId,caseId:pursuit.id,version:pursuit.version,event};
    }
    const body=JSON.stringify(command);
    if(receipt.current.body!==body) receipt.current={body,key:crypto.randomUUID()};
    setBusy(true);setMessage("");
    try{
      const res=await fetch("/api/acquisition/cases",{method:"POST",headers:{"content-type":"application/json","idempotency-key":receipt.current.key},body});
      const result=await res.json();
      if(!res.ok){if(res.status===409)refresh(x=>x+1);throw Error(result.error||"Could not save this change.");}
      receipt.current={body:"",key:""}; form.reset();
      setSelected(result.id);setMessage("Saved.");refresh(x=>x+1);
    }catch(err){setMessage(err instanceof Error ? err.message : "Could not save this change.");}
    finally{setBusy(false);}
  }
  const grid={display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(min(100%, 190px),1fr))",gap:"10px 16px"} as const;
  return <section aria-label="Diligence and delivery">
    <h3>Diligence and delivery</h3>
    <label>Pursuit <select className="secondary" value={selected} disabled={busy} onChange={e=>setSelected(e.target.value)}>
      <option value="">New pursuit</option>{cases.map(c=><option key={c.id} value={c.id}>{c.name} · {c.route}</option>)}
    </select></label>
    {pursuit && <p><Link className="text-link" href={"/acquisition?view=capacity&pursuit=" + encodeURIComponent(pursuit.id)}>Review this pursuit’s capacity</Link></p>}
    {message && <p role="status">{message}</p>}
    {!ready && <button type="button" className="paper-btn" onClick={()=>refresh(x=>x+1)}>Reload pursuits</button>}
    {pursuit && <><p>{pursuit.use} · {pursuit.route}</p>
      <ContractObligations key={"obligations-"+pursuit.id} siteId={siteId} pursuit={pursuit} ready={ready && !busy} onChange={()=>refresh(x=>x+1)}/>
      <ApprovalHandoff key={pursuit.id} siteId={siteId} pursuit={pursuit} onChange={()=>refresh(x=>x+1)}/>
      <ol>{pursuit.events.slice().reverse().map(({event,revision,actor})=><li key={revision}><strong>{event.date} · {event.kind==="parking" ? "Employee parking" : event.kind==="obligation" ? "Contract obligation" : kinds[event.kind]}</strong>
        <div>{details(event)}</div><div>{event.evidence}</div><div>{event.owner} · {event.nextCheck}</div>
        <a className="text-link" href={event.source} rel="noreferrer" target="_blank">Source</a> · Recorded by {actor}</li>)}</ol></>}
    {pursuit?.use==="Employee parking" && <EmployeeParking key={pursuit.id} siteId={siteId} pursuit={pursuit}
      cases={cases} policy={parkingPolicy} ready={ready&&!busy} onChange={()=>refresh(x=>x+1)}/>}
    <form key={(pursuit?.id||"new")+kind} onSubmit={submit}>
      {pursuit && <label>Record <select className="secondary" value={kind} onChange={e=>setKind(e.target.value as Kind)}>
        {Object.entries(kinds).map(([value,label])=><option value={value} key={value}>{label}</option>)}</select></label>}
      <fieldset disabled={!ready || busy} style={grid}><legend>{pursuit ? "Dated evidence" : "Define the opportunity"}</legend>
        {(!pursuit ? [{name:"name",label:"Pursuit name"},{name:"use",label:"Proposed use",options:uses},{name:"route",label:"Transaction",options:routes}] :
          [...fields[kind],{name:"date",label:"Evidence date",type:"date" as const},{name:"source",label:"Source link (HTTPS)",type:"url" as const},{name:"owner",label:"Responsible person"},{name:"nextCheck",label:"Next action"}])
          .map(field=><FieldInput key={field.name} field={field}/>)}
        {pursuit && <label>Evidence or conditions <textarea className="field" name="evidence" required maxLength={4000}/></label>}
      </fieldset>
      <button className="paper-btn" type="submit" disabled={!ready || busy}>{busy ? "Saving…" : pursuit ? "Save evidence" : "Create pursuit"}</button>
    </form>
  </section>;
}
