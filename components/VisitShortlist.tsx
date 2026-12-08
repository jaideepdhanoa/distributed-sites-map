import { VisitAssessment, visitLabels as labels } from "./VisitAssessment";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef } from "react";
import { visitRecordHref } from "@/lib/selection/visitRecordLink";
import { rememberReviewPosition, restoreReviewPosition, setReviewFilter } from "@/lib/reviewNavigation";
import type { FiledReview } from "@/lib/selection/opportunity";
import type { SelectionRow } from "@/lib/selection/screen";
import type { VisitRecommendation } from "@/lib/selection/visitRecommendations";
import { isActiveChargingVisit, visitExport, visitGate, visitReadiness } from "@/lib/selection/visitShortlist";
import { sharedAcquisitionRows } from "@/lib/selection/sharedAcquisition";
import { VisitDates, useVisitRegister } from "./VisitBooking";

export type VisitResult={rows:SelectionRow[];filed?:FiledReview[];visitRecommendations?:VisitRecommendation[]};
const marketNames:Record<string,string>={PHX:"Phoenix",LAS:"Las Vegas",MIA:"Miami"};
export function ReviewViews({visits, query, sharedCount}:{visits:boolean; query:URLSearchParams; sharedCount?:number}) {
  function href(view:"shortlist"|"shared"|"visits"|"expansion") {
    const next = new URLSearchParams(view === "shortlist" ? {disposition:"Shortlist"} : {view});
    for (const key of ["market","scope","returnTo","q"]) {
      const value=query.get(key);
      if (value) next.set(key,value);
    }
    return "/selection-review?"+next;
  }
  return <nav className="visit-view-links" aria-label="Site review views">
    <a className="text-link" href={href("shared")} aria-current={query.get("view")==="shared" ? "page" : undefined}>Shared acquisition review{sharedCount != null && " ("+sharedCount+")"}</a>
    <a className="text-link" href={href("shortlist")} aria-current={!visits && query.get("view")!=="shared" && query.get("disposition")==="Shortlist" ? "page" : undefined}>Acquisition shortlist</a>
    <a className="text-link" href={href("expansion")} aria-current={query.get("view")==="expansion" ? "page" : undefined}>Pipeline expansion review</a>
    <a className="text-link" href={href("visits")} aria-current={visits ? "page" : undefined}>Visit recommendations</a>
  </nav>;
}


type RegisterState=ReturnType<typeof useVisitRegister>;
function VisitCard({row,recommendation:r,origin,coordination}:{row:SelectionRow;recommendation:VisitRecommendation;origin:string;coordination:RegisterState}) {
  const record=visitRecordHref(row,origin);
  const visit=coordination.register?.visits[row.id],gate=visitGate(r,visit);
  const canDisplay=Boolean(coordination.register) || r.status==="hold";
  return <article className="visit-card" aria-labelledby={"name-"+row.id}>
    <header><div><small>{marketNames[row.city] || row.city} · {row.id}</small>
      <h2 id={"name-"+row.id}><a className="text-link" href={record}>{row.name}</a></h2></div>
      <strong className={"visit-state "+r.status}>{labels[r.status]}{r.rank!=null && " · #"+r.rank+" in market"}</strong></header>
    <VisitAssessment row={row} recommendation={r} origin={origin}/>
    <h3>Visit coordination</h3>
    <p><b>Booking readiness</b> · {canDisplay ? gate.status : coordination.failed ? "Unavailable" : "Loading…"}</p>
    {canDisplay && gate.reason!==r.nextCheck && <p>{gate.reason}</p>}
    {coordination.register && <VisitDates visit={visit}/>}
    <p><a className="paper-btn" href={record}>Open site visit</a></p>
  </article>;
}

export default function VisitShortlist({data,error,retry,back}:{data:VisitResult|null;error:boolean;retry:()=>void;back:string}) {
  const params=useSearchParams(),pane=useRef<HTMLElement>(null),coordination=useVisitRegister();
  useEffect(()=>{if(data)restoreReviewPosition(pane.current);},[data]);
  const picked=params.get("cohort");
  const cohort=picked==="plans" || picked==="all" ? "all" : picked==="charging" ? "charging" : picked && Object.hasOwn(labels,picked) ? picked : "recommended";
  const market=params.get("market") || "",status=params.get("readiness") || "",choice=params.get("choice") || "",query=params.get("q")?.trim() || "";
  const scope=params.has("scope") ? new Set(params.get("scope")?.split("|")) : null;
  const all=data?.visitRecommendations ?? [],sites=new Map(data?.rows.map(row=>[row.id,row]));
  const markets=[...new Set(all.map(site=>site.city))].sort();
  const screened=all.filter(rec=>(!scope || scope.has(rec.siteId)) && (!market || rec.city===market)
    && (cohort!=="charging" || isActiveChargingVisit(sites.get(rec.siteId))));
  const filtered=screened.flatMap(rec=>{
    const row=sites.get(rec.siteId);
    if(!row?.financeVisible || cohort!=="all" && cohort!=="charging" && rec.status!==cohort)return [];
    const visit=coordination.register?.visits[row.id];
    if(choice && (!coordination.register || (visit?.choice?.decision ?? "To decide")!==choice))return [];
    if(status && (!coordination.register || visitGate(rec,visit).status!==status))return [];
    if(query && ![row.name,row.review?.name,row.id].join(" ").toLowerCase().includes(query.toLowerCase()))return [];
    return [{row,recommendation:rec}];
  });
  function download() {
    const file=new Blob([visitExport(filtered,coordination.register?.visits,location.origin)],{type:"text/csv;charset=utf-8"});
    const url=URL.createObjectURL(file),anchor=document.createElement("a");
    anchor.href=url;anchor.download="visit-recommendations.csv";anchor.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  return <main ref={pane} className="space-review-page shortlist-page visit-page">
    <a className="text-link" href={back}>← Pipeline list</a><ReviewViews visits query={new URLSearchParams(params.toString())} sharedCount={data ? sharedAcquisitionRows(data.rows,new URLSearchParams()).length : undefined}/>
    <header className="shortlist-intro"><h1>Visit recommendations</h1>
      <p>Every active site that qualifies for fieldwork appears here, ranked within its market. A visit can resolve a question about access, layout or operations. The acquisition shortlist shows which sites meet the investment criteria.</p></header>
    <div className="space-review-filters">
      <label>Visit list<select className="secondary" value={cohort} onChange={e=>setReviewFilter("cohort",e.target.value)}>
        <option value="recommended">Recommended</option><option value="charging">Active charging Pipeline</option>
        <option value="all">All reviewed Pipeline tracks</option>
        <option value="evidence-needed">Evidence needed</option><option value="hold">On hold</option></select></label>
      <label>Market<select className="secondary" value={market} onChange={e=>setReviewFilter("market",e.target.value)}><option value="">All markets</option>{markets.map(city=><option key={city} value={city}>{marketNames[city] || city}</option>)}</select></label>
      <label>Booking readiness<select className="secondary" disabled={!coordination.register} value={status} onChange={e=>setReviewFilter("readiness",e.target.value)}><option value="">Any readiness</option>{visitReadiness.map(s=><option key={s}>{s}</option>)}</select></label>
      <label>Visitor choice<select className="secondary" disabled={!coordination.register} value={choice} onChange={e=>setReviewFilter("choice",e.target.value)}><option value="">Any choice</option>{["To decide","Visit","Maybe","Pass"].map(s=><option key={s}>{s}</option>)}</select></label>
      <label>Find a site<input className="field" value={params.get("q") || ""} onChange={e=>setReviewFilter("q",e.target.value)} placeholder="Name or site ID"/></label>
    </div>
    {scope && <p>Limited to your pipeline selection. <button className="text-link" onClick={()=>setReviewFilter("scope","")}>Show all sites</button></p>}
    {coordination.failed && <p role="alert">Visit choices and booking records are unavailable. <button className="text-link" onClick={coordination.reload}>Retry visit records</button></p>}
    {error || data && !data.visitRecommendations ? <p role="alert">Visit recommendations are unavailable. <button className="text-link" onClick={retry}>Retry recommendations</button></p> :
      !data ? <p role="status">Loading visit recommendations…</p> : <>
        <div className="visit-results-heading"><p aria-live="polite">{filtered.length} {filtered.length===1?"site":"sites"} shown · {screened.length} screened</p>
          {filtered.length>0 && <button className="paper-btn" onClick={download}>Export these sites (CSV)</button>}</div>
        {!filtered.length && <p>{!coordination.register && (status || choice) ? "Visit records are required for these filters." : cohort==="recommended" ?
          "No sites meet the visit criteria in this selection." : "No sites match these filters."}
          {cohort!=="all" && <> <button className="text-link" onClick={()=>setReviewFilter("cohort","all")}>View all reviewed tracks</button></>}</p>}
        <ul className="shortlist-results">{filtered.map(({row,recommendation})=><li tabIndex={-1} id={row.id} key={row.id} onClick={()=>rememberReviewPosition(pane.current,row.id)}>
          <VisitCard row={row} recommendation={recommendation} origin={"/selection-review?"+params+"#"+row.id} coordination={coordination}/></li>)}</ul>
      </>}
  </main>;
}
