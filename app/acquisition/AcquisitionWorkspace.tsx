"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AcquisitionSite } from "@/lib/acquisition/serverTypes";
import { screenAcquisition, screeningUseLabels, screeningUses } from "@/lib/acquisition/screening";
import SiteWorkspaceNav from "@/components/SiteWorkspaceNav";
import { loadAcquisitionPage, loadSourceHistory } from "./clientRead";
import RagHistory from "./RagHistory";
import PilotReviewReport from "./PilotReviewReport";
import CapacityWorkspace from "./CapacityWorkspace";
import PortfolioMap from "./PortfolioMap";
import AcquisitionPropertySearch from "./AcquisitionPropertySearch";
import "./acquisitionWorkbench.css";
import SiteDetail from "./SiteDetail";
import EvidenceForm from "./EvidenceForm";
import { decisions, displayDate, isFirstPass, siteStatus, type Mutate } from "./presentation";

interface WorkspaceData { nativeDetail?: AcquisitionSite; sites: AcquisitionSite[]; canDecide: boolean; canAddEvidence: boolean; canReadPrivateSources: boolean; }

function reviewedSources(site: AcquisitionSite, native: AcquisitionSite["sources"]) {
  const group = site.surveyPrimary;
  const latest = site.sources.find(source => source.surveySourceSiteId === group?.latestSiteId && source.surveySourceSiteId);
  if (!group || !latest) return native;
  return [latest, ...native.map(source => source.sourceSystem === "gmail" && source.sourceKey === group.originalSourceKey && source.isCurrent
    ? { ...source, isCurrent: false } : source)];
}

type PropertyContext={siteId:string;placeId:string;referrals:{siteId:string;name:string;market:string}[]};

export default function AcquisitionWorkspace({ property }: { property?:PropertyContext }) {
  const params = useSearchParams();
  const router = useRouter();
  const [data, setData] = useState<WorkspaceData | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const pendingRead = useRef<AbortController | null>(null);
  const [loadedHistory,setLoadedHistory] = useState<{id:string;version:number;sources:AcquisitionSite["sources"];history:AcquisitionSite["history"]}|null>(null);
  const [historyIssue,setHistoryIssue] = useState("");

  // The source-history relationship editor searches all permitted referrals.
  const siteId = property?.siteId || params.get("site");
  const singleSite=params.get("section")==="history" ? undefined : property?.siteId;
  const read = useCallback(async () => {
    pendingRead.current?.abort();
    const control = new AbortController();
    pendingRead.current = control;
    try {
      const sites = new Map<string,AcquisitionSite>();
      const cursors = new Set<string>();
      let cursor: string | null = null;
      let first: WorkspaceData | undefined;
      do {
        const page = await loadAcquisitionPage(cursor,control.signal,singleSite);
        if (!first) first = page;
        if (first.canReadPrivateSources !== page.canReadPrivateSources || first.canDecide !== page.canDecide || first.canAddEvidence !== page.canAddEvidence) {
          setData(null);
          throw Error("Your acquisition access changed. Reload to see the current records.");
        }
        // A busy property may have more current sources than the queue preview.
        // Resolve those few properties before calculating conflicts, deadlines or market totals.
        for (let offset=0; offset<page.sites.length; offset+=4) {
          const complete = await Promise.all(page.sites.slice(offset,offset+4).map(async site=>{
            if (!page.canReadPrivateSources || (site.currentSourceCount ?? 0) <= site.sources.filter(s=>s.isCurrent).length) return site;
            const detail = await loadSourceHistory(site.id,site.version,control.signal);
            return {...site,sources:reviewedSources(site,detail.sources).filter(s=>s.isCurrent)};
          }));
          for (const site of complete) sites.set(site.id,site);
        }
        cursor = page.nextCursor || null;
        if (cursor && cursors.has(cursor)) throw Error("The next page could not be verified. Retry loading the records.");
        if (cursor) cursors.add(cursor);
      } while (cursor);
      // A reviewed submission still opens at its native URL after it leaves the actionable list.
      let nativeDetail: AcquisitionSite | undefined;
      if (!singleSite && first?.canReadPrivateSources && siteId && !sites.has(siteId)) {
        const direct = await loadAcquisitionPage(null, control.signal, siteId);
        if (!direct.canReadPrivateSources || first.canDecide !== direct.canDecide || first.canAddEvidence !== direct.canAddEvidence) {
          setData(null);
          throw Error("Your acquisition access changed. Reload to see the current records.");
        }
        nativeDetail = direct.sites.find(site => site.id === siteId);
      }
      if (!control.signal.aborted) { setData({...first!,sites:[...sites.values()],nativeDetail}); setError(""); }
    } catch(err) {
      if (control.signal.aborted) return;
      if (err instanceof Error && err.name === "AccessError") {setData(null);setLoadedHistory(null);}
      throw err;
    }
  }, [singleSite,siteId]);
  const reload = useCallback(() => {
    read().catch((err: Error) => setError(err.message));
  }, [read]);
  useEffect(() => { reload(); return () => pendingRead.current?.abort(); }, [reload]);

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
    if (property) next.delete("referral");
    for (const [key, value] of Object.entries(changes)) { if (value) next.set(key, value); else next.delete(key); }
    return next.size ? "/acquisition?" + next : "/acquisition";
  }
  function filter(key: string, value: string) {
    router.replace(href({ [key]: value, site: null, page:null }), { scroll: false });
  }
  const pageNumber = Math.max(1, Number.parseInt(params.get("page") || "1",10) || 1);
  const projectReviewer = Boolean(data?.sites.some(s=>s.projectReview));
  const defaultState = data?.canReadPrivateSources ? "active" : projectReviewer ? "project" : "leads";
  const market = params.get("market") || "", state = params.get("state") || defaultState;
  const view = params.get("view") || "inbox";
  const query = params.get("q") || "", use = params.get("use") || "", sort = params.get("sort") || "review";
  const all = data?.sites ?? [];
  const flagged = useMemo(() => new Map((data?.sites || []).filter(s => data?.canReadPrivateSources && (state === "conflicts" || state === "overdue" || isFirstPass(s))).map(s => {
    const screen = screenAcquisition(s);
    return [s.id, { late: screen.sla.status === "overdue", conflict: screen.criteria.some(c => c.state === "conflicting") }];
  })), [data,state]);
  const selected = all.find(s => s.id === siteId) ?? (data?.nativeDetail?.id === siteId ? data?.nativeDetail : undefined);
  const selectedVersion = selected?.version;
  const privateDetail = Boolean(siteId && selected && (data?.canReadPrivateSources || selected.projectReview));
  const [historyEpoch, setHistoryEpoch] = useState(0);
  useEffect(() => {
    if (!privateDetail || !siteId || selectedVersion === undefined) return;
    const control = new AbortController();
    setHistoryIssue("");
    loadSourceHistory(siteId,selectedVersion,control.signal).then(snapshot=>{
      if (!control.signal.aborted) setLoadedHistory({id:siteId,version:selectedVersion,...snapshot});
    }).catch((err:Error)=>{
      if (control.signal.aborted) return;
      setLoadedHistory(null);
      setHistoryIssue(err.message);
      if (err.name === "VersionError" || err.name === "AccessError") reload();
    });
    return ()=>control.abort();
  },[privateDetail,siteId,selectedVersion,historyEpoch,reload]);
  const readyHistory = privateDetail && loadedHistory?.id === siteId && loadedHistory?.version === selectedVersion;
  const detail: AcquisitionSite | undefined = selected && readyHistory && loadedHistory ? {
    ...selected,
    ...(selected.projectReview && loadedHistory.history[0] && {
      decision:loadedHistory.history[0].decision, reason:loadedHistory.history[0].reason, owner:loadedHistory.history[0].owner,
      nextStep:loadedHistory.history[0].nextStep, dueDate:loadedHistory.history[0].dueDate,
    }),
    sources:reviewedSources(selected,loadedHistory.sources), history:loadedHistory.history,
  } : selected;
  const leads = all.filter(s => s.recordKind === "lead");
  const markets = Array.from(new Set(all.map(s => s.market).filter(Boolean))).sort();
  const today = new Date().toISOString().slice(0,10);
  const scoped = all.filter(s => {
    if (market && s.market !== market) return false;
    if (use) {
      const categories: string[] = screeningUses(s.uses);
      if (use === "other" ? categories.length > 0 : !categories.includes(use)) return false;
    }
    if (state === "missing-address") return s.recordKind !== "example" && !s.address && matchesSearch(s,query);
    if (state === "active" && s.recordKind === "unresolved") return matchesSearch(s,query);
    if (state === "example" || state === "unresolved") {
      if (s.recordKind !== state) return false;
    } else {
      if (s.recordKind !== "lead") return false;
      const open = s.decision === "pursue" || s.decision === "hold" || (!s.decision && s.sourceLifecycle !== "closed" && s.sourceLifecycle !== "advanced");
      if (state === "active" && !open) return false;
      if (state === "owner" && (!open || s.owner)) return false;
      if (state === "due" && (!open || !s.dueDate || s.dueDate > today)) return false;
      if (state === "project" && !s.projectReview) return false;
      if (state === "pending" && !isFirstPass(s)) return false;
      if (state === "tracked" && !s.sources.some(source => source.isCurrent && source.sourceSystem === "sheets")) return false;
      if (state === "overdue" && !flagged.get(s.id)?.late) return false;
      if (state === "conflicts" && !flagged.get(s.id)?.conflict) return false;
      if (state in decisions && s.decision !== state) return false;
    }
    return matchesSearch(s,query);
  }).sort((a,b) => {
    if (sort === "name") return a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
    if (sort === "due") {
      const order = (a.dueDate || "9999").localeCompare(b.dueDate || "9999");
      if (order) return order;
    }
    return (sort === "review" ? Number(Boolean(a.decision)) - Number(Boolean(b.decision)) : 0) || b.updatedAt.localeCompare(a.updatedAt) || a.name.localeCompare(b.name);
  });

  const pageCount = Math.max(1,Math.ceil(scoped.length / 50)), currentPage = Math.min(pageCount,pageNumber);
  const visibleRows = scoped.slice((currentPage-1)*50,currentPage*50);
  function showAfterEvidence(id?: string) {
    setNotice("Evidence saved.");
    router.push(id ? "/properties/"+id+"?section=review" : "/acquisition");
  }
  const canPlanCapacity = Boolean(data?.canDecide && data.canReadPrivateSources);
  return <main className="acq-page"><div className="acq-wrap">
    <SiteWorkspaceNav current="acquisition" both/>
    <header className="acq-header"><h1>{property ? "Property workspace":"Site acquisition"}</h1>
      <div className="acq-tools acq-workbench-tools">
      <AcquisitionPropertySearch/>
      {data?.canAddEvidence && <Link className="paper-btn" href={href({view: "new", site: null})}>Add referral</Link>}
      <button type="button" className="text-link" onClick={async()=>{
        try {
          const response = await fetch("/api/logout",{method:"POST"});
          if (!response.ok) throw Error(); window.location.assign("/login");
        } catch { setError("Could not sign out. Please retry."); }
      }}>Sign out</button></div>
    </header>
    <nav className="acq-tabs" aria-label="Acquisition workspace">
      <Link className="text-link" aria-current={view === "inbox" && !siteId ? "page" : undefined} href={href({view: null,site: null,section:null})}>Intake</Link>
      <Link className="text-link" aria-current={view === "map" && !siteId ? "page" : undefined} href={href({view:"map",site:null,section:null,page:null})}>Property map</Link>
      <Link className="text-link" aria-current={view === "reports" || view === "rag-history" ? "page" : undefined} href={href({view: "reports",site: null,section:null})}>Market overview</Link>
      {canPlanCapacity && <Link className="text-link" aria-current={view === "capacity" ? "page" : undefined} href={href({ view:"capacity", site:null, pursuit:null, section:null })}>Capacity plan</Link>}
    </nav>
    {property && property.referrals.length>1 && <nav className="acq-tabs" aria-label="Referrals at this property">{property.referrals.map(item=>
      <Link key={item.siteId} className="text-link" aria-current={item.siteId===siteId ? "page":undefined}
        href={"/properties/"+property.placeId+"?"+new URLSearchParams({referral:item.siteId})}>{item.name}</Link>)}</nav>}
    {data && !data.canReadPrivateSources && <p className="acq-meta">{projectReviewer ? "Project review access · Open a project referral to see its source and record a first decision." : "Summary access · Source documents, private evidence and decision entry require additional access."}</p>}
    {error && <div className="acq-alert" role="alert">{error} <button className="text-link" type="button" onClick={reload}>Retry</button></div>}
    {notice && <p className="acq-notice" role="status">{notice}</p>}
    {!data && !error && <p role="status">Loading intake records…</p>}
    {data && (siteId ? detail ? privateDetail && historyIssue ? <div role="alert" className="acq-alert">{historyIssue} <button type="button" className="text-link" onClick={()=>setHistoryEpoch(n=>n+1)}>Retry history</button> · <Link className="text-link" href={href({site:null})}>Return to intake</Link></div>
      : privateDetail && !readyHistory && loadedHistory?.id !== siteId ? <p role="status">Loading this property's evidence…</p>
      : <SiteDetail propertyPage={!!property} key={detail.id} site={detail} nativeSources={readyHistory && loadedHistory ? loadedHistory.sources : []} sites={all} reload={reload} canDecide={Boolean((data.canDecide || detail.projectReview) && readyHistory)}
      canReadSources={Boolean(data.canReadPrivateSources || detail.projectReview)} canReadPrivateSources={data.canReadPrivateSources} canAddEvidence={data.canAddEvidence && Boolean(readyHistory)} mutate={mutate} back={href({site:null,section:null})} backLabel={view==="map"?"Property map":"Intake results"} /> :
      <p>Record unavailable. <Link className="text-link" href={href({site:null})}>Return to intake</Link></p>
      : view === "new" ? data.canAddEvidence ? <EvidenceForm mutate={mutate} onSaved={showAfterEvidence} existingSites={all}/> : <p>Only authorized contributors can add referrals.</p>
      : view === "capacity" ? canPlanCapacity ? <CapacityWorkspace initialPursuit={params.get("pursuit")}/> : <p>This view requires acquisition reviewer access.</p>
      : view === "rag-history" ? canPlanCapacity ? <RagHistory /> : <p>This view requires full acquisition reviewer access.</p>
      : view === "reports" ? <MarketOverview historyAccess={canPlanCapacity} detailed={data.canReadPrivateSources} leads={leads} href={href} />
      : <section className="acq-inbox" aria-label={view==="map"?"Property map":"Intake"}>
        <div className="acq-heading"><h2>{view==="map"?"Property map":"Intake"}</h2><span>{scoped.length} matching</span></div>
        <div className="acq-filters">
          <form className="acq-search" key={query} onSubmit={e=>{ e.preventDefault(); filter("q", String(new FormData(e.currentTarget).get("q")||"")); }}>
            <label>Find a site<input type="search" name="q" className="field" defaultValue={query} placeholder="Name, address or owner" /></label>
            <button className="paper-btn" type="submit">Search</button>
          </form>
          <label>Market<select aria-label="Market" className="secondary" value={market} onChange={e=>filter("market",e.target.value)}>
            <option value="">All markets</option>{markets.map(m=><option key={m}>{m}</option>)}</select></label>
          <label>Intended use<select className="secondary" value={use} onChange={e=>filter("use",e.target.value)}>
            <option value="">All uses</option>{Object.entries(screeningUseLabels).map(([key,label])=><option key={key} value={key}>{label}</option>)}<option value="other">Other or unspecified</option>
          </select></label>
          <label>Status<select aria-label="Status" className="secondary" value={state} onChange={e=>filter("state",e.target.value)}>
            <option value="leads">All leads</option>{projectReviewer && <option value="project">Project referrals</option>}{data.canReadPrivateSources && <><option value="active">Open intake and pursuits</option><option value="pending">New referrals</option><option value="owner">Open without an owner</option><option value="due">Next action due</option><option value="missing-address">Street address needed</option><option value="tracked">Tracked opportunities</option><option value="overdue">First decision past due</option><option value="conflicts">Conflicting evidence</option></>}
            {data.canReadPrivateSources && Object.entries(decisions).map(([k,v])=><option value={k} key={k}>{v}</option>)}
            <option value="unresolved">Needs identification</option><option value="example">Examples</option>
          </select></label>
        </div>
        <div className="acq-heading">
          <label>Order by<select className="secondary" value={sort} onChange={e=>filter("sort",e.target.value)}>
            <option value="review">Review status, then recent</option><option value="recent">Recently updated</option>
            {data.canReadPrivateSources && <option value="due">Next action date</option>}<option value="name">Property name</option>
          </select></label>
          {(market || state !== defaultState || query || use || sort !== "review") && <Link className="text-link" href={view==="map"?"/acquisition?view=map":"/acquisition"}>Clear filters</Link>}
        </div>
        {view==="map" ? <PortfolioMap sites={scoped}/> : <>{scoped.length ? <ul className="acq-rows">{visibleRows.map(s=>
          <li key={s.id}><div><Link className="acq-record-link" href={href({site:s.id,section:null})}>{s.name}</Link>
            <p>{[s.market, s.address !== s.name && s.address, s.uses.join(", ")].filter(Boolean).join(" · ")}</p>
            {(data.canReadPrivateSources || s.projectReview) && <Link className="text-link" aria-label={"Property evidence for "+s.name} href={"/properties/"+s.id}>Property evidence</Link>}
          </div>
            <div className="acq-row-state"><b>{siteStatus(s)}</b>{flagged.get(s.id)?.late && <small>First decision past due</small>}{flagged.get(s.id)?.conflict && <small>Conflicting evidence</small>}{data.canReadPrivateSources && <span>{s.owner || "Unassigned"}</span>}</div>
            {data.canReadPrivateSources && <div className="acq-row-next"><span>{s.nextStep || "Next step open"}</span>{s.dueDate && <small>Due {displayDate(s.dueDate)}</small>}</div>}
          </li>)}</ul> : <div className="acq-empty"><h3>{all.length ? "No matching records" : "No referrals yet"}</h3>
            <p>{all.length ? "Change the market, intended use, status or search." : "Referrals appear here when a source is imported or a team member adds one."}</p></div>}
        {pageCount>1 && <nav className="acq-pagination" aria-label="Intake pages">
          {currentPage>1 && <Link className="paper-btn" href={href({page:String(currentPage-1)})}>Previous</Link>}
          <span>Page {currentPage} of {pageCount}</span>
          {currentPage<pageCount && <Link className="paper-btn" href={href({page:String(currentPage+1)})}>Next</Link>}
        </nav>}</>}
      </section>)}
  </div></main>;
}
function matchesSearch(site: AcquisitionSite, query: string) {
  return [site.name, site.market, site.address, site.owner, ...site.uses].join(" ").toLowerCase().includes(query.trim().toLowerCase());
}

function MarketOverview({leads,href,detailed,historyAccess}:{detailed:boolean;historyAccess:boolean;leads:AcquisitionSite[];href:(c:Record<string,string|null>)=>string}) {
  const markets = Array.from(new Set(leads.map(s=>s.market))).sort();
  if (!detailed) return <section><h2>Market overview</h2><div className="acq-table-wrap"><table className="acq-table">
    <caption>Visible source records by market</caption><thead><tr><th>Market</th><th>Identified leads</th></tr></thead>
    <tbody>{markets.map(m=><tr key={m}><th><Link className="text-link" href={href({view:null,market:m,state:"leads",q:null,use:null,page:null,sort:null,section:null})}>{m}</Link></th><td>{leads.filter(s=>s.market===m).length}</td></tr>)}</tbody>
  </table></div></section>;
  const pending = leads.filter(isFirstPass);
  return <section><h2>Market overview</h2><div className="acq-metrics">
    <div><strong>{leads.length}</strong><span>Identified leads</span></div>
    <div><strong>{pending.length}</strong><span>New referrals</span></div>
    <div><strong>{leads.filter(s=>s.decision==="pursue").length}</strong><span>Pursue</span></div>
    <div><strong>{leads.filter(s=>!s.owner && s.decision!=="pass" && s.sourceLifecycle!=="closed" && s.sourceLifecycle!=="advanced").length}</strong><span>Open without owner</span></div>
  </div>
  {markets.length ? <div className="acq-table-wrap"><table className="acq-table"><caption>Decisions by market</caption><thead><tr>{["Market","New referrals","Other imported","Pursue","Hold","Pass"].map(s=><th key={s}>{s}</th>)}</tr></thead>
    <tbody>{markets.map(m=>{const sites=leads.filter(s=>s.market===m); return <tr key={m}><th><Link className="text-link" href={href({view:null,market:m,state:"leads",q:null,use:null,page:null,sort:null,section:null})}>{m}</Link></th>
      <td>{sites.filter(isFirstPass).length}</td><td>{sites.filter(s=>!s.decision && !isFirstPass(s)).length}</td>
      {(["pursue","hold","pass"] as const).map(d=><td key={d}>{sites.filter(s=>s.decision===d).length}</td>)}</tr>;})}</tbody></table></div>
    : <p>No identified leads are available for reporting.</p>}
    {historyAccess && <p><Link className="text-link" href={href({view:"rag-history",site:null})}>Historical RAG changes</Link></p>}
    <PilotReviewReport sites={leads} canReviewMarketPack={historyAccess}/>
  </section>;
}
