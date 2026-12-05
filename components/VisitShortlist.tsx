import { useSearchParams } from "next/navigation";
import { useEffect, useRef } from "react";
import { amounts } from "@/lib/charging/model";
import { pipelineCost } from "@/lib/charging/pipelineCost";
import { rememberReviewPosition, restoreReviewPosition, reviewLink, setReviewFilter } from "@/lib/reviewNavigation";
import type { FieldVisit, FieldVisitCase, FieldVisitSource } from "@/lib/selection/fieldVisit";
import type { FiledReview } from "@/lib/selection/opportunity";
import type { SelectionRow } from "@/lib/selection/screen";
import { savedVisitCase, visitCandidates, visitGate, visitReadiness, type VisitCandidate } from "@/lib/selection/visitShortlist";

export type VisitResult = {
  rows: SelectionRow[];
  filed?: FiledReview[];
  fieldVisitSource?: FieldVisitSource;
  unmatchedFieldVisits?: Record<string, FieldVisit>;
};

const marketNames: Record<string,string> = {PHX:"Phoenix",LAS:"Las Vegas",MIA:"Miami"};
const money = (value:number | null | undefined, digits = 0) => value == null ? "—" : amounts(value, digits);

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

// Keep a printed worksheet limit such as “None” distinct from an unanswered cell.
function sourceValue(row: FieldVisit | FieldVisitCase, key: string, value: number | string | null, digits=0) {
  if (value == null) return row.sourceLabels?.[key] || "Unknown";
  return typeof value === "number" ? money(value, digits) : value;
}

function FieldCases({field}:{field:FieldVisit}) {
  return <details className="disclosure visit-cases">
    <summary className="disclosure">Worksheet assumptions and layouts ({field.cases.length})</summary>
    {field.layout && <p>{field.layout}</p>}{field.area && <p>{field.area}</p>}
    {field.economics && <p>{field.economics}</p>}{field.assumptions && <p>{field.assumptions}</p>}
    {field.cases.map(item=>{
      const metric=(key:keyof FieldVisitCase, digits=0)=>{
        const value=item[key];
        return sourceValue(item,key,typeof value==="number" || typeof value==="string" ? value : null,digits);
      };
      return <section key={item.caseKey}>
        <h4>{item.kind} · {item.stalls == null ? item.sourceLabels?.stalls || "Unmeasured" : item.stalls+" stalls"}</h4>
        {item.area && <p>{item.area}</p>}
        <dl className="visit-metrics">
          <div><dt>Ask / modeled price</dt><dd>{metric("askingPrice")} / {metric("price")}</dd></div>
          <div><dt>Base utility / cost per charge</dt><dd>{metric("baseUtility")} / {metric("base",2)}</dd></div>
          <div><dt>Higher utility / cost per charge</dt><dd>{metric("higherUtility")} / {metric("higher",2)}</dd></div>
          <div><dt>Annual operating cash credited</dt><dd>{metric("retainedCash")}</dd></div>
          <div><dt>Price ceiling · base / higher utility</dt><dd>{metric("baseCeiling")} / {metric("higherCeiling")}</dd></div>
          <div><dt>Utility ceiling at modeled price</dt><dd>{metric("utilityCeiling")}</dd></div>
          <div><dt>Conversion works</dt><dd>{metric("conversionWorks")}</dd></div>
          <div><dt>Annual displaced income</dt><dd>{metric("displacedIncome")}</dd></div>
          <div><dt>Extra annual cash needed · base / higher</dt><dd>{metric("baseGap")} / {metric("higherGap")}</dd></div>
          <div><dt>Extra works headroom · higher utility</dt><dd>{metric("worksHeadroom")}</dd></div>
          <div><dt>Managed power</dt><dd>{item.power==null ? item.sourceLabels?.power || "Unknown" : item.power+" kW"}</dd></div>
          <div><dt>Charges per year</dt><dd>{item.chargesPerYear?.toLocaleString("en-US") ?? item.sourceLabels?.chargesPerYear ?? "Unknown"}</dd></div>
        </dl>
        {item.priceScope && <p><b>Price terms</b> · {item.priceScope}</p>}
        {item.condition && <p><b>What must be true</b> · {item.condition}</p>}
        {item.question && <p><b>Field check</b> · {item.question}</p>}
        {item.trigger && <p><b>Revisit this case when</b> · {item.trigger}</p>}
        <a className="text-link" href={item.sourceUrl} target="_blank" rel="noreferrer">Open worksheet case ↗</a>
      </section>;
    })}
  </details>;
}

function VisitCard({site,origin}:{site:VisitCandidate; origin:string}) {
  const {field,review,row}=site;
  const gate=visitGate(site);
  const record=site.hasRecord ? reviewLink("/",{site:site.id,city:site.city,funnel:"pipeline",sheet:"full"},origin) : undefined;
  const cost=pipelineCost(row?.charging);
  const selectedUtility = row?.financeVisible && row.charging?.utility && cost.amount === row.charging.utility.price ? row.charging.utility : undefined;
  const question=field?.question || review?.visitPlan?.fieldwork || review?.visitPlan?.reason;
  return <article className="visit-card" aria-labelledby={"name-"+site.id}>
    <header><div><small>{marketNames[site.city] || site.city} · {site.id}</small>
      <h2 id={"name-"+site.id}>{record ? <a className="text-link" href={record}>{site.name}</a> : site.name}</h2></div>
      <strong className={"visit-state state-"+visitReadiness.indexOf(gate.status)}>{gate.status}</strong></header>
    <p><b>Before booking</b> · {gate.reason}</p>
    {field?.bookingStatus && <p className="visit-source-status"><b>Coordinator’s worksheet status</b> · {field.bookingStatus}{field.bookingStatus!==gate.status && " · The app applies the booking check above."}
      {field.bookingCondition && field.bookingCondition!==gate.reason && <> · {field.bookingCondition}</>}</p>}
    {question && question!==gate.reason && <p><b>What to check</b> · {question}</p>}
    <dl className="visit-metrics">
      <div><dt>Reviewer choice</dt><dd>{field?.decision || "Outside shared list"}</dd></div>
      <div><dt>Preferred date</dt><dd>{field?.preferredDate || "Not requested"}</dd></div>
      <div><dt>Broker-confirmed date</dt><dd>{field?.confirmedDate || "Unconfirmed"}</dd></div>
      <div><dt>Decision owner</dt><dd>{review?.primary.owner || "Unassigned"}</dd></div>
      <div><dt>Broker contact</dt><dd>{row?.visitContact || "Unconfirmed"}{record && <> · <a className="text-link" href={record}>Site record and contacts</a></>}</dd></div>
    </dl>
    {field?.note && <p><b>Reviewer note</b> · {field.note}</p>}
    {field?.priority && <p className="visit-location">{field.priority}</p>}
    <div className="visit-case-pair">
      {field && <section><h3>Conditional worksheet case</h3>
        <p>{field.stalls == null ? "Stall count unknown" : field.stalls+" stalls"} · Ask {sourceValue(field,"askingPrice",field.askingPrice)}</p>
        <p>Base {sourceValue(field,"base",field.base,2)} / charge · Higher utility {sourceValue(field,"higher",field.higher,2)} / charge</p>
        {field.askingBasis && <small>{field.askingBasis}</small>}
      </section>}
      <section><h3>Current app assessment</h3>
        <p>{review?.primary.disposition || "Record match needed"}</p>
        {row?.financeVisible && <p><b>App estimate</b> · {cost.value}{cost.amount!=null && " / charge"}{cost.basis && " · "+cost.basis}</p>}
        {row?.financeVisible && <p><b>Saved charging case</b> · {savedVisitCase(row.charging)}</p>}
        {selectedUtility && <p>Higher utility {money(selectedUtility.highPrice,2)} / charge · Depot benchmark {money(selectedUtility.target,2)} / charge</p>}
      </section>
    </div>
    {field && <FieldCases field={field}/>}
    {field && <a className="text-link" href={field.sourceUrl} target="_blank" rel="noreferrer">Open worksheet row ↗</a>}
  </article>;
}

export default function VisitShortlist({data,error,retry,back}:{data:VisitResult|null;error:boolean;retry:()=>void;back:string}) {
  const pane=useRef<HTMLElement>(null);
  const params=useSearchParams();
  useEffect(()=>{if(data) restoreReviewPosition(pane.current);},[data]);
  const cohort=params.get("cohort")==="plans" ? "plans" : "shared";
  const candidates=visitCandidates(data?.rows || [],data?.filed,data?.unmatchedFieldVisits);
  const scope=params.has("scope") ? new Set(params.get("scope")?.split("|")) : null;
  const market=params.get("market") || "", status=params.get("readiness") || "", decision=params.get("choice") || "", query=params.get("q") || "";
  const rows=candidates.filter(site=>(cohort==="plans" || site.field) && (!scope || scope.has(site.id))
    && (!market || site.city===market) && (!status || visitGate(site).status===status)
    && (!decision || site.field?.decision===decision) && [site.id,site.name,site.row?.name,site.review?.name].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  rows.sort((a,b)=>visitReadiness.indexOf(visitGate(a).status)-visitReadiness.indexOf(visitGate(b).status)
    || (a.field?.sourceRow ?? Infinity)-(b.field?.sourceRow ?? Infinity) || a.city.localeCompare(b.city) || a.name.localeCompare(b.name));
  const markets=[...new Set(candidates.map(site=>site.city))].sort();
  return <main ref={pane} className="space-review-page shortlist-page visit-page">
    <a className="text-link" href={back}>← Pipeline list</a>
    <ReviewViews visits query={new URLSearchParams(params.toString())}/>
    <header className="shortlist-intro"><h1>Visit shortlist</h1>
      <p>Review the outstanding check and booking clearance for each site. Choose stops and request dates in the shared field sheet.</p>
      {data?.fieldVisitSource && <p><a className="text-link" href={data.fieldVisitSource.url} target="_blank" rel="noreferrer">Open shared field sheet ↗</a>
        <small>Source updated <time dateTime={data.fieldVisitSource.modifiedAt}>{new Intl.DateTimeFormat("en-US",{dateStyle:"medium",timeStyle:"short",timeZone:"UTC"}).format(new Date(data.fieldVisitSource.modifiedAt))} UTC</time></small></p>}
    </header>
    <div className="space-review-filters">
      <label>Visit list<select className="secondary" value={cohort} onChange={e=>setReviewFilter("cohort",e.target.value)}><option value="shared">Shared field list</option><option value="plans">All visit plans</option></select></label>
      <label>Booking readiness<select className="secondary" value={status} onChange={e=>setReviewFilter("readiness",e.target.value)}><option value="">Any readiness</option>{visitReadiness.map(s=><option key={s}>{s}</option>)}</select></label>
      <label>Reviewer choice<select className="secondary" value={decision} onChange={e=>setReviewFilter("choice",e.target.value)}><option value="">Any choice</option>{["To decide","Visit","Maybe","Pass"].map(s=><option key={s}>{s}</option>)}</select></label>
      <label>Market<select className="secondary" value={market} onChange={e=>setReviewFilter("market",e.target.value)}><option value="">All markets</option>{markets.map(s=><option key={s} value={s}>{marketNames[s] || s}</option>)}</select></label>
      <label>Find a site<input className="field" value={query} onChange={e=>setReviewFilter("q",e.target.value)} placeholder="Name or site ID"/></label>
    </div>
    {scope && <p>Limited to your pipeline selection. <button className="text-link" onClick={()=>setReviewFilter("scope","")}>Show all sites</button></p>}
    {error ? <p role="alert">Visit data could not be loaded. <button className="text-link" onClick={retry}>Retry</button></p> : !data ? <p role="status">Loading visit plans…</p> : <>
      <p aria-live="polite">{rows.length} {rows.length===1 ? "site" : "sites"}</p>
      {!rows.length && <p>{cohort==="shared" && !data.fieldVisitSource ? "The shared field list is unavailable in this view." : "No visits match these filters."}</p>}
      <ul className="shortlist-results">{rows.map(site=><li tabIndex={-1} id={site.id} key={site.id} onClick={()=>rememberReviewPosition(pane.current,site.id)}>
        <VisitCard site={site} origin={"/selection-review?"+params+"#"+site.id}/>
      </li>)}</ul>
    </>}
  </main>;
}
