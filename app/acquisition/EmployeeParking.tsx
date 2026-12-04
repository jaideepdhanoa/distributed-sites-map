"use client";
import { useRef, useState, type FormEvent } from "react";
import { caseEvent, type CaseRecord } from "@/lib/acquisition/caseReview";
import { currentParking, parkingCoverage, parkingCriteria, priceBases, type ParkingEvidence, type ParkingPolicy } from "@/lib/acquisition/employeeParking";

const weekdays=["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
function dateString(offset:number){
  const d=new Date();d.setDate(d.getDate()+offset);
  return [d.getFullYear(),String(d.getMonth()+1).padStart(2,"0"),String(d.getDate()).padStart(2,"0")].join("-");
}
function ScheduleInputs({offer}:{offer:boolean}) {
  return <fieldset className="acq-fields"><legend>{offer?"Verified access hours":"Demand window and local shift"}</legend>
    <label>{offer?"Access starts":"Demand starts"} <input className="field" type="date" name="starts" required={!offer}/></label>
    <label>Last start date, if known <input className="field" type="date" name="ends"/></label>
    <label>Shift begins <input className="field" type="time" name="from"/></label>
    <label>Shift ends <input className="field" name="until" placeholder="HH:MM or 24:00" pattern="([01][0-9]|2[0-3]):[0-5][0-9]|24:00"/></label>
    <fieldset><legend>Days the shift starts</legend>{weekdays.map((day,n)=><label key={day}><input className="check" name="day" type="checkbox" value={n}/> {day}</label>)}</fieldset>
  </fieldset>;
}
function Count({label,name}:{label:string;name:string}) {
  return <label>{label} <input className="field" type="number" min={0} step={1} name={name}/></label>;
}
function clock(minutes:number){
  return String(Math.floor(minutes/60)).padStart(2,"0")+":"+String(minutes%60).padStart(2,"0");
}
function ScheduleText({value}:{value:{start:string;end:string|null;days:number[];from:string|null;until:string|null}}){
  return <>{value.start} – {value.end??"open-ended"} · {value.days.length?value.days.map(d=>weekdays[d].slice(0,3)).join(", "):"days unknown"} · {value.from&&value.until?value.from+"–"+value.until:"hours unknown"}</>;
}
export default function EmployeeParking({siteId,pursuit,cases,policy,ready,onChange}:{
  siteId:string;pursuit:CaseRecord;cases:CaseRecord[];policy:ParkingPolicy|null;ready:boolean;onChange:()=>void;
}) {
  const [mode,setMode]=useState<"demand"|"offer"|"comparison">("demand");
  const [start,setStart]=useState(()=>dateString(0)),[end,setEnd]=useState(()=>dateString(30));
  const [message,setMessage]=useState(""),[saving,setSaving]=useState(false);
  const receipt=useRef({body:"",key:""});
  const history:ParkingEvidence[]=cases.filter(c=>c.use==="Employee parking").flatMap(c=>c.events.flatMap(e=>
    e.event.kind==="parking"?[{entry:e.event.record,at:e.at,revision:e.revision,caseId:c.id,source:e.event.source,owner:e.event.owner,date:e.event.date}]:[]));
  const state=currentParking(history), projection=parkingCoverage(history,start,end);
  const source=(item:ParkingEvidence)=><a className="text-link" href={item.source} rel="noreferrer" target="_blank">{item.owner} · {item.date}</a>;
  const policyApplicable=policy&&start>=policy.effective?policy:null;
  async function save(e:FormEvent<HTMLFormElement>){
    e.preventDefault(); if(saving||!ready)return;
    const form=e.currentTarget, f=new FormData(form);
    const str=(n:string)=>String(f.get(n)??"").trim();
    const num=(n:string)=>str(n)===""?null:Number(str(n));
    const schedule={start:str("starts"),end:str("ends")||null,days:f.getAll("day").map(Number),
      from:str("from")||null,until:str("until")||null};
    if(mode==="offer"&&!schedule.start&&(schedule.end||schedule.days.length||schedule.from||schedule.until)){
      setMessage("Enter the verified access start date, or clear the access hours.");return;
    }
    const walk=num("walk"),unit=str("walkUnit");
    const record=mode==="comparison"?{type:mode,depot:str("depot"),catchment:str("catchment"),radiusMiles:num("radius"),
      price:num("price"),currency:str("currency").toUpperCase(),basis:str("basis"),sampleSize:num("sampleSize")}:mode==="demand"?{type:mode,reference:str("reference"),depot:str("depot"),term:str("term"),
      schedule,minimum:num("minimum"),maximum:num("maximum"),allocated:num("allocated")}:
      {type:mode,depot:str("depot"),observed:num("observed"),available:num("available"),access:schedule.start?schedule:null,
        routeEvidence:str("routeEvidence"),walkingMetres:walk===null?null:walk*(unit==="miles"?1609.344:unit==="km"?1000:1),
        price:num("price"),basis:str("basis")||null,currency:str("currency").toUpperCase()||null,terms:str("terms")};
    const parsed=caseEvent.safeParse({kind:"parking",date:str("date"),owner:str("owner"),nextCheck:str("nextCheck"),
      evidence:str("evidence"),source:str("source"),record});
    if(!parsed.success){setMessage(parsed.error.issues[0].message);return;}
    const body=JSON.stringify({action:"record",siteId,caseId:pursuit.id,version:pursuit.version,event:parsed.data});
    if(receipt.current.body!==body)receipt.current={body,key:crypto.randomUUID()};
    setSaving(true);setMessage("");
    try{
      const res=await fetch("/api/acquisition/cases",{method:"POST",headers:{"content-type":"application/json","idempotency-key":receipt.current.key},body});
      const out=await res.json();
      if(!res.ok){if(res.status===409)onChange();throw Error(out.error||"Could not save the parking evidence.");}
      receipt.current={body:"",key:""};form.reset();onChange();setMessage("Parking evidence saved.");
    }catch(err){setMessage(err instanceof Error?err.message:"Could not save the evidence.");}
    finally{setSaving(false);}
  }
  return <section className="acq-card" aria-label="Employee parking assessment">
    <h3>Employee parking</h3>
    {policy ? <p><strong>{policy.name}</strong> · source-reported market guidance · effective {policy.effective} · <a className="text-link" href={policy.source} target="_blank" rel="noreferrer">{policy.owner}</a>
      {policy.walkingMetres&&<> · Preferred walk {policy.walkingMetres.preferred??"unknown"} m · maximum {policy.walkingMetres.maximum??"unknown"} m</>}
      {policy.price&&<> · {policy.price.currency} {policy.price.basis.toLowerCase()} · preferred {policy.price.preferred??"unknown"} · maximum {policy.price.maximum??"unknown"}</>}</p>
      : <p>No verified market criteria on file.</p>}
    {state.demands.length>0 && <><h4>Demand and documented allocations</h4><ul>{state.demands.map(e=><li key={e.entry.reference}>
      <strong>{e.entry.reference}</strong> · {e.entry.depot} · {e.entry.term} · <ScheduleText value={e.entry.schedule}/><br/>
      Minimum {e.entry.minimum??"unknown"} · maximum {e.entry.maximum??"unknown"} · allocated {e.entry.allocated??"unknown"} · {source(e)}
    </li>)}</ul></>}
    {state.supply && <p><strong>Latest lot availability</strong> · confirmed for employee use {state.supply.entry.available??"unknown"} · observed {state.supply.entry.observed??"unknown"} · {source(state.supply)}
      <br/>{state.supply.entry.access?<ScheduleText value={state.supply.entry.access}/>:"Access window unknown"}</p>}
    {state.offers.map(e=>{
      const o=e.entry,walk=parkingCriteria(o.routeEvidence==="Measured walking route"?o.walkingMetres:null,policyApplicable?.walkingMetres??null);
      const priceRule=policyApplicable?.price;
      const priceFit=parkingCriteria(o.price,priceRule?.basis===o.basis&&priceRule?.currency===o.currency?priceRule??null:null);
      return <p key={e.entry.depot}><strong>{o.depot}</strong> · walk {o.walkingMetres===null?"unknown":Math.round(o.walkingMetres)+" m"} · {o.routeEvidence} · {walk}<br/>
        Price {o.price===null?"unknown":o.currency+" "+o.price+" · "+o.basis} · {priceFit}
        <br/>Terms {o.terms||"unknown"} · {source(e)}</p>;
    })}
    {state.comparables.length>0&&<><h4>Local market price comparisons</h4><ul>{state.comparables.map(c=><li key={[c.entry.depot,c.entry.catchment,c.entry.radiusMiles,c.entry.basis,c.entry.currency].join("|")}>
      {c.entry.depot} · {c.entry.catchment} · {c.entry.radiusMiles} mi radius · {c.entry.currency} {c.entry.price} {c.entry.basis.toLowerCase()}
      {c.entry.sampleSize!==null&&" · "+c.entry.sampleSize+" quotations"} · {source(c)}</li>)}</ul></>}
    <h4>Shift coverage at this property</h4>
    <div className="acq-fields"><label>From <input type="date" className="field" value={start} onChange={e=>setStart(e.target.value)}/></label>
      <label>Through <input type="date" className="field" value={end} onChange={e=>setEnd(e.target.value)}/></label></div>
    {!projection?<p>Choose a period of up to 366 days.</p>:!state.demands.length?<p>No dated parking demand has been recorded.</p>:
      <>{projection.scheduled?<p>Peak concurrent demand from scheduled windows {projection.partialDemand?"at least "+projection.low:projection.low+"–"+projection.high} · documented simultaneous allocations {projection.assigned}
        {projection.partialDemand&&" · demand range incomplete"}{projection.partialAllocation&&" · allocations incomplete"}</p>:<p>No confirmed shifts in this period.</p>}
        {projection.unplaced.length>0&&<p>Shift hours or days still needed for {projection.unplaced.join(", ")}.</p>}
        {!projection.scheduled?null:projection.partialAccess?<p>Coverage is unknown for shifts without verified availability and access hours.</p>:
          <p>Peak shortfall against confirmed availability {projection.short} · assigned above availability {projection.over} · peak demand without documented covered allocation {projection.open}{projection.partialDemand||projection.partialAllocation?" (from documented figures)":""}</p>}
        {projection.tightest&&<p>Largest uncovered shift · {projection.tightest.date} · {clock(projection.tightest.from)}–{clock(projection.tightest.until)} · {projection.tightest.references.join(", ")}</p>}</>}
    <details className="disclosure"><summary className="disclosure">Record parking evidence</summary>
      <div className="acq-fields"><label>Evidence type <select className="secondary" value={mode} onChange={e=>setMode(e.target.value as typeof mode)}>
        <option value="demand">Demand window and allocation</option><option value="offer">Availability, walk and terms</option><option value="comparison">Market price comparison</option></select></label></div>
      <form key={mode} onSubmit={save}><fieldset className="acq-fields" disabled={saving||!ready}>
        <label>Depot served <input className="field" name="depot" required maxLength={180}/></label>
        {mode==="comparison"?<>
          <label>Comparison area <input className="field" name="catchment" required maxLength={180}/></label>
          <label>Search radius in miles <input className="field" name="radius" type="number" min="0.001" step="any" required/></label>
          <label>Reported average price <input className="field" name="price" type="number" min="0" step="any" required/></label>
          <label>Currency <input className="field" name="currency" maxLength={3} required/></label>
          <label>Price basis <select className="secondary" name="basis" required><option value="">Choose</option>{priceBases.map(k=><option key={k}>{k}</option>)}</select></label>
          <Count label="Number of quotations, if known" name="sampleSize"/>
        </>:mode==="demand"?<>
          <label>Demand reference <input className="field" name="reference" required maxLength={180} list="parking-demand-references"/></label>
          <datalist id="parking-demand-references">{state.demands.map(d=><option key={d.entry.reference} value={d.entry.reference}/>)}</datalist>
          <label>Duration <select className="secondary" name="term"><option>Ongoing</option><option>Seasonal</option></select></label>
          <Count label="Minimum stalls needed" name="minimum"/><Count label="Maximum stalls needed" name="maximum"/>
          <Count label="Stalls already allocated to this demand" name="allocated"/>
        </>:<><Count label="Stalls physically observed" name="observed"/><Count label="Stalls confirmed available to employees" name="available"/>
          <label>Walk evidence <select className="secondary" name="routeEvidence"><option>Unknown</option><option>Measured walking route</option><option>Estimate</option></select></label>
          <label>Pedestrian route distance <input className="field" name="walk" type="number" min="0" step="any"/></label>
          <label>Distance unit <select className="secondary" name="walkUnit"><option>metres</option><option>miles</option><option>km</option></select></label>
          <label>Quoted price <input className="field" name="price" type="number" min="0" step="any"/></label>
          <label>Currency <input className="field" name="currency" maxLength={3}/></label>
          <label>Price basis <select className="secondary" name="basis"><option value="">Unknown</option>{priceBases.map(k=><option key={k}>{k}</option>)}</select></label>
          <label>Access, duration, fees and other terms <textarea className="field" name="terms" maxLength={1500}/></label></>}
        {mode!=="comparison"&&<ScheduleInputs offer={mode==="offer"}/>}
        <label>Evidence date <input className="field" type="date" name="date" required/></label>
        <label>Source link <input className="field" type="url" name="source" required/></label>
        <label>Accountable owner <input className="field" name="owner" required maxLength={180}/></label>
        <label>Next verification <input className="field" name="nextCheck" required maxLength={180}/></label>
        <label>What the source confirms <textarea className="field" name="evidence" required maxLength={4000}/></label>
        <button type="submit" className="paper-btn">Save parking evidence</button>
      </fieldset></form>
    </details>{message&&<p role="status">{message}</p>}
  </section>;
}
