import type { BrowserGroundSummary } from "@/lib/spaces/browserGround";

export function browserReviewLabel(review:BrowserGroundSummary) {
  const outcome = review.status === "inspected" ? review.viewCount + (review.viewCount === 1 ? " view inspected" : " views inspected") :
    {"no-panorama":"No panorama found","needs-location":"Location needed","viewer-unavailable":"Viewer unavailable","identity-uncertain":"Site match uncertain"}[review.status];
  return "Street View · " + outcome + " · " + review.reviewedAt.slice(0,10);
}

export function BrowserReviewLink({review,site}:{review?:BrowserGroundSummary|null;site:string}) {
  if (!review) return null;
  return <small><a className="text-link" href={"/space-review?" + new URLSearchParams({site,panel:"space-options"})}>{browserReviewLabel(review)}</a></small>;
}
