import type { ReactNode } from "react";
import type { AcquisitionSite } from "@/lib/acquisition/serverTypes";
import { screenAcquisition, screeningUseLabels, screeningUses, verificationChecklist } from "@/lib/acquisition/screening";
import { displayDate, externalSource, systemNames } from "./presentation";
import "./candidateEvidence.css";

const sharedChecks = new Set(["location", "availability", "access", "terms"]);

function MarketComparison({ site, portfolio }: { site: AcquisitionSite; portfolio: AcquisitionSite[] }) {
  const uses = screeningUses(site.uses);
  if (!uses.length || !site.market || site.recordKind !== "lead") return null;
  const peers = portfolio.filter(peer => peer.recordKind === "lead" && peer.market === site.market &&
    screeningUses(peer.uses).some(use => uses.includes(use)));
  if (!peers.length) return null;
  const byStatus = new Map<string, number>();
  for (const peer of peers) {
    const status = peer.sourceStatus?.trim().toLowerCase() || "unreported";
    byStatus.set(status, (byStatus.get(status) || 0) + 1);
  }
  const ranked = Array.from(byStatus, ([status, count]) => ({status, count}))
    .sort((a,b) => b.count-a.count || a.status.localeCompare(b.status));
  const visible = ranked.slice(0, 4);
  if (ranked.length > 4) visible.push({status: "other statuses", count: ranked.slice(4).reduce((sum,row) => sum+row.count, 0)});
  return <section className="candidate-market-comparison">
    <h4>Comparable leads in {site.market}</h4>
    <p>{peers.length} visible {peers.length === 1 ? "lead" : "leads"} with {uses.length === 1
      ? screeningUseLabels[uses[0]].toLowerCase()+" use"
      : "at least one matching use"}</p>
    <ul aria-label="Leads by reported source status">{visible.map(row =>
      <li key={row.status}><span>{row.status}</span>
        <progress aria-label={row.status+" share of comparable leads"} value={row.count} max={peers.length}/>
        <b>{row.count}</b></li>)}</ul>
  </section>;
}

export function CandidateSummary({ site, portfolio }: { site: AcquisitionSite; portfolio?: AcquisitionSite[] }) {
  const uses = screeningUses(site.uses);
  const checks = new Map<string, ReturnType<typeof verificationChecklist>[number]>();
  for (const use of uses) {
    for (const check of verificationChecklist(use)) {
      if (!sharedChecks.has(check.id)) checks.set(check.id, check);
    }
  }
  return <section className="candidate-evidence" aria-label="Shared candidate evidence">
    <h3>Source summary</h3>
    <dl className="candidate-summary-facts">
      <div><dt>Market</dt><dd>{site.market || "Unrecorded"}</dd></div>
      <div><dt>Source status</dt><dd>{site.sourceStatus || "Unrecorded"}</dd></div>
      <div><dt>Record type</dt><dd>{site.recordKind}</dd></div>
      <div><dt>Updated</dt><dd>{displayDate(site.updatedAt)}</dd></div>
    </dl>
    {portfolio && <MarketComparison site={site} portfolio={portfolio}/>}
    {checks.size > 0 && <div className="candidate-use-guidance">
      <h4>Evidence to review for this use</h4>
      <p className="acq-meta">These checks apply to the published use. Site findings require source access.</p>
      <dl>{Array.from(checks.values()).slice(0, 3).map(check =>
        <div key={check.id}><dt>{check.label}</dt><dd>{check.nextSource}</dd></div>)}</dl>
    </div>}
  </section>;
}

export function CandidateEvidence({ review, sources, onSources, onResearch, photo, children }: {
  review: ReturnType<typeof screenAcquisition>;
  sources: number;
  onSources: () => void;
  onResearch: () => void;
  photo: ReactNode;
  children: ReactNode;
}) {
  const fact = review.strongestFact;
  const source = externalSource(fact?.sourceUrl);
  const conflicts = review.criteria.filter(check => check.state === "conflicting").map(check => check.label);
  const { reported, total } = review.coverage;
  return <section className="candidate-evidence" aria-label="Candidate evidence">
    <div className="candidate-evidence-heading">
      <h3>Screening evidence</h3>
      <button className="text-link" type="button" onClick={onSources}>View source history ({sources})</button>
    </div>
    <section className="candidate-source-fact">
      <h4>From the referral</h4>
      {fact ? <>
        <strong>{fact.field}</strong><p>{fact.value}</p>
        <small>{source
          ? <a className="text-link" href={source} target="_blank" rel="noreferrer">{systemNames[fact.sourceSystem]} ↗</a>
          : systemNames[fact.sourceSystem]} · {displayDate(fact.sourceUpdatedAt || fact.observedAt)}</small>
      </> : <p>No current source observation supplies an applicable screening fact.</p>}
    </section>
    {photo}
    <section className="candidate-platform-checks">
      <h4>Platform checks</h4>
      <div className="candidate-coverage">
        <label>Criteria with source evidence <b>{reported} / {total}</b>
          <progress aria-label="Criteria with source evidence" value={reported} max={total || 1}/>
        </label>
        {conflicts.length > 0 && <p className="candidate-conflict">Sources disagree on {conflicts.join(", ").toLowerCase()}.</p>}
      </div>
      {children}
    </section>
    <section className="candidate-next-check">
      <h4>Next check</h4><p>{review.uncertainty}</p>
      <button type="button" className="text-link" onClick={onResearch}>Compare uses and inspect property evidence</button>
    </section>
  </section>;
}
