"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { marketPackCsv, reconcilePlanningReference, type MarketPack } from "@/lib/acquisition/marketPack";
import { decisions, displayDate, systemNames } from "./presentation";

function downloadPack(pack: MarketPack) {
  const url = URL.createObjectURL(new Blob([marketPackCsv(pack)],{type:"text/csv;charset=utf-8"}));
  const a = document.createElement("a");
  a.href = url;
  a.download = "market-review-" + pack.market.replace(/[^\p{L}\d-]+/gu,"-") + "-" + pack.start + "-to-" + pack.end + ".csv";
  a.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}

function PackTables({pack:p}:{pack:MarketPack}) {
  const records=p.statuses.reduce((sum,r)=>sum+r.count,0);
  return <>
    <div className="acq-heading"><h4>{p.market} · {displayDate(p.end)}</h4>
      <button type="button" className="paper-btn" onClick={()=>downloadPack(p)}>Download market pack</button></div>
    <p>Evidence recorded by the end of the selected UTC day. {p.provisional && "Today’s figures can change until the day closes."}</p>
    <div className="acq-metrics">
      <div><strong>{records}</strong><span>Lead source records</span></div>
      <div><strong>{p.pursuits}</strong><span>Use and transaction pursuits</span></div>
      <div><strong>{p.eligiblePursuits}</strong><span>Eligible for capacity assessment</span></div>
      <div><strong>{p.decisions.length}</strong><span>Human decisions in period</span></div>
    </div>
    {p.statuses.length>0 && <div className="acq-table-wrap"><table className="acq-table"><caption>Reported status by original source at cutoff</caption>
      <thead><tr><th>Source</th><th>Reported status</th><th>Records</th></tr></thead>
      <tbody>{p.statuses.map(s=><tr key={JSON.stringify([s.system,s.status])}><th>{systemNames[s.system]}</th><td>{s.status || "No reported status"}</td><td>{s.count}</td></tr>)}</tbody></table></div>}
    {p.flows.length>0 ? <div className="acq-table-wrap"><table className="acq-table"><caption>Source activity received in the selected period</caption>
      <thead><tr><th>Source</th><th>First captured</th><th>Later revisions</th></tr></thead>
      <tbody>{p.flows.map(f=><tr key={f.system}><th>{systemNames[f.system]}</th><td>{f.firstBindings}</td><td>{f.revisions}</td></tr>)}</tbody></table></div>
      : <p>No lead source revisions were recorded for this market during the period.</p>}
    <p>First captures include imported history. A property can appear in several source records.</p>
    {p.decisions.length>0 && <div className="acq-table-wrap"><table className="acq-table"><caption>Workspace decisions for leads assigned to this market at cutoff</caption>
      <thead><tr><th>Date</th><th>Property</th><th>Decision</th><th>Owner and next action</th></tr></thead>
      <tbody>{p.decisions.map(d=><tr key={d.siteId+d.version}><td>{displayDate(d.at)}</td><th><Link className="text-link" href={"/acquisition?site="+d.siteId}>{d.name}</Link></th>
        <td>{decisions[d.decision]}</td><td>{[d.owner,d.next].filter(Boolean).join(" · ") || "Unassigned"}</td></tr>)}</tbody></table></div>}
    <h4>Capacity by need date</h4>
    {p.requirements.length>0 ? <div className="acq-table-wrap"><table className="acq-table"><caption>Platform requirements and evidenced supply</caption>
      <thead><tr><th>Use and unit</th><th>Need by</th><th>Status</th><th>Demand</th><th>Confirmed by date</th><th>Remaining gap</th></tr></thead>
      <tbody>{p.requirements.map(r=><tr key={JSON.stringify([r.use,r.unit,r.needBy])}><th>{r.use}<br/>{r.unit}</th><td>{displayDate(r.needBy)}</td><td>{r.status}</td>
        <td>{r.quantity ?? "Unknown"}</td><td>{r.confirmed}</td><td>{r.gap ?? "Unknown"}</td></tr>)}</tbody></table></div>
      : <p>No platform requirement had been recorded for this market by the cutoff.</p>}
    {p.references.length>0 && <div className="acq-table-wrap"><table className="acq-table"><caption>Published planning figures and arithmetic check</caption>
      <thead><tr><th>Source metric and period</th><th>Demand</th><th>Reported supply</th><th>Printed supply minus demand</th><th>Calculated</th><th>Check</th></tr></thead>
      <tbody>{p.references.map(r=>{const c=reconcilePlanningReference(r);return <tr key={JSON.stringify([r.source.url,r.metric,r.needBy])}>
        <th><a href={r.source.url} target="_blank" rel="noreferrer" className="text-link">{r.metric}</a><br/>{r.sourceUnit} · {displayDate(r.needBy)}</th>
        <td>{r.reportedGrossDemand ?? "Unknown"}</td><td>{r.reportedSupply ?? "Unknown"}</td><td>{r.reportedGapSupplyMinusDemand ?? "Unknown"}</td>
        <td>{c.difference ?? "Unknown"}</td><td>{c.result}</td></tr>;})}</tbody></table>
      <p>The published figures use the source’s own periods and definitions. Its effective date appears in the export when available.</p></div>}
    <h4>Coverage at cutoff</h4><p>{p.withoutPursuit} lead records without a pursuit · {p.unresolved} unidentified source records · {p.uncertified} source records awaiting a historical checkpoint · {p.conflictingMarket} sites excluded from market decision totals because attribution is uncertain.</p>
  </>;
}

export default function MarketReviewPack({market,start,end}:{market:string;start:string;end:string}) {
  const [request,setRequest]=useState<{market:string;start:string;end:string;attempt:number}|null>(null);
  const [result,setResult]=useState<{attempt:number;pack?:MarketPack;error?:string}|null>(null);
  const selected=Boolean(request && request.market===market && request.start===start && request.end===end);
  const ready=selected && request?.attempt===result?.attempt;
  useEffect(()=>{
    if (!request || !selected) return;
    const controller=new AbortController();
    const {attempt}=request;
    const params=new URLSearchParams({view:"market-pack",market:request.market,start:request.start,end:request.end});
    async function read() {
      const response=await fetch("/api/acquisition/report?"+params,{cache:"no-store",signal:controller.signal});
      if (!response.ok) throw Error("The market pack could not be loaded.");
      const pack:MarketPack=await response.json();
      if (!controller.signal.aborted) setResult({attempt,pack});
    }
    read().catch(()=>{
      if (!controller.signal.aborted) setResult({attempt,error:"The market pack could not be loaded. Use Build market pack to retry."});
    });
    return ()=>controller.abort();
  },[request,selected]);
  const valid=Boolean(market && start && end && start<=end && end<=new Date().toISOString().slice(0,10));
  return <section aria-label="Market review pack"><h3>Market review pack</h3>
    <p>Choose a report market and dates above to compare source activity, reviewer decisions and capacity.</p>
    <button type="button" className="paper-btn" disabled={!valid || (selected && !ready)} onClick={()=>setRequest(prev=>({market,start,end,attempt:(prev?.attempt??0)+1}))}>Build market pack</button>
    {selected && !ready && <p role="status">Loading evidence for this period…</p>}
    {ready && result?.error && <p role="alert">{result.error}</p>}
    {ready && result?.pack && <PackTables pack={result.pack}/>}
  </section>;
}
