import { useSearchParams } from "next/navigation";
import { useEffect, useRef } from "react";
import { explanationUrl } from "@/lib/charging/evidence";
import { amounts } from "@/lib/charging/model";
import { pipelineCost } from "@/lib/charging/pipelineCost";
import { rememberReviewPosition, restoreReviewPosition, reviewLink, setReviewFilter } from "@/lib/reviewNavigation";
import type { FiledReview } from "@/lib/selection/opportunity";
import type { SelectionRow } from "@/lib/selection/screen";
import type { VisitRecommendation } from "@/lib/selection/visitRecommendations";
import { savedVisitCase, visitAreaEvidence, visitExport, visitGate, visitReadiness } from "@/lib/selection/visitShortlist";
import { VisitBooking, useVisitRegister } from "./VisitBooking";

export type VisitResult={rows:SelectionRow[];filed?:FiledReview[];visitRecommendations?:VisitRecommendation[]};
const marketNames:Record<string,string>={PHX:"Phoenix",LAS:"Las Vegas",MIA:"Miami"};
const labels={recommended:"Recommended", reserve:"Reserve","evidence-needed":"Evidence needed",hold:"On hold"} as const;
const supportLabels={supported:"Supported",conditional:"Conditional",drawn:"Aerial drawing"} as const;
const money=(value:number|null|undefined, digits=0)=>value==null ? "Unmodeled" : amounts(value,digits);
const ceiling=(value:number|null|undefined)=>value==null ? "Unmodeled" : value<0 ? "No feasible purchase price" : money(value);

export function ReviewViews({visits, query}:{visits:boolean; query:URLSearchParams}) {
  function href(isVisit:boolean) {
    const next = new URLSearchParams(isVisit ? {view:"visits"} : {disposition:"Shortlist"});
    for (const key of ["market","scope","returnTo","q"]) {
      const value=query.get(key);
      if (value) next.set(key,value);
    }
    return "/selection-review?"+next;
  }
  return <nav className="visit-view-links" aria-label="Shortlist views">
    <a className="text-link" href={href(false)} aria-current={!visits && query.get("disposition")==="Shortlist" ? "page" : undefined}>Acquisition shortlist</a>
    <a className="text-link" href={href(true)} aria-current={visits ? "page" : undefined}>Visit shortlist</a>
  </nav>;
}


function NativeLayouts({recommendation:r,origin}:{recommendation:VisitRecommendation;origin:string}) {
  return <details className="disclosure visit-cases"><summary className="disclosure">Layouts and cost assumptions ({r.alternatives.length})</summary>
    {!r.alternatives.length && <p>No eligible drawn layout has a current case.</p>}
    {r.alternatives.map(option=><section key={option.key}>
      <h4>{option.stalls} {option.stalls===1?"stall":"stalls"} · {supportLabels[option.support]}</h4><p>{option.condition}</p>
      {option.areas.length>0 && <p><b>Operating areas</b> · {option.areas.join(" · ")}</p>}
      {option.checks.length>0 && <p><b>Layout checks</b> · {option.checks.join(" · ")}</p>}
      <dl className="visit-metrics">
        <div><dt>Supported stalls</dt><dd>{option.supportedStalls ?? "Unverified"}</dd></div>
        <div><dt>Additional conditional stalls</dt><dd>{option.conditionalStalls ?? "Unverified"}</dd></div>
        <div><dt>Modeled price</dt><dd>{money(option.price)}{option.terms && " · "+option.terms}</dd></div>
        <div><dt>Base utility allowance</dt><dd>{money(option.baseUtility)}</dd></div>
        <div><dt>Higher utility allowance</dt><dd>{money(option.highUtility)}</dd></div>
        <div><dt>Base cost per charge</dt><dd>{money(option.baseCost,2)}</dd></div>
        <div><dt>Higher-utility cost per charge</dt><dd>{money(option.highCost,2)}</dd></div>
        <div><dt>Depot benchmark per charge</dt><dd>{money(option.benchmark,2)}</dd></div>
        <div><dt>Price ceiling · base / higher utility</dt><dd>{ceiling(option.basePriceCeiling)} / {ceiling(option.highPriceCeiling)}</dd></div>
        {option.offerPrice!=null && <div><dt>Modeled offer</dt><dd>{money(option.offerPrice)}{option.offerTier && " · "+option.offerTier}</dd></div>}
        <div><dt>Net annual operating cash credited in cost per charge</dt><dd>{money(option.netCashCredit)}</dd></div>
        <div><dt>Annual operating cash before displacement</dt><dd>{money(option.retainedCash)}</dd></div>
        <div><dt>Annual displaced income</dt><dd>{money(option.displacedIncome)}</dd></div>
        <div><dt>Conversion works</dt><dd>{money(option.conversionCost)}</dd></div>
      </dl>
      {option.priceBasis && <p><b>Price basis</b> · {option.priceBasis}{option.priceDate && " · "+option.priceDate}</p>}
      {option.sourceUrl && /^https?:\/\//i.test(option.sourceUrl) && <p><a className="text-link" target="_blank" rel="noreferrer" href={option.sourceUrl}>Open price evidence ↗</a></p>}
      {option.cashBasis && <p><b>Operating cash basis</b> · {option.cashBasis}</p>}
      {option.utilityBasis && <p><b>Utility basis</b> · {option.utilityBasis}</p>}
      {option.validation && <p><b>To validate</b> · {option.validation}</p>}
    </section>)}
    <a className="text-link" href={explanationUrl(r.siteId,undefined,origin)}>Open site cost model</a>
    <small className="visit-revisions">{r.layoutRevision && <span>Layout revision · {r.layoutRevision}</span>}
      {r.sourceRevision && <span>Cost input revision · {r.sourceRevision}</span>}</small>
  </details>;
}

type RegisterState=ReturnType<typeof useVisitRegister>;
function VisitCard({row,recommendation:r,origin,coordination}:{row:SelectionRow;recommendation:VisitRecommendation;origin:string;coordination:RegisterState}) {
  const record=row.hasRecord || row.mapped ? reviewLink("/",{site:row.id,city:row.city,funnel:"pipeline",sheet:"full"},origin) : undefined;
  const visit=coordination.register?.visits[row.id],gate=visitGate(r,visit);
  const canDisplay=Boolean(coordination.register) || r.status==="hold";
  const cost=pipelineCost(row.charging),lead=r.alternatives[0],area=visitAreaEvidence(row.visitFacts);
  return <article className="visit-card" aria-labelledby={"name-"+row.id}>
    <header><div><small>{marketNames[row.city] || row.city} · {row.id}</small>
      <h2 id={"name-"+row.id}>{record ? <a className="text-link" href={record}>{row.name}</a> : row.name}</h2></div>
      <strong className={"visit-state state-"+Object.keys(labels).indexOf(r.status)}>{labels[r.status]}{r.rank!=null && " · #"+r.rank+" in market"}</strong></header>
    {r.reasons.length>0 && <div className="visit-rationale"><h3>Why this site</h3><ul>{r.reasons.map(reason=><li key={reason}>{reason}</li>)}</ul></div>}
    <p><b>Next check</b> · {r.nextCheck}</p>
    {row.review?.visitPlan?.fieldwork && row.review.visitPlan.fieldwork!==r.nextCheck && <p><b>On site</b> · {row.review.visitPlan.fieldwork}</p>}
    <dl className="visit-metrics">
      <div><dt>Service-area measurement</dt><dd>{area.method} · {area.description}{area.polygon && " · "+area.polygon}</dd>
        {area.frame && <small>Layout reviewed {area.frame.reviewedOn} · County match {area.frame.countyCheckedOn}
          {area.frame.countySource && /^https:\/\//i.test(area.frame.countySource) && <> · <a className="text-link" target="_blank" rel="noreferrer" href={area.frame.countySource}>County evidence ↗</a></>}
          {area.frame.layoutSource && /^https:\/\//i.test(area.frame.layoutSource) && <> · <a className="text-link" target="_blank" rel="noreferrer" href={area.frame.layoutSource}>Reviewed layout ↗</a></>}</small>}</div>
      <div><dt>Acquisition disposition</dt><dd>{row.review?.primary.disposition || "Unreviewed"}</dd></div>
      <div><dt>Ask on file</dt><dd>{row.asking || "Unverified"}</dd></div>
      <div><dt>Decision owner</dt><dd>{row.review?.primary.owner || "Unassigned"}</dd></div>
      <div><dt>Broker contact</dt><dd>{row.visitContact || "Unconfirmed"}</dd></div></dl>
    <section><h3>Charging economics</h3>
      {lead && <p><b>Lead layout</b> · {lead.stalls} {lead.stalls===1?"stall":"stalls"} · {supportLabels[lead.support]}
        {" · Base "+money(lead.baseCost,2)+" / charge · Higher utility "+money(lead.highCost,2)+" / charge"}</p>}
      {lead && <p><b>Net annual operating cash credited</b> · {money(lead.netCashCredit)}{lead.cashBasis && " · "+lead.cashBasis}</p>}
      <p><b>App estimate</b> · {cost.value}{cost.amount!=null && " / charge"}{cost.basis && " · "+cost.basis}</p>
      <p><b>Saved charging case</b> · {savedVisitCase(row.charging)}{row.charging?.selected && <> · <a className="text-link" href={explanationUrl(row.id,row.charging.selected,origin)}>Open saved revision</a></>}</p>
      <NativeLayouts recommendation={r} origin={origin}/>
    </section>
    <div className="visit-evidence"><a className="text-link" href={reviewLink("/space-review",{site:row.id,panel:"space-options"},origin)}>Inspect site layout and ground evidence{row.evidenceDate && " · "+row.evidenceDate}</a></div>
    <h3>Visit coordination</h3>
    <p><b>Booking readiness</b> · {canDisplay ? gate.status : coordination.failed ? "Unavailable" : "Loading…"}</p>
    {canDisplay && gate.reason!==r.nextCheck && <p>{gate.reason}</p>}
    {coordination.register && <VisitBooking siteId={row.id} record={record} visit={visit} register={coordination.register}
      held={r.status==="hold" || r.status==="evidence-needed" || visit?.choice?.decision==="Pass"} updated={coordination.updated} reload={coordination.reload}/>}
  </article>;
}

export default function VisitShortlist({data,error,retry,back}:{data:VisitResult|null;error:boolean;retry:()=>void;back:string}) {
  const params=useSearchParams(),pane=useRef<HTMLElement>(null),coordination=useVisitRegister();
  useEffect(()=>{if(data)restoreReviewPosition(pane.current);},[data]);
  const picked=params.get("cohort");
  const cohort=picked==="plans" || picked==="all" ? "all" : picked && Object.hasOwn(labels,picked) ? picked : "recommended";
  const market=params.get("market") || "",status=params.get("readiness") || "",choice=params.get("choice") || "",query=params.get("q")?.trim() || "";
  const scope=params.has("scope") ? new Set(params.get("scope")?.split("|")) : null;
  const all=data?.visitRecommendations ?? [],sites=new Map(data?.rows.map(row=>[row.id,row]));
  const markets=[...new Set(all.map(site=>site.city))].sort();
  const screened=all.filter(rec=>(!scope || scope.has(rec.siteId)) && (!market || rec.city===market));
  const filtered=screened.flatMap(rec=>{
    const row=sites.get(rec.siteId);
    if(!row?.financeVisible || cohort!=="all" && rec.status!==cohort)return [];
    const visit=coordination.register?.visits[row.id];
    if(choice && (!coordination.register || (visit?.choice?.decision ?? "To decide")!==choice))return [];
    if(status && (!coordination.register || visitGate(rec,visit).status!==status))return [];
    if(query && ![row.name,row.review?.name,row.id].join(" ").toLowerCase().includes(query.toLowerCase()))return [];
    return [{row,recommendation:rec}];
  });
  function download() {
    const file=new Blob([visitExport(filtered,coordination.register?.visits,location.origin)],{type:"text/csv;charset=utf-8"});
    const url=URL.createObjectURL(file),anchor=document.createElement("a");
    anchor.href=url;anchor.download="visit-shortlist.csv";anchor.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  return <main ref={pane} className="space-review-page shortlist-page visit-page">
    <a className="text-link" href={back}>← Pipeline list</a><ReviewViews visits query={new URLSearchParams(params.toString())}/>
    <header className="shortlist-intro"><h1>Visit shortlist</h1>
      <p>Suggested stops use current offering, service area, layout and charging evidence. Each market can have up to five. Open a site to see what a visit could resolve.</p></header>
    <div className="space-review-filters">
      <label>Visit list<select className="secondary" value={cohort} onChange={e=>setReviewFilter("cohort",e.target.value)}>
        <option value="recommended">Recommended stops</option><option value="all">Full pipeline</option><option value="reserve">Reserve</option>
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
          {cohort!=="all" && <> <button className="text-link" onClick={()=>setReviewFilter("cohort","all")}>View full pipeline</button></>}</p>}
        <ul className="shortlist-results">{filtered.map(({row,recommendation})=><li tabIndex={-1} id={row.id} key={row.id} onClick={()=>rememberReviewPosition(pane.current,row.id)}>
          <VisitCard row={row} recommendation={recommendation} origin={"/selection-review?"+params+"#"+row.id} coordination={coordination}/></li>)}</ul>
      </>}
  </main>;
}
