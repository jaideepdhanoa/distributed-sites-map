"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import type { AcquisitionSite } from "@/lib/acquisition/serverTypes";
import { decisionReportCsv, periodDecisions } from "@/lib/acquisition/periodReport";
import { decisions, displayDate } from "./presentation";

function utcDate(daysAgo: number) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() - daysAgo);
  return date.toISOString().slice(0,10);
}

export default function PilotReviewReport({ sites }: { sites: AcquisitionSite[] }) {
  const [start, setStart] = useState(() => utcDate(6));
  const [end, setEnd] = useState(() => utcDate(0));
  const [market, setMarket] = useState("");
  const markets = useMemo(() => [...new Set(sites.map(site => site.market))].sort(), [sites]);
  const events = useMemo(() => periodDecisions(sites,start,end,market), [sites,start,end,market]);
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
    <p>Workspace decisions recorded during the period. Each change retains its reviewer, reason and next action.</p>
    <div className="acq-filters">
      <label>From (UTC)<input className="field" type="date" value={start} max={end} onChange={e=>setStart(e.target.value)} /></label>
      <label>Through (UTC)<input className="field" type="date" value={end} min={start} onChange={e=>setEnd(e.target.value)} /></label>
      <label>Report market<select className="secondary" value={market} onChange={e=>setMarket(e.target.value)}>
        <option value="">All markets</option>{markets.map(m=><option key={m}>{m}</option>)}
      </select></label>
      <button className="paper-btn" type="button" onClick={download} disabled={!valid || !events.length}>Export decisions</button>
    </div>
    {!valid ? <p role="status">Choose a valid date range.</p> : events.length ? <>
      <p>{events.length} decision changes across {new Set(events.map(e=>e.siteId)).size} source records.</p>
      <div className="acq-table-wrap"><table className="acq-table"><caption>Recorded decisions</caption>
        <thead><tr>{["Date","Site","Decision","Reason","Owner and next action"].map(h=><th key={h}>{h}</th>)}</tr></thead>
        <tbody>{events.map(e=><tr key={e.siteId + "-" + e.version}><td>{displayDate(e.at)}</td>
          <th><Link className="text-link" href={"/acquisition?site=" + e.siteId}>{e.siteName}</Link></th>
          <td>{decisions[e.decision]}</td><td>{e.reason}</td><td>{[e.owner,e.nextStep,e.dueDate && displayDate(e.dueDate)].filter(Boolean).join(" · ") || "—"}</td>
        </tr>)}</tbody></table></div>
      </> : <p>No workspace decisions were recorded in this period.</p>}
  </section>;
}
