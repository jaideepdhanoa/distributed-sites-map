import type { PhotoCheck } from "@/lib/spaces/photoChecks";
import { isHistoricalCapture } from "@/lib/spaces/angleCoverage";
import type { BrowserGroundSummary } from "@/lib/spaces/browserGround";
import styles from "./GroundReview.module.css";

type Source = Pick<PhotoCheck, "date" | "attribution" | "sourceUrl" | "licenseUrl">;

export function browserReviewLabel(review:BrowserGroundSummary) {
  const outcome = review.status === "inspected" ? review.viewCount + (review.viewCount === 1 ? " view inspected" : " views inspected") :
    {"no-panorama":"No panorama found","needs-location":"Location needed","viewer-unavailable":"Viewer unavailable","identity-uncertain":"Site match uncertain"}[review.status];
  return "Street View · " + outcome + " · " + review.reviewedAt.slice(0,10);
}

export function BrowserReviewLink({review,site}:{review?:BrowserGroundSummary|null;site:string}) {
  if (!review) return null;
  return <small><a className="text-link" href={"/space-review?" + new URLSearchParams({site,panel:"space-options"})}>{browserReviewLabel(review)}</a></small>;
}

export function PhotoSource({ source }: { source: Source }) {
  return <small>
    {source.date && <>{isHistoricalCapture(source.date) ? "Historical photo" : "Photographed"} <time dateTime={source.date}>{source.date}</time> · </>}
    {source.attribution}
    {/^(https:\/\/|\/api\/data\/photos\/)/.test(source.sourceUrl) && <> · <a className="text-link" href={source.sourceUrl} target="_blank" rel="noopener noreferrer">Source photo ↗</a></>}
    {source.licenseUrl === "https://creativecommons.org/licenses/by-sa/4.0/" && <> · <a className="text-link" href={source.licenseUrl} target="_blank" rel="noopener noreferrer">CC BY-SA 4.0</a></>}
  </small>;
}

function Finding({ check }: { check: PhotoCheck }) {
  return <div>
    <p><strong>{check.effect === "constraint" ? "Operating constraint" : "Possible spare area"} · {check.area}</strong></p>
    <p>{check.observation}</p>
    {check.nextCheck && <p><b>Next check</b> · {check.nextCheck}</p>}
    <small>ChatGPT photo review · {check.anchored ? <>Matched to a drawn area{check.landmark && <> · {check.landmark}</>}</> : "Map location unconfirmed"} · </small>
    <PhotoSource source={check}/>
  </div>;
}

export default function PhotoFitChecks({ checks }: { checks?: PhotoCheck[] }) {
  if (!checks?.length) return null;
  const priority = (check: PhotoCheck) => check.effect === "constraint" ? (check.anchored ? 0 : 1) : 2;
  const [lead, ...others] = [...checks].sort((a, b) => priority(a) - priority(b));
  return <div className={styles.photoChecks} role="group" aria-label="ChatGPT findings on spare space">
    <Finding check={lead}/>
    {others.length > 0 && <details className="disclosure">
      <summary className="disclosure">{others.length} more photo {others.length === 1 ? "finding" : "findings"}</summary>
      {others.map((check, index) => <Finding key={check.sourceUrl + index} check={check}/>)}
    </details>}
  </div>;
}
