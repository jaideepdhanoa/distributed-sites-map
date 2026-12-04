"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AcquisitionSite } from "@/lib/acquisition/serverTypes";
import { screenAcquisition } from "@/lib/acquisition/screening";
import PilotReviewReport from "./PilotReviewReport";
import SiteDetail from "./SiteDetail";
import EvidenceForm from "./EvidenceForm";
import { decisions, displayDate, isFirstPass, siteStatus, type Mutate } from "./presentation";

interface WorkspaceData { sites: AcquisitionSite[]; canDecide: boolean; canAddEvidence: boolean; canReadPrivateSources: boolean; }

export default function AcquisitionWorkspace({ shared }: { shared:boolean }) {
  const params = useSearchParams();
  const router = useRouter();
  const [data, setData] = useState<WorkspaceData | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const revision = useRef(0);

  const read = useCallback(async () => {
    const sequence = ++revision.current;
    const response = await fetch("/api/acquisition", { cache: "no-store" });
    if (!response.ok) {
      if (sequence === revision.current && (response.status === 401 || response.status === 403)) setData(null);
      throw new Error(response.status === 401 ? "Sign in again to open acquisition." : response.status === 403 ? "This account does not have acquisition access." : "The acquisition records could not be loaded.");
    }
    const next: WorkspaceData = await response.json();
    if (sequence === revision.current) { setData(next); setError(""); }
  }, []);
  const reload = useCallback(() => {
    read().catch((err: Error) => setError(err.message));
  }, [read]);
  useEffect(() => { reload(); return () => { revision.current++; }; }, [reload]);

  const mutate: Mutate = async (endpoint, body, key) => {
    const res = await fetch("/api/acquisition/" + endpoint, {
      method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": key }, body: JSON.stringify(body),
    });
    const result = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 409) { await read(); throw Error("This record changed. Review its current evidence and submit again."); }
      if (res.status === 401 || res.status === 403) reload();
      throw Error(typeof result.error === "string" ? result.error : "The change could not be saved.");
    }
    try { await read(); } catch { throw Error("The update was received. Retry to verify it against the saved record."); }
    return result;
  };

  function href(changes: Record<string, string | null>) {
    const next = new URLSearchParams(params.toString());
    for (const [key, value] of Object.entries(changes)) { if (value) next.set(key, value); else next.delete(key); }
    return next.size ? "/acquisition?" + next : "/acquisition";
  }
  function filter(key: string, value: string) {
    router.replace(href({ [key]: value, site: null, page:null }), { scroll: false });
  }
  const pageNumber = Math.max(1, Number.parseInt(params.get("page") || "1",10) || 1);
  const siteId = params.get("site"), market = params.get("market") || "", state = params.get("state") || (data?.canReadPrivateSources ? "pending" : "leads");
  const view = params.get("view") || "inbox";
  const query = params.get("q") || "";
  const all = data?.sites ?? [];
  const flagged = useMemo(() => new Map((data?.sites || []).filter(s => data?.canReadPrivateSources && (state === "conflicts" || state === "overdue" || isFirstPass(s))).map(s => {
    const screen = screenAcquisition(s);
    return [s.id, { late: screen.sla.status === "overdue", conflict: screen.criteria.some(c => c.state === "conflicting") }];
  })), [data,state]);
  const selected = siteId ? all.find(s => s.id === siteId) : undefined;
  const leads = all.filter(s => s.recordKind === "lead");
  const markets = Array.from(new Set(all.map(s => s.market).filter(Boolean))).sort();
  const scoped = all.filter(s => {
    if (market && s.market !== market) return false;
    if (state === "example" || state === "unresolved") {
      if (s.recordKind !== state) return false;
    } else {
      if (s.recordKind !== "lead") return false;
      if (state === "pending" && !isFirstPass(s)) return false;
      if (state === "tracked" && !s.sources.some(source => source.isCurrent && source.sourceSystem === "sheets")) return false;
      if (state === "overdue" && !flagged.get(s.id)?.late) return false;
      if (state === "conflicts" && !flagged.get(s.id)?.conflict) return false;
      if (state in decisions && s.decision !== state) return false;
    }
    return [s.name, s.market, s.address, s.owner, ...s.uses].join(" ").toLowerCase().includes(query.trim().toLowerCase());
  }).sort((a,b) => Number(Boolean(a.decision)) - Number(Boolean(b.decision)) || b.updatedAt.localeCompare(a.updatedAt) || a.name.localeCompare(b.name));

  const pageCount = Math.max(1,Math.ceil(scoped.length / 50)), currentPage = Math.min(pageCount,pageNumber);
  const visibleRows = scoped.slice((currentPage-1)*50,currentPage*50);
  function showAfterEvidence(id?: string) {
    setNotice("Evidence saved.");
    router.push(href({view: null, site: id || null, state: null, market: null, q: null}));
  }
  return <main className="acq-page"><div className="acq-wrap">
    <header className="acq-header"><div>{shared && <a className="text-link" href="/">← Distributed Sites</a>}<h1>Site acquisition</h1></div>
      <div className="acq-tools">
      {data?.canAddEvidence && <Link className="paper-btn" href={href({view: "new", site: null})}>Add referral</Link>}
      <button type="button" className="text-link" onClick={async()=>{
        try {
          const response = await fetch("/api/logout",{method:"POST"});
          if (!response.ok) throw Error(); window.location.assign("/login");
        } catch { setError("Could not sign out. Please retry."); }
      }}>Sign out</button></div>
    </header>
    <nav className="acq-tabs" aria-label="Acquisition workspace">
      <Link className="text-link" aria-current={view === "inbox" && !siteId ? "page" : undefined} href={href({view: null,site: null})}>Intake</Link>
      <Link className="text-link" aria-current={view === "reports" ? "page" : undefined} href={href({view: "reports",site: null})}>Market overview</Link>
    </nav>
    {data && !data.canReadPrivateSources && <p className="acq-meta">Summary access · Source documents, private evidence and decision entry require additional access.</p>}
    {error && <div className="acq-alert" role="alert">{error} <button className="text-link" type="button" onClick={reload}>Retry</button></div>}
    {notice && <p className="acq-notice" role="status">{notice}</p>}
    {!data && !error && <p role="status">Loading intake records…</p>}
    {data && (siteId ? selected ? <SiteDetail key={selected.id} site={selected} sites={all} reload={reload} canDecide={data.canDecide}
      canReadPrivateSources={data.canReadPrivateSources} canAddEvidence={data.canAddEvidence} mutate={mutate} back={href({site:null})} /> :
      <p>Record unavailable. <Link className="text-link" href={href({site:null})}>Return to intake</Link></p>
      : view === "new" ? data.canAddEvidence ? <EvidenceForm mutate={mutate} onSaved={showAfterEvidence} /> : <p>Only authorized contributors can add referrals.</p>
      : view === "reports" ? <MarketOverview detailed={data.canReadPrivateSources} leads={leads} href={href} />
      : <section className="acq-inbox" aria-label="Intake">
        <div className="acq-heading"><h2>Intake</h2><span>{scoped.length} matching</span></div>
        <div className="acq-filters">
          <form className="acq-search" key={query} onSubmit={e=>{ e.preventDefault(); filter("q", String(new FormData(e.currentTarget).get("q")||"")); }}>
            <label>Find a site<input type="search" name="q" className="field" defaultValue={query} placeholder="Name, address or owner" /></label>
            <button className="paper-btn" type="submit">Search</button>
          </form>
          <label>Market<select className="secondary" value={market} onChange={e=>filter("market",e.target.value)}>
            <option value="">All markets</option>{markets.map(m=><option key={m}>{m}</option>)}</select></label>
          <label>Status<select className="secondary" value={state} onChange={e=>filter("state",e.target.value)}>
            <option value="leads">All leads</option><option value="pending">New referrals</option><option value="tracked">Tracked opportunities</option><option value="overdue">Overdue first review</option><option value="conflicts">Conflicting evidence</option>
            {Object.entries(decisions).map(([k,v])=><option value={k} key={k}>{v}</option>)}
            <option value="unresolved">Needs identification</option><option value="example">Examples</option>
          </select></label>
        </div>
        {(market || state !== "pending" || query) && <Link className="text-link" href="/acquisition">Clear filters</Link>}
        {scoped.length ? <ul className="acq-rows">{visibleRows.map(s=>
          <li key={s.id}><div><Link className="acq-record-link" href={href({site:s.id})}>{s.name}</Link>
            <p>{[s.market, s.address !== s.name && s.address, s.uses.join(", ")].filter(Boolean).join(" · ")}</p></div>
            <div className="acq-row-state"><b>{siteStatus(s)}</b>{flagged.get(s.id)?.late && <small>First review overdue</small>}{flagged.get(s.id)?.conflict && <small>Conflicting evidence</small>}{data.canReadPrivateSources && <span>{s.owner || "Unassigned"}</span>}</div>
            {data.canReadPrivateSources && <div className="acq-row-next"><span>{s.nextStep || "Next step open"}</span>{s.dueDate && <small>Due {displayDate(s.dueDate)}</small>}</div>}
          </li>)}</ul> : <div className="acq-empty"><h3>{all.length ? "No matching records" : "No referrals yet"}</h3>
            <p>{all.length ? "Change the market, status or search." : "Referrals appear here when a source is imported or a team member adds one."}</p></div>}
        {pageCount>1 && <nav className="acq-pagination" aria-label="Intake pages">
          {currentPage>1 && <Link className="paper-btn" href={href({page:String(currentPage-1)})}>Previous</Link>}
          <span>Page {currentPage} of {pageCount}</span>
          {currentPage<pageCount && <Link className="paper-btn" href={href({page:String(currentPage+1)})}>Next</Link>}
        </nav>}
      </section>)}
  </div></main>;
}
function MarketOverview({leads,href,detailed}:{detailed:boolean;leads:AcquisitionSite[];href:(c:Record<string,string|null>)=>string}) {
  const markets = Array.from(new Set(leads.map(s=>s.market))).sort();
  if (!detailed) return <section><h2>Market overview</h2><div className="acq-table-wrap"><table className="acq-table">
    <caption>Visible source records by market</caption><thead><tr><th>Market</th><th>Identified leads</th></tr></thead>
    <tbody>{markets.map(m=><tr key={m}><th><Link className="text-link" href={href({view:null,market:m,state:"leads",q:null})}>{m}</Link></th><td>{leads.filter(s=>s.market===m).length}</td></tr>)}</tbody>
  </table></div></section>;
  const pending = leads.filter(isFirstPass);
  return <section><h2>Market overview</h2><div className="acq-metrics">
    <div><strong>{leads.length}</strong><span>Identified leads</span></div>
    <div><strong>{pending.length}</strong><span>New referrals</span></div>
    <div><strong>{leads.filter(s=>s.decision==="pursue").length}</strong><span>Pursue</span></div>
    <div><strong>{leads.filter(s=>!s.owner && s.decision!=="pass" && s.sourceLifecycle!=="closed" && s.sourceLifecycle!=="advanced").length}</strong><span>Open without owner</span></div>
  </div>
  {markets.length ? <div className="acq-table-wrap"><table className="acq-table"><caption>Decisions by market</caption><thead><tr>{["Market","New referrals","Other imported","Pursue","Hold","Pass"].map(s=><th key={s}>{s}</th>)}</tr></thead>
    <tbody>{markets.map(m=>{const sites=leads.filter(s=>s.market===m); return <tr key={m}><th><Link className="text-link" href={href({view:null,market:m,state:"leads",q:null})}>{m}</Link></th>
      <td>{sites.filter(isFirstPass).length}</td><td>{sites.filter(s=>!s.decision && !isFirstPass(s)).length}</td>
      {(["pursue","hold","pass"] as const).map(d=><td key={d}>{sites.filter(s=>s.decision===d).length}</td>)}</tr>;})}</tbody></table></div>
    : <p>No identified leads are available for reporting.</p>}
    <PilotReviewReport sites={leads}/>
  </section>;
}
