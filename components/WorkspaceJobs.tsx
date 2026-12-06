import type { FunnelMode } from "@/lib/funnelMode";
import { reviewBadge } from "@/lib/counts";

type Props = {
  active: FunnelMode | "work" | "review";
  shortlistHref?: string;
  canViewDepotCandidates: boolean;
  openReviews: number;
  allMarkets: boolean;
  onFunnel: (mode: FunnelMode) => void;
  onCompare: () => void;
  onWork?: () => void;
  onReview?: () => void;
};

export default function WorkspaceJobs({active, shortlistHref, canViewDepotCandidates, openReviews, allMarkets, onFunnel, onCompare, onWork, onReview}: Props) {
  const badge = reviewBadge({count:openReviews, allMarkets});
  return <nav className="workspace-jobs" aria-label="Acquisition workspace">
    {(["universe","pipeline"] as const).map(mode => (
      <button key={mode} type="button" className={active === mode ? "chip on" : "chip"} aria-current={active === mode ? "page" : undefined}
        onClick={() => { if (active !== mode) onFunnel(mode); }}>{mode === "universe" ? "Explore" : "Pipeline"}</button>
    ))}
    {canViewDepotCandidates && <a className="chip" href="/acquisition">Depot candidates</a>}
    {shortlistHref && <a className="chip workspace-shortlist" href={shortlistHref} aria-label="Acquisition shortlist"><span className="only-desktop">Acquisition </span>Shortlist</a>}
    <button type="button" className="chip" aria-label="Compare sites" onClick={onCompare}>Compare</button>
    {onWork && <button type="button" className={active === "work" ? "chip on" : "chip"} aria-current={active === "work" ? "page" : undefined} onClick={onWork}>My work</button>}
    {onReview && <button type="button" className={active === "review" ? "review-launch on" : "review-launch"} aria-current={active === "review" ? "page" : undefined} onClick={onReview}>
      Review{badge.count > 0 && <span className="count-badge" title="Open items in this review queue" data-testid="queue-count">{badge.count}</span>}
      {badge.label && badge.count > 0 && <span className="split" data-testid="review-scope">{badge.label}</span>}
    </button>}
  </nav>;
}
