"use client";

import { useRef, useState, type FormEvent } from "react";
import { approvalRoutes, basisChanges, basisLines, economicUnits, isVersioned, packageText, deliveryPackage, type ApprovalBasis } from "@/lib/acquisition/approvalHandoff";
import { caseEvent, type CaseEvent, type CaseRecord } from "@/lib/acquisition/caseReview";

type Mode="version"|"package"|"receipt";
function Input({name,label,type="text",required=true,initial}:{name:string;label:string;type?:"text"|"date"|"number"|"url";required?:boolean;initial?:number|string}) {
  return <label>{label}<input className="field" name={name} type={type} defaultValue={initial} required={required} maxLength={type==="url"?2000:180} min={type==="number"?0:undefined} step={type==="number"?"any":undefined}/></label>;
}
const outcomes=["Submitted","Conditions outstanding","Approved in source","Declined in source","Basis revised","Re-review requested"] as const;
const receiptStatuses=["Package submitted","Returned for evidence","Accepted in writing"] as const;
type ReviewEvent=Extract<CaseEvent,{kind:"review"}>;
type DeliveryEvent=Extract<CaseEvent,{kind:"delivery"}>;
function basisFrom(data:FormData,scope:Record<keyof ApprovalBasis,boolean>):ApprovalBasis {
  const text=(name:string)=>String(data.get(name)||"").trim();
  return {
    economics:scope.economics?{amount:Number(text("amount")),currency:text("currency").toUpperCase(),unit:text("unit") as typeof economicUnits[number],source:text("economicsSource"),asOf:text("economicsDate")}:null,
    power:scope.power?{capacityKw:Number(text("capacity")),availableOn:text("available"),source:text("powerSource"),asOf:text("powerDate")}:null,
    zoning:scope.zoning?{position:text("position"),source:text("zoningSource"),asOf:text("zoningDate")}:null,
  };
}
function exportPackage(siteId:string,pursuit:CaseRecord,revision:number,format:"text"|"json") {
  const snapshot=format==="json" ? deliveryPackage(siteId,pursuit,revision) : null;
  const content=format==="text" ? packageText(pursuit,revision) : snapshot ? JSON.stringify(snapshot,null,2)+"\n" : null;
  if(!content) return;
  const day=pursuit.events.find(row=>row.revision===revision)?.event.date;
  const url=URL.createObjectURL(new Blob([content],{type:format==="text"?"text/plain;charset=utf-8":"application/json"}));
  const a=document.createElement("a");a.href=url;a.download=`delivery-handoff-${pursuit.id}-${day}-r${revision}.${format==="text"?"txt":"json"}`;a.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}

export default function ApprovalHandoff({siteId,pursuit,onChange}:{siteId:string;pursuit:CaseRecord;onChange:()=>void}) {
  const [opened,setOpened]=useState(false);
  const [seed,setSeed]=useState<ApprovalBasis|null>(null);
  const [seedEpoch,setSeedEpoch]=useState(0);
  const [mode,setMode]=useState<Mode>("version");
  const [route,setRoute]=useState<typeof approvalRoutes[number]>("Finance review");
  const [topics,setTopics]=useState({economics:false,power:false,zoning:false});
  const [rule,setRule]=useState(false);
  const [preview,setPreview]=useState<{event:CaseEvent;version:number}|null>(null);
  const [busy,setBusy]=useState(false);
  const [feedback,setFeedback]=useState("");
  const receipt=useRef({body:"",key:""});
  const saving=useRef(false);
  const versions=pursuit.events.filter(row=>isVersioned(row.event));
  const latest=versions.filter(row=>row.event.kind==="review"&&row.event.route===route).at(-1);
  const baseline=latest && isVersioned(latest.event) ? latest.event.versioned.basis : null;
  const packages=pursuit.events.filter(row=>row.event.kind==="delivery"&&row.event.reviewedPackage);
  const previewChanges=preview&&isVersioned(preview.event)&&baseline ? basisChanges(baseline,preview.event.versioned.basis):[];
  const preparedRevision=preview?.version;
  const handoffPreview=preview?.event.kind==="delivery" && preview.event.reviewedPackage
    ? packageText({...pursuit,events:[...pursuit.events,{revision:pursuit.version+1,event:preview.event,actor:"Awaiting confirmation",at:preview.event.date}]},pursuit.version+1)
    : null;

  function prepare(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();setFeedback("");
    const data=new FormData(e.currentTarget);
    const field=(name:string)=>String(data.get(name)||"").trim();
    const common={date:field("date"),source:field("source"),owner:field("owner"),nextCheck:field("next"),evidence:field("evidence")};
    let event:CaseEvent;
    if(mode==="version") {
      if(!Object.values(topics).some(Boolean)){setFeedback("Choose a basis and cite its evidence.");return;}
      event={...common,kind:"review",route,outcome:field("outcome") as ReviewEvent["outcome"],authority:field("authority"),
        versioned:{documentVersion:field("documentVersion"),previousRevision:latest?.revision??null,basis:basisFrom(data,topics),
          localRule:rule?{scope:field("scope"),terms:field("terms"),source:field("ruleSource")}:null}};
    } else if(mode==="package") {
      if(!pursuit.version){setFeedback("Record pursuit evidence before preparing a package.");return;}
      event={...common,kind:"delivery",status:"Package reviewed for handoff",receiver:field("receiver"),
        reviewedPackage:{throughRevision:pursuit.version,conditions:field("conditions")}};
    } else {
      event={...common,kind:"delivery",status:field("receiptStatus") as DeliveryEvent["status"],receiver:field("receiver"),
        receipt:{packageRevision:Number(field("revision")),reference:field("reference")}};
    }
    const checked=caseEvent.safeParse(event);
    if(!checked.success){setFeedback(checked.error.issues[0].message);return;}
    setPreview({event:checked.data,version:pursuit.version});
  }

  async function save() {
    if(!preview||saving.current) return;
    if(preview.version!==pursuit.version){setPreview(null);setFeedback("This pursuit changed. Review its current record.");return;}
    const body=JSON.stringify({action:"record",siteId,caseId:pursuit.id,version:preview.version,event:preview.event});
    if(body!==receipt.current.body)receipt.current={body,key:crypto.randomUUID()};
    saving.current=true;setBusy(true);setFeedback("");
    try {
      const res=await fetch("/api/acquisition/cases",{method:"POST",headers:{"Content-Type":"application/json","Idempotency-Key":receipt.current.key},body});
      const out=await res.json();
      if(!res.ok){if(res.status===409){setPreview(null);onChange();}throw Error(out.error||"The evidence could not be recorded.");}
      setPreview(null);receipt.current={body:"",key:""};setFeedback("Evidence recorded.");onChange();
    } catch(err){setFeedback(err instanceof Error?err.message:"Could not save the evidence.");}
    finally{setBusy(false);saving.current=false;}
  }
  return <details className="disclosure acq-card" onToggle={e=>setOpened(e.currentTarget.open)}><summary className="disclosure">Approval versions and delivery packages</summary>
    {opened&&<div>
    {versions.length>0 && <section><h4>External review versions</h4>
      {versions.map(row=>{
        if(!isVersioned(row.event))return null;
        const v=row.event.versioned;
        const prior=pursuit.events.find(x=>x.revision===v.previousRevision);
        const changed=prior&&isVersioned(prior.event)?basisChanges(prior.event.versioned.basis,v.basis):[];
        return <details className="disclosure" key={row.revision}><summary className="disclosure">r{row.revision} · {row.event.route} · {row.event.outcome} · {row.event.date}</summary>
          <p>{row.event.authority} · {v.documentVersion} · <a className="text-link" href={row.event.source} target="_blank" rel="noreferrer">External record</a></p>
          {v.previousRevision && <p>Compared with r{v.previousRevision}</p>}
          {changed.map(x=><p key={x}>{x}</p>)}{basisLines(v.basis).map(x=><p key={x}>{x}</p>)}
          {v.localRule && <p>Documented rule for {v.localRule.scope} · {v.localRule.terms} · <a className="text-link" href={v.localRule.source} target="_blank" rel="noreferrer">Rule source</a></p>}
          {changed.length>0 && row.event.outcome==="Basis revised" && !versions.some(later=>later.revision>row.revision && later.event.kind==="review" && row.event.kind==="review" && later.event.route===row.event.route) && <p>Re-review outstanding for this revised basis. Record the request or the authority’s dated outcome below.</p>}
        </details>;
      })}</section>}
    {packages.length>0 && <section><h4>Human-reviewed delivery packages</h4>{packages.map(row=><p key={row.revision}>
      <button className="paper-btn" type="button" onClick={()=>exportPackage(siteId,pursuit,row.revision,"text")}>Export {row.event.date} package r{row.revision}</button>{" "}
      <button className="paper-btn" type="button" onClick={()=>exportPackage(siteId,pursuit,row.revision,"json")}>Download r{row.revision} evidence JSON</button>
    </p>)}</section>}
    {feedback && <p role="status">{feedback}</p>}
    {preview && <section aria-label="Case evidence preview"><h4>Review before recording</h4>
      <p>{preview.event.kind==="review"?preview.event.route+" · "+preview.event.outcome:preview.event.kind==="delivery"?preview.event.status:""} · {preview.event.date}</p>
      {previewChanges.map(v=><p key={v}>{v}</p>)}{isVersioned(preview.event)&&basisLines(preview.event.versioned.basis).map(v=><p key={v}>{v}</p>)}
      {preview.event.kind==="delivery"&&preview.event.reviewedPackage&&<p>Evidence through r{preparedRevision} · {preview.event.reviewedPackage.conditions} · {preview.event.receiver}</p>}
      {handoffPreview&&<details className="disclosure"><summary className="disclosure">Read the proposed delivery package</summary><pre className="acq-pre">{handoffPreview}</pre></details>}
      {preview.event.kind==="delivery"&&preview.event.receipt&&<p>Package r{preview.event.receipt.packageRevision} · {preview.event.receipt.reference} · {preview.event.receiver}</p>}
      <p>{preview.event.evidence}</p><p>{preview.event.owner} · {preview.event.nextCheck} · <a className="text-link" href={preview.event.source} target="_blank" rel="noreferrer">Source</a></p>
      <button type="button" className="primary" disabled={busy} onClick={save}>Record reviewed evidence</button>
      <button type="button" className="text-link" disabled={busy} onClick={()=>setPreview(null)}>Back</button>
    </section>}
    <div hidden={!!preview}>
      <label>Evidence to record<select className="secondary" aria-label="Evidence to record" value={mode} onChange={e=>{setMode(e.target.value as Mode);setFeedback("");}}>
        <option value="version">External approval or re-review evidence</option><option value="package">Human-reviewed delivery package</option>
        {packages.length>0&&<option value="receipt">Delivery receipt for a package</option>}
      </select></label>
      <form className="acq-form" key={mode+"-"+route+"-"+pursuit.version} onSubmit={prepare}>
        {mode==="version"?<>
          <label>Review discipline<select className="secondary" aria-label="Review discipline" value={route} onChange={e=>{setRoute(e.target.value as typeof route);setSeed(null);setTopics({economics:false,power:false,zoning:false});}}>{approvalRoutes.map(v=><option key={v}>{v}</option>)}</select></label>
          <label>External outcome or request<select name="outcome" className="secondary">{outcomes.map(v=><option key={v}>{v}</option>)}</select></label>
          <Input name="authority" label="Authority named in the source"/><Input name="documentVersion" label="Source document version or reference"/>
          {baseline&&<button type="button" className="paper-btn" onClick={()=>{setSeed(baseline);setSeedEpoch(n=>n+1);setTopics({economics:!!baseline.economics,power:!!baseline.power,zoning:!!baseline.zoning});}}>Copy the previous basis and citations</button>}
          {latest&&<p>Previous {route.toLowerCase()} · r{latest.revision} · {latest.event.date}</p>}
          {(["economics","power","zoning"] as const).map(topic=><fieldset key={topic+"-"+seedEpoch}><legend><label><input type="checkbox" className="check" checked={topics[topic]} onChange={e=>setTopics({...topics,[topic]:e.target.checked})}/> {topic==="economics"?"Economics":topic==="power"?"Utility commitment":"Zoning or entitlement"} basis</label></legend>
            {topics[topic]&&<div className="acq-fields">{topic==="economics"?<>
              <Input name="amount" label="Amount" type="number" initial={seed?.economics?.amount}/><Input name="currency" label="Currency code" initial={seed?.economics?.currency}/>
              <label>Cost unit<select className="secondary" name="unit" defaultValue={seed?.economics?.unit}>{economicUnits.map(v=><option key={v}>{v}</option>)}</select></label>
            </>:topic==="power"?<><Input name="capacity" label="Committed capacity (kW)" type="number" initial={seed?.power?.capacityKw}/><Input name="available" label="Utility availability date" type="date" initial={seed?.power?.availableOn}/></>:<Input name="position" label="Documented zoning position" initial={seed?.zoning?.position}/>}
            <Input name={topic+"Source"} label={topic+" evidence link"} type="url" initial={seed?.[topic]?.source}/><Input name={topic+"Date"} label={topic+" evidence date"} type="date" initial={seed?.[topic]?.asOf}/></div>}
          </fieldset>)}
          <label><input type="checkbox" className="check" checked={rule} onChange={e=>setRule(e.target.checked)}/> Cite an applicable material-change rule</label>
          {rule&&<><Input name="scope" label="Rule scope, use or territory"/><Input name="terms" label="Documented threshold or rule"/><Input name="ruleSource" label="Rule source" type="url"/></>}
        </>:<><Input name="receiver" label="Actual receiving team or signatory"/>
          {mode==="package"?<label>Conditions and outstanding items<textarea className="field" name="conditions" required maxLength={4000}/></label>:<>
            <label>Reviewed package<select name="revision" className="secondary">{packages.map(x=><option key={x.revision} value={x.revision}>r{x.revision} · {x.event.date}</option>)}</select></label>
            <label>Documented receipt state<select name="receiptStatus" className="secondary">{receiptStatuses.map(v=><option key={v}>{v}</option>)}</select></label>
            <Input name="reference" label="Receiving reference or acknowledgement ID"/></>}</>}
        <div className="acq-fields"><Input name="date" label="Record evidence date" type="date"/><Input name="source" label="Review or receipt source" type="url"/>
          <Input name="owner" label="Accountable owner"/><Input name="next" label="Next action for this evidence"/></div>
        <label>Evidence and conditions<textarea className="field" name="evidence" required maxLength={4000}/></label>
        <button className="paper-btn" type="submit">Preview case evidence</button>
      </form>
    </div>
    </div>}
  </details>;
}
