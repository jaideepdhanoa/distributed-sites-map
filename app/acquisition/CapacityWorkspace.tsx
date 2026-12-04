"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { knownMarket, type CapacityReport } from "@/lib/acquisition/capacity";
import { AllocationForm, RequirementForm } from "./CapacityForms";
import { displayDate } from "./presentation";

const endpoint = "/api/acquisition/capacity";
type Editor = {kind:"requirement"; id?:string} | {kind:"allocation"; caseId:string};
type Dates = {asOf:string; start:string; end:string};
const today = () => new Date().toISOString().slice(0,10);

function params(dates: Dates) {
  const query = new URLSearchParams({asOf:dates.asOf});
  if (dates.start) query.set("start",dates.start);
  if (dates.end) query.set("end",dates.end);
  return query.toString();
}

function Citation({source,owner,date,evidence}:{source:string;owner:string;date:string;evidence:string}) {
  let safe = false;
  try {
    const url = new URL(source);
    safe = url.protocol === "https:" && !url.username && !url.password;
  } catch { /* An old source link may be incomplete. */ }
  return <>{safe ? <a className="text-link" href={source} rel="noopener noreferrer" target="_blank">{owner}</a> : owner}
    <br/>{displayDate(date)}<details className="disclosure"><summary className="disclosure">Evidence</summary><p>{evidence}</p></details></>;
}

export default function CapacityWorkspace({initialPursuit}:{initialPursuit:string|null}) {
  const [dates,setDates] = useState<Dates>(()=>({asOf:today(),start:"",end:""}));
  const query = params(dates);
  const [loaded,setLoaded] = useState<{query:string;report:CapacityReport} | null>(null);
  const [issue,setIssue] = useState("");
  const [notice,setNotice] = useState("");
  const [busy,setBusy] = useState(false);
  const [editor,setEditor] = useState<Editor|null>(()=>initialPursuit ? {kind:"allocation",caseId:initialPursuit} : null);
  const readControl = useRef<AbortController|null>(null);
  const receipt = useRef<{body:string;key:string}|null>(null);
  const report = loaded?.query===query ? loaded.report : null;
  const editable = report?.asOf===today();
  const reload = useCallback(async()=>{
    readControl.current?.abort();
    const controller = new AbortController();
    readControl.current = controller;
    const res = await fetch(endpoint+"?"+query,{cache:"no-store",signal:controller.signal});
    if (!res.ok) {
      if(!controller.signal.aborted) setLoaded(null);
      throw Error(res.status===401 || res.status===403 ? "Capacity planning requires a full acquisition reviewer account." : "Could not load the capacity plan.");
    }
    const data:CapacityReport = await res.json();
    if(!controller.signal.aborted) setLoaded({query,report:data});
    return data;
  },[query]);
  useEffect(()=>{
    setIssue("");
    reload().catch((err:Error)=>{if(err.name!=="AbortError") setIssue(err.message);});
    return ()=>readControl.current?.abort();
  },[reload]);

  function apply(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const next = {asOf:String(form.get("asOf") || ""),start:String(form.get("start") || ""),end:String(form.get("end") || "")};
    if (!next.asOf || (next.start && next.end && next.start>next.end)) {
      setIssue("Choose a valid evidence date and need-date range.");return;
    }
    setEditor(null);setIssue("");setNotice("");setDates(next);
  }
  async function save(command:Record<string,unknown>) {
    if (busy || !editable) return;
    const body = JSON.stringify(command);
    if (receipt.current?.body!==body) receipt.current={body,key:crypto.randomUUID()};
    setBusy(true);setIssue("");setNotice("");
    let accepted = false;
    try {
      const res = await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json","Idempotency-Key":receipt.current.key},body});
      if (!res.ok) {
        const error = await res.json().catch(()=>({}));
        if (res.status===409) {
          setEditor(null);
          await reload();
          throw Error("This record changed. Review its current evidence before editing again.");
        }
        if (res.status===401 || res.status===403) {setEditor(null);setLoaded(null);}
        throw Error(typeof error.error==="string" ? error.error : "Could not save the capacity record.");
      }
      accepted=true;
      const saved = await res.json() as {id:string; version:number};
      let refreshed = await reload();
      // A newly filed target can fall outside the displayed need-date range.
      if (command.action==="requirement" && !refreshed.requirements.some(r=>r.id===saved.id)) {
        const targeted = params({asOf:dates.asOf,start:String(command.needBy),end:String(command.needBy)});
        const readback = await fetch(endpoint+"?"+targeted,{cache:"no-store"});
        if (!readback.ok) throw Error("The saved requirement could not be verified.");
        refreshed = await readback.json();
      }
      const recorded = command.action==="requirement" ? refreshed.requirements.find(r=>r.id===saved.id) :
        refreshed.allocations.find(a=>a.caseId===saved.id && a.requirementId===command.requirementId);
      if(!recorded || recorded.version < saved.version) throw Error("The saved revision could not be verified.");
      receipt.current=null;setEditor(null);
      setNotice(command.action==="requirement" ? "Market requirement saved. The plan has been refreshed." : "Pursuit capacity saved. The plan has been refreshed.");
    } catch(err) {
      if (err instanceof Error && err.name==="AbortError") return;
      setIssue(accepted ? "The save was received, but the latest plan could not be loaded. Retry the readback." :
        err instanceof Error ? err.message : "The capacity record could not be saved.");
    } finally {setBusy(false);}
  }
  function openEditor(next:Editor) {
    setIssue("");setNotice("");setEditor(next);
  }
  const target = editor?.kind==="requirement" ? report?.requirements.find(r=>r.id===editor.id) : undefined;
  const markets = report ? [...new Set([...report.requirements,...report.pursuits].map(r=>r.market).filter(knownMarket))].sort() : [];
  const namedCases = new Map(report?.pursuits.map(p=>[p.caseId,p]) ?? []);
  const claims = new Map<string,CapacityReport["allocations"]>();
  for (const allocation of report?.allocations ?? []) {
    const existing = claims.get(allocation.caseId);
    if (existing) existing.push(allocation); else claims.set(allocation.caseId,[allocation]);
  }
  return <section aria-label="Capacity plan">
    <h2>Capacity plan</h2>
    <p>Compare each market’s dated requirement with the confirmed lead capacity ready by that date. Backups and overlapping claims are listed separately.</p>
    <form className="acq-filters" onSubmit={apply}>
      <label>Evidence as of (UTC)<input className="field" name="asOf" type="date" max={today()} required defaultValue={dates.asOf}/></label>
      <label>Needed from<input className="field" name="start" type="date" defaultValue={dates.start}/></label>
      <label>Needed through<input className="field" name="end" type="date" defaultValue={dates.end}/></label>
      <button className="paper-btn" type="submit" disabled={busy}>Apply dates</button>
    </form>
    {issue && <div className="acq-alert" role="alert">{issue} <button type="button" className="text-link" disabled={busy}
      onClick={()=>{setIssue("");reload().catch((e:Error)=>{if (e.name!=="AbortError")setIssue(e.message);});}}>Retry readback</button></div>}
    {notice && <p role="status" className="acq-notice">{notice}</p>}
    {!report ? !issue && <p role="status">Loading the capacity plan…</p> : <>
      <div className="acq-heading"><p>Evidence recorded through {displayDate(report.asOf)} (UTC).</p>
        <a className="paper-btn" href={endpoint+"?"+query+"&format=csv"} download>Export portfolio CSV</a>
      </div>
      {editable && <div className="acq-tools acq-capacity-actions">
        <button type="button" className="paper-btn" disabled={busy} onClick={()=>openEditor({kind:"requirement"})}>Add market requirement</button>
        <button type="button" className="paper-btn" disabled={busy || !report.pursuits.length} onClick={()=>openEditor({kind:"allocation",caseId:""})}>Record pursuit capacity</button>
      </div>}
      {!editable && <p className="acq-meta">To record evidence, apply today’s evidence date.</p>}
      {editable && editor?.kind==="requirement" && <RequirementForm key={target?.id ?? "new"} prior={target} markets={markets} busy={busy} save={save} cancel={()=>setEditor(null)}/>}
      {editable && editor?.kind==="allocation" && <AllocationForm key={editor.caseId} initialCaseId={editor.caseId} report={report} busy={busy} save={save} cancel={()=>setEditor(null)}/>}
      <h3 className="acq-capacity-heading">Market requirements</h3>
      {report.requirements.length ? <div className="acq-table-wrap"><table className="acq-table" aria-label="Dated market requirements">
        <thead><tr>{["Market and use","Need date","Required","Confirmed by date","Gap","Counted pursuits","Status","Source and owner",...(editable?["Edit"]:[])].map(h=><th key={h}>{h}</th>)}</tr></thead>
        <tbody>{report.requirements.map(r=><tr key={r.id}><th>{r.market}<br/>{r.use}</th><td>{displayDate(r.needBy)}</td>
          <td>{r.quantity===null ? "Unknown" : r.quantity.toLocaleString()} {r.unit}</td><td>{r.status==="withdrawn" ? "—" : r.confirmed.toLocaleString()+" "+r.unit}</td>
          <td>{r.status==="withdrawn" ? "Withdrawn" : r.gap===null ? "Unknown" : r.gap.toLocaleString()+" "+r.unit}</td>
          <td>{r.countedCaseIds.map(id=>namedCases.get(id)).filter(p=>p!==undefined).map(p=><div key={p.caseId}>
            <Link className="text-link" href={"/acquisition?site="+p.siteId}>{p.caseName}</Link></div>)}{!r.countedCaseIds.length && "—"}</td>
          <td>{r.status}</td><td><Citation owner={r.owner} source={r.source} date={r.observedOn} evidence={r.evidence}/></td>
          {editable && <td><button className="text-link" type="button" disabled={busy} onClick={()=>openEditor({kind:"requirement",id:r.id})}
            aria-label={"Revise "+r.market+" "+r.unit+" requirement for "+r.needBy}>Revise</button></td>}
        </tr>)}</tbody>
      </table></div> : <p>No market requirements were recorded for these dates.</p>}
      <h3 className="acq-capacity-heading">Pursuit portfolio</h3>
      {report.pursuits.length ? <div className="acq-table-wrap"><table className="acq-table" aria-label="Capacity by pursuit">
        <thead><tr>{["Market and pursuit","Use and transaction","Capacity","Ready for use","Role","Portfolio treatment","Alternative group","Source and owner",...(editable?["Edit"]:[])].map(h=><th key={h}>{h}</th>)}</tr></thead>
        <tbody>{report.pursuits.flatMap(p=>{
          const rows=claims.get(p.caseId) ?? [];
          return (rows.length ? rows : [null]).map(a=><tr key={JSON.stringify([p.caseId,a?.use,a?.unit])}>
            <th><Link className="text-link" href={"/acquisition?site="+p.siteId}>{p.caseName}</Link><br/>{p.siteName} · {p.market}</th>
            <td>{a?.use||p.use}<br/>{p.route}</td><td>{a ? (a.quantity===null ? "Unknown" : a.quantity.toLocaleString())+" "+a.unit : "Unknown"}</td>
            <td>{a?.readyOn ? displayDate(a.readyOn) : "Unknown"}</td><td>{a?.role ?? "—"}</td>
            <td>{a?.credit ?? p.ineligibleReason ?? "No capacity recorded"}</td><td>{a?.alternativeGroup ?? "—"}</td>
            <td>{a ? <Citation owner={a.owner} source={a.source} date={a.observedOn} evidence={a.evidence}/> : "—"}</td>
            {editable && <td><button type="button" className="text-link" disabled={busy} onClick={()=>openEditor({kind:"allocation",caseId:p.caseId})}
              aria-label={"Edit capacity for "+p.caseName}>Record evidence</button></td>}
          </tr>);
        })}</tbody>
      </table></div> : <p>No acquisition pursuits had been recorded by this evidence date.</p>}
      <HistoricPlanningReference rows={report.references} query={query}/>
      <UnassignedOpportunities key={query} rows={report.unassigned}/>
    </>}
  </section>;
}

function UnassignedOpportunities({rows}:{rows:CapacityReport["unassigned"]}) {
  const [market,setMarket] = useState("");
  const [page,setPage] = useState(0);
  const markets = [...new Set(rows.map(row=>row.market))].sort();
  const filtered = rows.filter(row=>!market || row.market===market);
  const pages = Math.max(1,Math.ceil(filtered.length/25));
  const index = Math.min(page,pages-1);
  return <section aria-label="Opportunities without a pursuit">
    <h3 className="acq-capacity-heading">Opportunities without a pursuit</h3>
    {rows.length ? <>
      <div className="acq-filters"><label>Opportunity market<select className="secondary" value={market} onChange={e=>{setMarket(e.target.value);setPage(0);}}>
        <option value="">All markets</option>{markets.map(m=><option key={m}>{m}</option>)}
      </select></label><span>{filtered.length.toLocaleString()} opportunities</span></div>
      <div className="acq-table-wrap"><table className="acq-table" aria-label="Unassigned opportunities"><thead>
        <tr><th>Location</th><th>Market</th><th>Source status</th><th>Eligibility</th></tr></thead>
        <tbody>{filtered.slice(index*25,(index+1)*25).map(row=><tr key={row.siteId}>
          <th><Link className="text-link" href={"/acquisition?site="+row.siteId}>{row.siteName}</Link></th><td>{row.market}</td>
          <td>{row.sourceStatus || "Unknown"}</td><td>{row.eligibility}</td>
        </tr>)}</tbody>
      </table></div>
      {pages>1 && <div className="acq-pagination"><button type="button" className="paper-btn" disabled={!index} onClick={()=>setPage(index-1)}>Previous opportunities</button>
        <span>Page {index+1} of {pages}</span><button type="button" className="paper-btn" disabled={index+1===pages} onClick={()=>setPage(index+1)}>Next opportunities</button>
      </div>}
    </> : <p>Every filed lead in this view has a pursuit, or no leads have been filed.</p>}
  </section>;
}

function HistoricPlanningReference({rows,query}:{rows:CapacityReport["references"];query:string}) {
  return <details className="disclosure site-coverage"><summary className="disclosure">Historical planning references</summary>
    {!rows.length ? <p>No source snapshot has been filed for these dates.</p> : <>
      <p>These figures preserve the original planning document’s categories, periods and reported supply. The market plan above uses independently filed requirements and pursuit evidence.</p>
      <p><a className="text-link" href={endpoint+"?"+query+"&format=reference-csv"}>Download source figures (CSV)</a></p>
      <div className="acq-table-wrap"><table className="acq-table" aria-label="Historical planning source figures">
        <thead><tr>{["Market and metric","Source category and unit","Period","Reported demand","Reported supply","Printed supply minus demand","Source and limitations"].map(h=><th key={h}>{h}</th>)}</tr></thead>
        <tbody>{rows.map(r=>{
          const safeLink=/^https:\/\/docs\.google\.com\/presentation\/d\//.test(r.source.url);
          const fmt=(v:number|null)=>v===null?"Unreported":v.toLocaleString();
          return <tr key={JSON.stringify([r.source.url,r.market,r.metric,r.needBy])}>
            <th>{r.market}<br/>{r.metric}</th><td>{r.sourceUse}<br/>{r.sourceUnit}</td><td>{displayDate(r.needBy)}<br/>{r.periodBasis}</td>
            <td>{fmt(r.reportedGrossDemand)}</td><td>{fmt(r.reportedSupply)}<br/>{r.reportedSupplyLabel}</td><td>{fmt(r.reportedGapSupplyMinusDemand)}</td>
            <td>{safeLink?<a className="text-link" href={r.source.url} target="_blank" rel="noopener noreferrer">{r.source.title}, slide {r.source.slide}</a>:r.source.title}
              <details className="disclosure"><summary className="disclosure">Coverage and dates</summary>
                <p>{r.coverage}</p>{r.limitations.map((l,i)=><p key={i}>{l}</p>)}
                <p>Source data as of {r.source.reportDataAsOf||"unreported"}. Snapshot read {displayDate(r.source.readOn)}.</p>
              </details></td>
          </tr>;
        })}</tbody>
      </table></div>
    </>}
  </details>;
}
