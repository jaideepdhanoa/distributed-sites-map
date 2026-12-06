import { PhotoSource } from "./PhotoFitChecks";
import styles from "./GroundReview.module.css";
import type { browserAngleChecks } from "@/lib/spaces/browserGround";
import type { SiteReviewTracking } from "@/lib/spaces/reviewTracking";
import { groundFreshnessMonths, type summarizeAngleCoverage } from "@/lib/spaces/angleCoverage";
import type { readBrowserGroundReview } from "@/lib/spaces/browserGroundLoad";

export type BrowserReview = ReturnType<typeof readBrowserGroundReview>;
export const reviewLabels = {queued:"Queued", blocked:"Blocked", reviewed:"Reviewed", retry:"Awaiting retry"};
export const angleLabels = {recent:"Recent view", historical:"Historical view", obscured:"Obscured", missing:"No verified view", undated:"Capture date unknown"};
const browserLabels = {inspected:"Inspected", "no-panorama":"No panorama found", "needs-location":"Location needed",
  "viewer-unavailable":"Viewer unavailable", "identity-uncertain":"Site identity uncertain"};

export type AutomatedReview = {
  status: "no-source" | "waiting" | "unconfigured" | "reviewed" | "unavailable";
  reviewedAt?: string;
  model?: string;
  reason?: string;
  tracking?: {available:boolean;record:SiteReviewTracking | null};
  angles?: ReturnType<typeof summarizeAngleCoverage>;
  angleCoverageAvailable?: boolean;
  browserAngleChecks?:ReturnType<typeof browserAngleChecks>;
  viewerUrl?: string | null;
  findings: {
    area: string;
    observation: string;
    effect: "candidate" | "constraint" | "unseen";
    nextCheck: string;
    sourceUrl: string;
    date: string;
    attribution: string;
    licenseUrl?: string;
  }[];
};

const pending = {
  "no-source": "Awaiting a dated ground photo available for automated review.",
  waiting: "Automatic review is checking for usable photographs.",
  unconfigured: "Automatic photo review is waiting for an OpenAI connection.",
  unavailable: "The photo review is temporarily unavailable.",
};
const searchOutcome = {"no-line-of-sight":"No public line of sight","no-newer-imagery":"No newer imagery found",
  "no-public-panorama":"No public panorama found","obscured":"Searched viewpoints were obscured"};
const effects = {candidate: "Possible space", constraint: "Operating constraint", unseen: "Outside the view"};

export default function AutomatedGroundReview({ review, browser }: { review: AutomatedReview; browser?:BrowserReview }) {
  const record = review.tracking?.record;
  const nextView = review.angles?.nextView;
  const browserChecks = review.browserAngleChecks ?? [];
  const pendingAngles = browserChecks.filter(check=>check.state==="untried");
  const reviewDate = record?.reviewedAt || review.reviewedAt;
  return <section className={styles.evidence} aria-label="ChatGPT photo review">
    <h4>ChatGPT photo review</h4>
    {record ? <>
      <p><strong>{reviewLabels[record.status]}{record.overdue && " · Overdue"}</strong>{record.reason && <> · {record.reason}</>}</p>
      <small>{[
        "Queued " + record.queuedAt.slice(0,10),
        reviewDate && "Last reviewed " + reviewDate.slice(0,10),
        record.reviewSource,
        record.nextCheckAt && record.status !== "reviewed" && "Next check " + record.nextCheckAt.slice(0,10)
      ].filter(Boolean).join(" · ")}</small>
    </> : review.tracking && <p>{review.tracking.available ? "Awaiting the first intake check." : "Review history is temporarily unavailable."}</p>}
    {!record && reviewDate && <small>Last reviewed {reviewDate.slice(0,10)}</small>}
    {review.viewerUrl && <p><a className="text-link" href={review.viewerUrl} target="_blank" rel="noopener noreferrer">Explore Google Street View ↗</a></p>}
    {browser && <div className={styles.browserReview}>
      <strong>Google Street View browser review</strong>
      <p>{browserLabels[browser.status]} · <time dateTime={browser.reviewedAt}>{browser.reviewedAt.slice(0,10)}</time></p>
      {browser.note && <p>{browser.note}</p>}
      {!!browser.followUpAttempts?.length && <details className="disclosure">
        <summary className="disclosure">Follow-up attempts ({browser.followUpAttempts.length})</summary>
        <ul className={styles.list}>{browser.followUpAttempts.slice().sort((a,b)=>Date.parse(b.checkedAt)-Date.parse(a.checkedAt))
          .map((attempt,index)=><li key={attempt.checkedAt+index}>
            <strong>{browserLabels[attempt.status]} · <time dateTime={attempt.checkedAt}>{attempt.checkedAt.slice(0,10)}</time></strong>
            <p>{attempt.note}</p>
          </li>)}</ul></details>}
      {browser.status==="inspected" && pendingAngles.length>0 && <p><strong>Alternate viewpoints still to search</strong> · {pendingAngles.map(check=>check.label).join(", ")}</p>}
      {browserChecks.some(check=>check.attempt) && <details className="disclosure"><summary className="disclosure">Alternate viewpoints searched</summary>
        <ul className={styles.list}>{browserChecks.map(check=>check.attempt && <li key={check.angle}>
          <strong>{check.label} · {searchOutcome[check.attempt.outcome]}</strong>
          <p>{check.attempt.searchedFrom} · Searched <time dateTime={check.attempt.checkedAt}>{check.attempt.checkedAt.slice(0,10)}</time></p>
          <p>{check.attempt.nextCheck}</p></li>)}</ul></details>}
      {browser.views.length > 0 && <details className="disclosure"><summary className="disclosure">Browser observations ({browser.views.length})</summary><ul className={styles.list}>
        {browser.views.map((view,index) => <li key={view.sourceUrl + index}><strong>{view.area}</strong>
          <p>{view.observation}</p>{view.nextCheck && <p>{view.nextCheck}</p>}
          <small>{[view.viewpoint,view.heading != null && view.heading + "°",view.captureDate ? "Captured " + view.captureDate : "Capture date unknown"].filter(Boolean).join(" · ")}</small>
          <p><a className="text-link" href={view.sourceUrl} target="_blank" rel="noopener noreferrer">Source view ↗</a></p></li>)}
      </ul></details>}
    </div>}
    {review.angleCoverageAvailable === false && <p>{review.angles ? "Some photo records are temporarily unavailable. Coverage below reflects the accessible observations." : "View coverage is temporarily unavailable."}</p>}
    {review.angles && <>
      <p><strong>{review.angles.views.filter(view => view.status === "recent").length} of {review.angles.views.length} relevant views have recent imagery.</strong></p>
      {nextView && <p><strong>Next view</strong> · {nextView.label}. {nextView.nextCheck}</p>}
      <details className="disclosure"><summary className="disclosure">Views to check</summary>
        <small>A recent view shows the identified area clearly within the past {groundFreshnessMonths} months.</small>
        <table className={styles.angleTable}><caption className="sr">Evidence by area and approach</caption>
          <thead><tr><th scope="col">View</th><th scope="col">Coverage</th><th scope="col">Latest capture</th></tr></thead>
          <tbody>{review.angles.views.map(view => <tr key={view.angle}><th scope="row">{view.label}</th><td>{angleLabels[view.status]}</td>
            <td>{view.newestCapture ? <time dateTime={view.newestCapture}>{view.newestCapture}</time> : "—"}
              {view.newestClearCapture && view.newestClearCapture !== view.newestCapture && <small> · Latest clear view {view.newestClearCapture}</small>}
              {view.sourceUrl && <a className="text-link" href={view.sourceUrl} target="_blank" rel="noopener noreferrer" aria-label={"Source for " + view.label}>Source ↗</a>}</td>
          </tr>)}</tbody>
        </table>
      </details>
    </>}
    {review.status !== "reviewed" ? (!record && <p>{pending[review.status]}</p>) : <>
      <small>{["Automated photo review", review.reviewedAt?.slice(0,10), review.model].filter(Boolean).join(" · ")}</small>
      {review.reason && <p>Some imagery could not be checked in this pass.</p>}
      {review.findings.length ? <ul className={styles.list}>{review.findings.map((finding, index) =>
        <li key={finding.sourceUrl + index}>
          <strong>{finding.area}</strong> · {effects[finding.effect]}
          <p>{finding.observation}</p>
          {finding.nextCheck && <p><strong>To establish fit</strong> · {finding.nextCheck}</p>}
          <PhotoSource source={finding}/>
        </li>)}</ul> : <p>The reviewed photos yielded no site-specific findings. The photos leave the stall count unresolved.</p>}
    </>}
  </section>;
}
