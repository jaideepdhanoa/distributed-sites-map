"use client";

import { useSearchParams } from "next/navigation";
import Wordmark from "./Wordmark";
import WorkspaceJobs from "./WorkspaceJobs";

const MARKETS: Record<string, string> = { PHX: "Phoenix", LAS: "Las Vegas", MIA: "Miami" };

/** The same workspace bar as the map, with the current page marked. */
export default function AppChrome({ current }: { current: "shortlist" | "review" }) {
  const params = useSearchParams();
  const market = params.get("market") || "";
  const back = params.get("returnTo") || "/";
  const city = market ? `&city=${encodeURIComponent(market)}` : "";
  const marketQuery = market ? `&market=${encodeURIComponent(market)}` : "";
  const returnTo = back.startsWith("/") && !back.startsWith("//") ? `&returnTo=${encodeURIComponent(back)}` : "";
  return (
    <header className="app-chrome">
      <Wordmark level="p" />
      <WorkspaceJobs
        active={current === "shortlist" ? "shortlist" : "review"}
        shortlistHref={`/selection-review?disposition=Shortlist${marketQuery}${returnTo}`}
        canViewDepotCandidates
        openReviews={0}
        allMarkets
        onFunnel={(mode) => { window.location.href = `/?funnel=${mode}${city}`; }}
        onCompare={() => { window.location.href = `/?view=list&selectCompare=1${city}`; }}
        onWork={() => { window.location.href = `/?loops=work${city}`; }}
        onReview={() => { window.location.href = `/?review=1&i=1${market ? `&qmarket=${encodeURIComponent(market)}` : ""}${city}`; }}
      />
      {market ? <p className="app-chrome-scope">{MARKETS[market] || market} · this market</p> : <p className="app-chrome-scope">All markets</p>}
    </header>
  );
}
