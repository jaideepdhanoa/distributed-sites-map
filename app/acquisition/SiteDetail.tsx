"use client";
import Link from "next/link";
import { useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import PropertyResearch, { LocationResearch } from "./PropertyResearch";
import { CandidateEvidence, CandidateSummary } from "./CandidateEvidence";
import ProjectReadings from "./ProjectReadings";
import PropertyPhotos, { CurrentPropertyPhotoPreview } from "./PropertyPhotos";
import type { AcquisitionSite } from "@/lib/acquisition/serverTypes";
import { rentExcerptsForReview, screenAcquisition } from "@/lib/acquisition/screening";
import AcquisitionCaseReview from "./AcquisitionCaseReview";
import EvidenceForm from "./EvidenceForm";
import ArchiveHistory from "./ArchiveHistory";
import IdentityReview from "./IdentityReview";
import SurveyRevisions from "./SurveyRevisions";
import SummaryPublication from "./SummaryPublication";
import DecisionForm from "./DecisionForm";
import { decisions, displayDate, externalSource, siteStatus, systemNames, type Mutate } from "./presentation";

const tabs = ["First review", "Property evidence", "Source history", "Diligence & delivery"] as const;
const states = {missing:"Unknown", reported:"Reported", flagged:"Flagged", conflicting:"Conflicting"};
const slaNames = {awaiting:"Awaiting review", "due-today":"Due today", overdue:"No first decision recorded by due date", reviewed:"Reviewed", unknown:"Qualifying submission date unknown", "no-target":"No configured review target", "not-applicable":"Not applicable"};

function SourceLink({url}:{url:string}) {
  const href=externalSource(url);
  return href ? <a className="text-link" href={href} target="_blank" rel="noreferrer">Open source ↗</a> : null;
}

export default function SiteDetail({canManageSources,notice,setNotice,propertyPage=false,site,nativeSources,canDecide,canReadSources,canReadPrivateSources,canAddEvidence,mutate,back,backLabel="Intake results",sites,reload}:{
  notice:string;setNotice:(message:string)=>void;
  propertyPage?:boolean;site:AcquisitionSite; nativeSources:AcquisitionSite["sources"]; canManageSources:boolean;canDecide:boolean;canReadSources:boolean;canReadPrivateSources:boolean;canAddEvidence:boolean;mutate:Mutate;back:string;backLabel?:string;sites:AcquisitionSite[];reload:()=>void;
}) {
  const router=useRouter();
  const pathname=usePathname();
  const params=useSearchParams();
  const names = {"First review":"review","Property evidence":"evidence","Source history":"history","Diligence & delivery":"diligence"} as const;
  type Tab = (typeof tabs)[number];
  const allowed=tabs.filter(t=>t==="First review" || ((t==="Property evidence" || t==="Source history") && canReadSources)
    || (t==="Diligence & delivery" && canReadPrivateSources && canDecide && site.recordKind==="lead"));
  const tab=allowed.find(t=>names[t]===params.get("section")) || (propertyPage && canReadSources ? "Property evidence" : "First review");
  function setTab(next:Tab) {
    const query=new URLSearchParams(params.toString());
    if (next==="First review" && !propertyPage) query.delete("section"); else query.set("section",names[next]);
    router.replace(pathname+"?"+query,{scroll:false});
  }
  const [form,setForm]=useState<"evidence"|"decision"|null>(null);
  const [researchEpoch,setResearchEpoch]=useState(0);
  const [photoHistory,setPhotoHistory]=useState(false);
  const review = screenAcquisition(site);
  const currentSources = site.sources.filter(s=>s.isCurrent).length;
  const actionable = site.recordKind === "lead";
  const rentChecks = canReadPrivateSources && actionable && (tab === "First review" || tab === "Property evidence")
    ? rentExcerptsForReview(site.sources) : [];
  return <article className="acq-detail">
    <div className="acq-heading"><Link className="text-link" href={back}>← {backLabel}</Link>
      {!propertyPage && <Link className="text-link" href={"/properties/"+site.id}>Open property workspace</Link>}</div>
    <div className="acq-heading"><div><p className="acq-kicker">{site.market}</p><h2>{site.name}</h2></div><b className="acq-status">{siteStatus(site)}</b></div>
    <p>{[site.address !== site.name && site.address,...site.uses].filter(Boolean).join(" · ") || "Site use pending"}</p>
    <div className="acq-tabs" role="group" aria-label="Record sections">{allowed.map(t=><button type="button" className="text-link" key={t} aria-pressed={tab===t}
      onClick={()=>{setTab(t);setForm(null);setNotice("");}}>{t}</button>)}</div>
    {site.surveyPrimary?.needsReview && <p className="acq-notice" role="status">{site.sources.some(source => source.surveySourceSiteId) ? "A linked submission has new evidence or work of its own. The terms shown here come from the last reviewed offer." : "The original offer has changed since the survey comparison. Its updated terms need review."} <button type="button" className="text-link" onClick={() => setTab("Source history")}>Review survey history</button></p>}
    {notice && <p className="acq-notice" role="status">{notice}</p>}
    {rentChecks.length > 0 && <section className="acq-card">
      <h3>Check rent in the original</h3>
      <p>A rent label has no usable value in the saved excerpt. Check the source before recording a price.</p>
      <ul>{rentChecks.map(source => <li key={source.sourceKey}>{source.facts["Source location"] || source.siteName} · <SourceLink url={source.sourceUrl}/></li>)}</ul>
    </section>}
    {tab === "Property evidence" && canReadSources ? <><PropertyResearch key={site.id} site={site}
      canReview={canDecide && actionable} crossProgram={canReadPrivateSources} onMatch={canReadPrivateSources && canDecide && actionable ? ()=>setTab("Source history") : undefined} canUpload={canAddEvidence || Boolean(site.projectReview && canDecide)} onChange={()=>{setResearchEpoch(n=>n+1);reload();}}/>
      {(site.projectReview || (canReadPrivateSources && canDecide)) &&
        <ProjectReadings key={"readings:"+site.id} siteId={site.id} siteVersion={site.version} refresh={researchEpoch}/>}</>
    : tab === "Diligence & delivery" && canReadPrivateSources && canDecide ? actionable ? <AcquisitionCaseReview opportunityId={site.id} editable={canDecide}/> : <p>Case review requires an identified lead.</p>
    : tab === "Source history" && canReadSources ? <>
      <div className="acq-heading"><h3>Source history</h3>{canAddEvidence && <button type="button" className="paper-btn" onClick={()=>setForm(form==="evidence" ? null : "evidence")}>{form==="evidence" ? "Cancel" : "Add evidence"}</button>}</div>
      {form==="evidence" && <EvidenceForm site={site} mutate={mutate} onSaved={()=>{setForm(null);setNotice("Evidence saved.");}}/>}
      <details className="disclosure" open={photoHistory} onToggle={e=>setPhotoHistory(e.currentTarget.open)}><summary className="disclosure">Referral photo history</summary>
        {photoHistory && <PropertyPhotos key={site.id} siteId={site.id} siteVersion={site.version} canUpload={false} history/>}
      </details>
      {canReadPrivateSources && site.sources.some(source => source.sourceSystem === "gmail" && source.isCurrent) &&
        <SurveyRevisions key={site.id} site={site} sites={sites} canReview={canDecide} onChange={reload} />}
      {canReadPrivateSources && canDecide && <IdentityReview siteId={site.id} sites={sites} onChange={reload} />}
      {canManageSources && canReadPrivateSources && canDecide && <SummaryPublication siteId={site.id} sources={nativeSources} onChange={reload}/>}
      {canReadPrivateSources && <ArchiveHistory siteId={site.id} />}
      <p className="acq-meta">{currentSources} current source records · {site.sources.length} revisions</p>
      {site.sources.map(source=><section className="acq-source" key={source.sourceSystem+"|"+source.sourceKey+"|"+source.revision}>
        <div className="acq-heading"><h4>{systemNames[source.sourceSystem] || source.sourceSystem} · {source.siteName}</h4><span>{source.isCurrent ? "Current":"Earlier revision"}</span></div>
        <p className="acq-meta">Observed {displayDate(source.observedAt)} · {source.market}</p>
        {source.surveySourceSiteId && <Link className="text-link" href={"/properties/" + source.surveySourceSiteId + "?section=history"}>Open this survey submission</Link>}
        {source.sourceText && <p className="acq-pre">{source.sourceText}</p>}
        {Object.keys(source.facts).length>0 && <dl className="acq-facts">{Object.entries(source.facts).map(([key,val])=><div key={key}><dt>{key}</dt><dd>{val}</dd></div>)}</dl>}
        <SourceLink url={source.sourceUrl}/>
      </section>)}
    </> : !canReadSources ? <CandidateSummary site={site} portfolio={propertyPage ? undefined : sites}/> : <>
      <div className="acq-grid candidate-review-grid">
        <CandidateEvidence review={review} sources={currentSources}
          photo={<CurrentPropertyPhotoPreview key={site.id+"-"+canReadPrivateSources} siteId={site.id} siteVersion={site.version}/>}
          onSources={()=>setTab("Source history")} onResearch={()=>setTab("Property evidence")}>
          <LocationResearch key={site.id+"-"+site.version+"-"+canReadPrivateSources} site={site} compact/>
        </CandidateEvidence>
        <section className="acq-card"><div className="acq-heading"><h3>First-pass decision</h3>
          {canDecide && actionable && <button className="paper-btn" type="button" onClick={()=>setForm(form==="decision" ? null : "decision")}>{form==="decision" ? "Cancel" : site.decision ? "Update decision":"Record decision"}</button>}</div>
          <dl className="acq-facts">{review.sla.submittedAt && <div><dt>Received</dt><dd>{displayDate(review.sla.submittedAt)}</dd></div>}<div><dt>Review window</dt><dd>{slaNames[review.sla.status]}{review.sla.dueDate && " · "+displayDate(review.sla.dueDate)}</dd></div>
            {review.sla.reviewedAt && <div><dt>Recorded first review</dt><dd>{displayDate(review.sla.reviewedAt)}</dd></div>}
            {review.sla.activityAt && <div><dt>Recorded handoff</dt><dd>{review.sla.activity} · {displayDate(review.sla.activityAt)}</dd></div>}
            {site.sourceStatus && <div><dt>Source status</dt><dd>{site.sourceStatus}</dd></div>}
            {site.reason && <div><dt>Decision reason</dt><dd>{site.reason}</dd></div>}<div><dt>Owner</dt><dd>{site.owner || "Unassigned"}</dd></div>
            <div><dt>Next step</dt><dd>{site.nextStep || "Unrecorded"}{site.dueDate && " · "+displayDate(site.dueDate)}</dd></div></dl>
        </section>
      </div>
      {form==="decision" && canDecide && <DecisionForm site={site} mutate={mutate} onSaved={()=>{setForm(null);setNotice("Decision recorded.");}}/>}
      <section className="acq-card"><div className="acq-heading"><h3>Site criteria</h3><span>{review.coverage.reported} / {review.coverage.total} reported</span></div>
        <ul className="acq-criteria">{review.criteria.map(c=><li key={c.id}><div className="acq-heading"><h4>{c.label}</h4><span className={"acq-basis "+c.state}>{states[c.state]}</span></div>
          <p>{c.question}</p>{c.evidence.map(ev=><div key={ev.sourceKey+"|"+ev.revision+"|"+ev.field} className="acq-reading"><b>{ev.field}</b> · {ev.value} <SourceLink url={ev.sourceUrl}/></div>)}
        </li>)}</ul></section>
      {site.history.length>0 && <section className="acq-card"><h3>Decision history</h3><ol className="acq-history">{site.history.map(item=><li key={item.version}>
        <strong>{decisions[item.decision]}</strong> · {displayDate(item.at)} · {item.actor}<p>{item.reason}</p>{item.nextStep && <small>{[item.owner,item.nextStep,item.dueDate].filter(Boolean).join(" · ")}</small>}
      </li>)}</ol></section>}
    </>}
  </article>;
}
