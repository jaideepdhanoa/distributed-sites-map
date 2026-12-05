"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import type { AcquisitionSite } from "@/lib/acquisition/serverTypes";
import { decisionReportCsv, periodDecisions } from "@/lib/acquisition/periodReport";
import type { ReportEvent } from "@/lib/acquisition/decisionReportStore";
import MarketReviewPack from "./MarketReviewPack";
import { decisions, displayDate } from "./presentation";

function utcDate(daysAgo: number) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() - daysAgo);
  return date.toISOString().slice(0,10);
}

export default function PilotReviewReport({ sites, canReviewMarketPack = false }: { sites: AcquisitionSite[]; canReviewMarketPack?:boolean }) {
  const [start, setStart] = useState(() => utcDate(6));
  const [end, setEnd] = useState(() => utcDate(0));
  const [market, setMarket] = useState("");
  const markets = useMemo(() => [...new Set(sites.map(site => site.market))].sort(), [sites]);
  const [result,setResult] = useState<{ key:string; rows:ReportEvent[]; error:string } | null>(null);
  const [reload,setReload] = useState(0);
  const requestKey = start + "/" + end + "/" + reload;
  useEffect(() => {
    if (!start || !end || start > end) return;
    const controller = new AbortController();
    async function load() {
      const params = new URLSearchParams({start,end});
      const rows:ReportEvent[] = [];
      while (!controller.signal.aborted) {
        const response = await fetch("/api/acquisition/report?" + params, {signal:controller.signal, cache:"no-store"});
        if (!response.ok) throw Error("Could not load the decision report.");
        const page = await response.json();
        rows.push(...page.events);
        if (!page.next) break;
        params.set("afterSite",page.next.siteId);
        params.set("afterVersion",String(page.next.version));
      }
      if (!controller.signal.aborted) setResult({key:requestKey,rows,error:""});
    }
    load().catch(() => {
      if (!controller.signal.aborted) setResult({key:requestKey,rows:[],error:"Could not load the decision report."});
    });
    return () => controller.abort();
  },[start,end,requestKey]);
  const events = useMemo(() => {
    if (result?.key !== requestKey) return [];
    const history = new Map<string, ReportEvent[]>();
    for (const event of result.rows) {
      const group = history.get(event.siteId) || [];
      group.push(event);
      history.set(event.siteId,group);
    }
    return periodDecisions(sites.map(s => ({...s, history:history.get(s.id) || []})),start,end,market);
  }, [sites,start,end,market,result,requestKey]);
  const valid = Boolean(start && end && start <= end);
  function download() {
    const url = URL.createObjectURL(new Blob([decisionReportCsv(events)], {type:"text/csv;charset=utf-8"}));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "acquisition-decisions-" + start + "-to-" + end + ".csv";
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return <section aria-label="Decisions for review period">
    <h3>Decisions for review period</h3>
    <p>Decision dates, reviewers and next actions come from the recorded history. This list uses each lead’s current name and market.</p>
    <div className="acq-filters">
      <label>From (UTC)<input className="field" type="date" value={start} max={end} onChange={e=>setStart(e.target.value)} /></label>
      <label>Through (UTC)<input className="field" type="date" value={end} min={start} onChange={e=>setEnd(e.target.value)} /></label>
      <label>Report market<select className="secondary" value={market} onChange={e=>setMarket(e.target.value)}>
        <option value="">All markets</option>{markets.map(m=><option key={m}>{m}</option>)}
      </select></label>
      <button className="paper-btn" type="button" onClick={download} disabled={!valid || !events.length}>Export decisions</button>
    </div>
    {!valid ? <p role="status">Choose a valid date range.</p> : result?.key !== requestKey ? <p role="status">Loading decision history…</p> : result.error ? <p role="alert">{result.error} <button className="text-link" type="button" onClick={()=>setReload(n=>n+1)}>Retry report</button></p> : events.length ? <>
      <p>{events.length} decision changes across {new Set(events.map(e=>e.siteId)).size} source records.</p>
      <div className="acq-table-wrap"><table className="acq-table"><caption>Recorded decisions</caption>
        <thead><tr>{["Date","Site","Decision","Reason","Owner and next action"].map(h=><th key={h}>{h}</th>)}</tr></thead>
        <tbody>{events.map(e=><tr key={e.siteId + "-" + e.version}><td>{displayDate(e.at)}</td>
          <th><Link className="text-link" href={"/acquisition?site=" + e.siteId}>{e.siteName}</Link></th>
          <td>{decisions[e.decision]}</td><td>{e.reason}</td><td>{[e.owner,e.nextStep,e.dueDate && displayDate(e.dueDate)].filter(Boolean).join(" · ") || "—"}</td>
        </tr>)}</tbody></table></div>
      </> : <p>No workspace decisions were recorded in this period.</p>}
    {canReviewMarketPack && <MarketReviewPack market={market} start={start} end={end}/>}
  </section>;
}
