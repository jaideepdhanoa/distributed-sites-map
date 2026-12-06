"use client";

import { useEffect, useRef, useState } from "react";
import { reviewLink, reviewReturn, reviewLabel, setReviewFilter, rememberReviewPosition, restoreReviewPosition } from "@/lib/reviewNavigation";
import { groundFitLabel, groundFitBasis } from "@/lib/spaces/groundFitDisplay";
import type { groundInventory } from "@/lib/spaces/screenCoverage";
import type { PipelineFit } from "@/lib/spaces/pipelineFit";
import { focusOrder, type TriageRow } from "@/lib/spaces/triage";
import { useSearchParams } from "next/navigation";
import PhotoFitChecks from "./PhotoFitChecks";
import { browserReviewLabel } from "./BrowserReviewLink";
import SpaceOptions from "./SpaceOptions";
import AutomaticScreeningCoverage from "./AutomaticScreeningCoverage";
import { angleLabels, reviewLabels } from "./AutomatedGroundReview";
import type { SiteReviewTracking } from "@/lib/spaces/reviewTracking";
import type { browserGroundSummary } from "@/lib/spaces/browserGround";
import { options } from "@/lib/spaces/options";

type PortfolioRow = TriageRow & {kind?:"pipeline"|"universe"|"assessment"; groundFit?:PipelineFit["groundFit"]; photoChecks?:PipelineFit["photoChecks"];
  reviewTracking?:SiteReviewTracking|null;browserGroundReview?:ReturnType<typeof browserGroundSummary>;browserQueueState?:string;
  viewCoverage?:{partial?:boolean;recent:number;required:number;nextView:{label:string;status:keyof typeof angleLabels}|null}|null};
type CoverageSummary = ReturnType<typeof groundInventory> & {
  eligibleSource: number; withEligibleGroundImages: number; complete: boolean;
};
const cohorts = { active: "Open sites for layout review", "off-market": "Off market", dropped: "Dropped" } as const;
export default function SpaceReviewList() {
  const params = useSearchParams();
  const selectedId = params.get("site");
  const origin = "/space-review?" + params;
  const pane = useRef<HTMLElement>(null);
  const back = reviewReturn(params.get("returnTo"), selectedId ? ["/","/selection-review","/space-review","/site-review"] : ["/"], selectedId ? "/space-review" : undefined);
  const scope=params.has("scope") ? new Map(params.get("scope")?.split("|").map((id,i)=>[id,i])) : null;
  const [rows, setRows] = useState<PortfolioRow[]>([]);
  const [coverage, setCoverage] = useState<CoverageSummary | null>(null);
  const [trackingAvailable, setTrackingAvailable] = useState(false);
  const [showScreening, setShowScreening] = useState(false);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [retry, setRetry] = useState(0);
  const collection = params.get("collection") || "";
  const cohort = params.get("cohort") || (collection === "universe" ? "all" : "active");
  const focus = params.get("focus") || "", layout=params.get("layout") || "", search=params.get("q") || "";
  const photo = params.get("photo") || "";
  useEffect(()=>{if(status==="ready" && !selectedId) restoreReviewPosition(pane.current);},[status,selectedId]);
  useEffect(() => {
    const controller = new AbortController();
    setStatus("loading");
    fetch("/api/data/space-options?view=portfolio", { cache: "no-store", signal: controller.signal })
      .then(async response => { if (!response.ok) throw Error(); return response.json(); })
      .then(data => {
        if (controller.signal.aborted) return;
        setRows(data.rows);
        setTrackingAvailable(data.reviewTrackingAvailable === true);
        setCoverage(data.groundInventory && data.coverage ? {...data.groundInventory,
          eligibleSource:data.coverage.eligibleSource, withEligibleGroundImages:data.coverage.withEligibleGroundImages,
          complete:data.observationsAvailable && data.draftsAvailable} : null);
        setStatus("ready");
      })
      .catch(() => { if (!controller.signal.aborted) setStatus("error"); });
    return () => controller.abort();
  }, [retry]);
  const scoped = rows.filter(row => (cohort === "all" || row.cohort === cohort) && (!collection || row.kind === collection) && (!scope || scope.has(row.id)));
  const query = search.trim().toLowerCase();
  const matches = scoped.filter(row => (!focus || row.focus === focus) && (!layout || row.options.includes(layout)) &&
    (!photo || (photo === "overdue" ? row.reviewTracking?.overdue :
      photo === "unregistered" ? trackingAvailable && !row.reviewTracking :
      photo === "browser" ? row.browserQueueState === "ready" || row.browserQueueState === "revisit" :
      photo === "gaps" ? row.viewCoverage?.nextView : row.reviewTracking?.status === photo)) &&
    (!query || [row.id, row.city, row.name, ...row.kinds].join(" ").toLowerCase().includes(query)))
    .sort((a,b) => scope ? scope.get(a.id)! - scope.get(b.id)! : focusOrder.indexOf(a.focus) - focusOrder.indexOf(b.focus) || a.city.localeCompare(b.city) || a.name.localeCompare(b.name));
  if (selectedId && status === "ready") {
    const site = rows.find(row => row.id === selectedId);
    return <main ref={pane} className="space-review-page"><a className="text-link" href={back}>← {reviewLabel(back)}</a>
      {site ? <><h1>{site.name}</h1><p>{site.city} · {cohorts[site.cohort]}</p><SpaceOptions site={site.id} /></> : <p>This site is unavailable.</p>}
    </main>;
  }
  return <main ref={pane} className="space-review-page">
    <a className="text-link" href={back}>← Pipeline list</a>
    <h1>Space review</h1><a className="paper-btn" href={reviewLink("/",{spaces:"1"},origin)}>Open spaces on main map</a><p>Layout review covers operating sites across acquisition and service work, including assessments awaiting a map location. Off-market and dropped sites have separate filters.</p>
    {status === "ready" && coverage && <details className="disclosure" onToggle={event => setShowScreening(event.currentTarget.open)}>
      <summary className="disclosure">Evidence coverage across all records</summary>
      {showScreening && <AutomaticScreeningCoverage/>}
      {trackingAvailable && <p>{rows.filter(row => row.reviewTracking?.overdue).length} overdue · {rows.filter(row => row.reviewTracking?.status === "blocked").length} blocked · {rows.filter(row => !row.reviewTracking).length} awaiting first intake check</p>}
      <p><a className="text-link" href="/space-review?cohort=all&photo=browser">Open Google Street View review queue</a></p>
      {coverage.complete ? <>
        <p><strong>{coverage.screening.areasWithEvidence} of {coverage.screening.drawnAreas} drawn areas have ground evidence.</strong></p>
        <p>{coverage.records.pipeline} pipeline records · {coverage.records.universe} prospect records. A promoted property can appear in both collections.</p>
        <p>{coverage.records.supported} supported assessments · {coverage.records.conditional} conditional · {coverage.records.held} on hold · {coverage.records.awaitingEvidence} awaiting operating evidence.</p>
        <p>{coverage.screening.parcelAerialOnly} records rely on aerials · {coverage.screening.planOnly} rely on site plans · {coverage.screening.awaitingPlanOrSource} await a plan or source.</p>
        <p>{coverage.eligibleSource} records have imagery eligible for layout drafting. {coverage.withEligibleGroundImages} have ground photos with documented analysis permission.</p>
      </> : <p>Coverage totals are unavailable while the evidence sources are loading. Refresh to check again.</p>}
    </details>}
    <div className="space-review-filters">
      {rows.some(row=>row.kind === "universe") && <label>Site collection<select className="secondary" value={collection} onChange={e=>setReviewFilter("collection",e.target.value)}><option value="">All collections</option><option value="pipeline">Pipeline</option><option value="universe">Universe</option></select></label>}
      <label>Pipeline<select className="secondary" value={cohort} onChange={e => setReviewFilter("cohort",e.target.value)}><option value="all">All stages</option>{Object.entries(cohorts).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
      <label>Next check<select className="secondary" value={focus} onChange={e=>setReviewFilter("focus",e.target.value)}><option value="">All checks</option>{focusOrder.map(f=><option key={f}>{f}</option>)}</select></label>
      <label>Photo review<select className="secondary" value={photo} onChange={e=>setReviewFilter("photo",e.target.value)}><option value="">All photo reviews</option>
        <option value="gaps">Needs a better view</option><option value="browser">Google browser review due</option>
        {trackingAvailable && <><option value="overdue">Overdue</option>{Object.entries(reviewLabels).map(([value,label])=><option value={value} key={value}>{label}</option>)}<option value="unregistered">Awaiting first check</option></>}
      </select></label>
      <label>Layout with an outline<select className="secondary" value={layout} onChange={e=>setReviewFilter("layout",e.target.value)}><option value="">All layouts</option>{Object.entries(options).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
      <label>Find a site or use<input className="field" value={search} onChange={e=>setReviewFilter("q",e.target.value)} placeholder="Site, market, vacuum, bay…" /></label>
    </div>
    {status === "loading" && <p role="status">Loading site assessments…</p>}
    {status === "error" && <p role="alert">Site assessments could not be loaded. <button className="text-link" onClick={()=>setRetry(v=>v+1)}>Retry</button></p>}
    {scope && <button type="button" className="text-link" onClick={()=>setReviewFilter("scope","")}>Show all layouts</button>}
    {status === "ready" && <>
      {photo && <button type="button" className="text-link" onClick={()=>setReviewFilter("photo","")}>Clear photo review filter</button>}
      <p aria-live="polite">{matches.length} of {scoped.length} sites</p>
      {matches.length === 0 && <p>No sites match these filters.</p>}
      <ul className="space-review-results">{matches.map(row=><li id={row.id} tabIndex={-1} key={row.id} onClick={()=>rememberReviewPosition(pane.current,row.id)}>
        <div><small>{row.city} · {row.stage}</small><h2><a href={row.mapped ? reviewLink("/",{city:row.city,site:row.id,funnel:row.kind === "universe" ? "universe" : "pipeline",panel:"space-options",sheet:"full"},origin+"#"+row.id) : reviewLink("/space-review",{site:row.id,panel:"space-options"},origin+"#"+row.id)}>{row.name}</a></h2><p>{row.groundFit ? groundFitLabel(row.groundFit) : row.baseline}</p></div>
        <div><strong>{row.focus}</strong>{row.finding && <p>{row.finding}</p>}<p>{row.groundFit ? groundFitBasis(row.groundFit) : row.next}</p><PhotoFitChecks checks={row.photoChecks}/>
          {row.reviewTracking && <p>Photo review · {reviewLabels[row.reviewTracking.status]}{row.reviewTracking.overdue && " · Overdue"}{row.reviewTracking.reason && " · " + row.reviewTracking.reason}</p>}
          {row.browserGroundReview && <p>{browserReviewLabel(row.browserGroundReview)}</p>}
          {row.viewCoverage?.partial && <small>Some photo records are temporarily unavailable.</small>}
          {row.viewCoverage?.nextView && <p>Next view · {row.viewCoverage.nextView.label} · {angleLabels[row.viewCoverage.nextView.status]}</p>}
        </div>
      </li>)}</ul>
    </>}
  </main>;
}
