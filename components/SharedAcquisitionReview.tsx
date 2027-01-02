import { amounts } from "@/lib/charging/model";
import { workingEconomicsHref } from "@/lib/charging/evidence";
import { setReviewFilter } from "@/lib/reviewNavigation";
import { sharedAcquisitionRows } from "@/lib/selection/sharedAcquisition";
import { workingDrawingHref } from "@/lib/spaces/reviewLink";
import { ReviewViews, type VisitResult } from "./VisitShortlist";
import AppChrome from "./AppChrome";

export default function SharedAcquisitionReview({data,error,retry,back,query}:{
  data: VisitResult | null; error:boolean; retry:()=>void; back:string; query:URLSearchParams;
}) {
  const all = sharedAcquisitionRows(data?.rows ?? [],new URLSearchParams());
  const filtered = sharedAcquisitionRows(data?.rows ?? [],query);
  const exportQuery = new URLSearchParams(query);
  exportQuery.set("format","shared-csv");
  const origin = "/selection-review?"+query;
  return <main className="space-review-page shortlist-page">
    <AppChrome current="shortlist" />
    <a className="text-link" href={back}>{back.includes("view=list") ? "← Pipeline list" : "← Map"}</a>
    <ReviewViews visits={false} query={query} sharedCount={data ? all.length : undefined}/>
    <header className="shortlist-intro"><h1>Shared acquisition review</h1>
      <p>The discussion order, parcel drawings and purchase assumptions used in the shared handout. Each cost is per completed charge at the stated utility allowance.</p>
    </header>
    {error ? <p role="alert">The shared review could not be loaded. <button className="text-link" onClick={retry}>Retry</button></p> :
      !data ? <p role="status">Loading shared layouts…</p> : <>
        <div className="space-review-filters">
          <label>Market<select className="secondary" value={query.get("market") ?? ""} onChange={e=>setReviewFilter("market",e.target.value)}>
            <option value="">All markets</option>{[...new Set(all.map(site=>site.row.city))].sort().map(city=><option key={city}>{city}</option>)}
          </select></label>
          <label>Find a site<input className="field" value={query.get("q") ?? ""} placeholder="Name or site ID" onChange={e=>setReviewFilter("q",e.target.value)}/></label>
        </div>
        {query.has("scope") && <p>Limited to your pipeline selection. <button className="text-link" onClick={()=>setReviewFilter("scope","")}>Show all sites</button></p>}
        <div className="visit-results-heading"><p aria-live="polite">{filtered.length} of {all.length} shared properties</p>
          {filtered.length>0 && <a className="paper-btn" href={"/api/data/selection-review?"+exportQuery}>Download review (CSV)</a>}</div>
        {!filtered.length && <p>{all.length ? "No shared properties match these filters." : "No active acquisition layouts have been filed for this review."}</p>}
        {filtered.length>0 && <ol className="shortlist-results">{filtered.map(({row,filed,working,name,status,reason,siteUrl}) => {
          const from = origin+"#"+row.id;
          const record = new URL(siteUrl,"https://local.invalid");
          record.searchParams.set("returnTo",from);
          return <li key={row.id} id={row.id}><article className="shortlist-card">
            <header className="shortlist-summary"><div className="shortlist-identity">
              <small>Review order {filed.order} · {row.city}</small>
              <h2><a href={record.pathname+record.search}>{name}</a></h2>
              <small>Modeled purchase · {amounts(filed.price)}</small>
            </div>
            <dl className="shortlist-metrics">
              <div><dt>{working?.drawingAvailable ? "Drawn stalls" : "Filed stalls"}</dt><dd>{filed.stalls}</dd><small>{working?.support ? working.support+" fit" : "Needs review"}</small></div>
              <div><dt>Base / charge</dt><dd>{working?.baseCost == null ? amounts(null,2) : <a className="text-link" href={workingEconomicsHref(row.id,filed.mixId,from,working?.layoutRevision)}>{amounts(working.baseCost,2)}</a>}</dd><small>{amounts(filed.baseUtility)} utility</small></div>
              <div><dt>Higher / charge</dt><dd>{amounts(working?.higherCost ?? null,2)}</dd><small>{filed.higherUtility==null ? "+50% estimate · "+amounts(filed.baseUtility*1.5)+" utility" : amounts(filed.higherUtility)+" utility"}</small></div>
            </dl></header>
            <p>{filed.condition}</p>
            {status==="needs-review" && <p><b>Needs review</b> · {reason}</p>}
            {row.visitHold && <p><b>Before booking</b> · {row.visitHold}</p>}
            <p className="shared-review-links">{working?.drawingAvailable && <a className="text-link" href={workingDrawingHref(row.id,filed.mixId,from,working.layoutRevision)}>Open parcel drawing</a>}
              <a className="text-link" href={workingEconomicsHref(row.id,filed.mixId,from,working?.layoutRevision)}>View cost assumptions</a>
              <a className="text-link" href={filed.source} target="_blank" rel="noreferrer">Source · {filed.asOf} ↗</a></p>
          </article></li>;
        })}</ol>}
      </>}
  </main>;
}
