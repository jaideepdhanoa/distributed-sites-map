"use client";

import { useState } from "react";
import type { FunnelMode } from "@/lib/funnelMode";
import { reviewBadge } from "@/lib/counts";

type Props = {
  active: FunnelMode | "work" | "review" | "compare" | null;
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
  const [more, setMore] = useState(false);
  const reviewButton = onReview && <button type="button" className={active === "review" ? "review-launch on" : "review-launch"} aria-current={active === "review" ? "page" : undefined} onClick={onReview}>
    Review{badge.count > 0 && <span className="count-badge" title="Open items in this review queue" data-testid="queue-count">{badge.count}</span>}
    {badge.label && badge.count > 0 && <span className="split" data-testid="review-scope">{badge.label}</span>}
  </button>;
  return <nav className="workspace-jobs" aria-label="Acquisition workspace">
    {(["universe","pipeline"] as const).map(mode => (
      <button key={mode} type="button" className={active === mode ? "chip on" : "chip"} aria-current={active === mode ? "page" : undefined}
        title={mode === "universe" ? "Find properties and compare locations" : "Acquisition pipeline"}
        onClick={() => onFunnel(mode)}>{mode === "universe" ? "Explore" : "Pipeline"}</button>
    ))}
    {shortlistHref && <a className="chip workspace-shortlist" href={shortlistHref} title="Acquisition shortlist across markets">Shortlist</a>}
    <span className="workspace-more-desktop">
      {canViewDepotCandidates && <a className="chip" href="/acquisition" title="Depot desk, separate from the shortlist">Depot candidates</a>}
      <button type="button" className={active === "compare" ? "chip on" : "chip"} aria-current={active === "compare" ? "page" : undefined} aria-label="Compare sites" onClick={onCompare}>Compare</button>
      {onWork && <button type="button" className={active === "work" ? "chip on" : "chip"} aria-current={active === "work" ? "page" : undefined} onClick={onWork}>My work</button>}
    </span>
    {reviewButton}
    <button type="button" className="chip workspace-more-phone" aria-expanded={more} onClick={() => setMore(value => !value)}>More</button>
    {more && <div className="workspace-more-menu" role="menu">
      {canViewDepotCandidates && <a className="menu-item" role="menuitem" href="/acquisition">Depot candidates</a>}
      <button type="button" className="menu-item" role="menuitem" onClick={() => { setMore(false); onCompare(); }}>Compare</button>
      {onWork && <button type="button" className="menu-item" role="menuitem" onClick={() => { setMore(false); onWork(); }}>My work</button>}
    </div>}
  </nav>;
}
