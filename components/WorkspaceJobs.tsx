"use client";

import { useEffect, useState } from "react";
import type { FunnelMode } from "@/lib/funnelMode";
import { reviewBadge } from "@/lib/counts";
import { afterPhoneOverlay, closePhoneOverlay, openPhoneOverlay, watchPhoneOverlay } from "@/lib/phoneOverlayHistory";

type Props = {
  active: FunnelMode | "work" | "review" | "compare" | "shortlist" | null;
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
  useEffect(() => { setMore(false); }, [active]);
  useEffect(() => watchPhoneOverlay((key) => {
    if (key === "more") setMore(false);
  }), []);
  useEffect(() => {
    if (more) openPhoneOverlay("more");
    else closePhoneOverlay("more");
  }, [more]);
  useEffect(() => {
    if (!more) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") setMore(false); };
    const away = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target?.closest(".workspace-jobs")) setMore(false);
    };
    window.addEventListener("keydown", close);
    window.addEventListener("mousedown", away);
    return () => {
      window.removeEventListener("keydown", close);
      window.removeEventListener("mousedown", away);
    };
  }, [more]);
  const reviewButton = onReview && <button type="button" className={active === "review" ? "review-launch on" : "review-launch"} aria-current={active === "review" ? "page" : undefined} onClick={onReview}>
    Review{badge.count > 0 && <span className="count-badge" title="Open items in this review queue" data-testid="queue-count">{badge.count}</span>}
    {badge.label && badge.count > 0 && <span className="split" data-testid="review-scope">{badge.label}</span>}
  </button>;
  return <nav className="workspace-jobs" aria-label="Acquisition workspace" onClick={(event) => {
    const target = event.target as HTMLElement | null;
    if (target?.closest(".workspace-more-phone") || target?.closest(".workspace-more-menu")) return;
    if (target?.closest("a")) setMore(false);
  }}>
    {(["universe","pipeline"] as const).map(mode => (
      <button key={mode} type="button" className={active === mode ? "chip on" : "chip"} aria-current={active === mode ? "page" : undefined}
        title={mode === "universe" ? "Find properties and compare locations" : "Acquisition pipeline"}
        onClick={() => onFunnel(mode)}>{mode === "universe" ? "Explore" : "Pipeline"}</button>
    ))}
    {shortlistHref && <a className={active === "shortlist" ? "chip workspace-shortlist on" : "chip workspace-shortlist"} href={shortlistHref} aria-current={active === "shortlist" ? "page" : undefined} title="Acquisition shortlist across markets">Shortlist</a>}
    <span className="workspace-more-desktop">
      {canViewDepotCandidates && <a className="chip" href="/acquisition" title="Depot desk, separate from the shortlist">Depot candidates</a>}
      <button type="button" className={active === "compare" ? "chip on" : "chip"} aria-current={active === "compare" ? "page" : undefined} aria-label="Compare sites" onClick={onCompare}>Compare</button>
      {onWork && <button type="button" className={active === "work" ? "chip on" : "chip"} aria-current={active === "work" ? "page" : undefined} onClick={onWork}>My work</button>}
    </span>
    {reviewButton}
    <button type="button" className="chip workspace-more-phone" aria-expanded={more} onClick={() => setMore(value => !value)}>More</button>
    {more && <div className="workspace-more-menu" role="menu">
      {canViewDepotCandidates && <a className="menu-item" role="menuitem" href="/acquisition">Depot candidates</a>}
      <button type="button" className="menu-item" role="menuitem" onClick={() => afterPhoneOverlay(() => { setMore(false); onCompare(); })}>Compare</button>
      {onWork && <button type="button" className="menu-item" role="menuitem" onClick={() => afterPhoneOverlay(() => { setMore(false); onWork(); })}>My work</button>}
    </div>}
  </nav>;
}
