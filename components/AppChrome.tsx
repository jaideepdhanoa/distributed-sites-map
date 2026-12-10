"use client";

import { useSearchParams } from "next/navigation";
import Wordmark from "./Wordmark";

const MARKETS: Record<string, string> = { PHX: "Phoenix", LAS: "Las Vegas", MIA: "Miami" };

/** The same workspace bar as the map, with the current page marked. */
export default function AppChrome({ current }: { current: "shortlist" | "review" }) {
  const params = useSearchParams();
  const market = params.get("market") || "";
  const back = params.get("returnTo") || "/";
  const city = market ? `&city=${encodeURIComponent(market)}` : "";
  const marketQuery = market ? `&market=${encodeURIComponent(market)}` : "";
  const returnTo = back.startsWith("/") && !back.startsWith("//") ? `&returnTo=${encodeURIComponent(back)}` : "";
  const item = (id: string, href: string, label: string, title?: string) => (
    <a className={current === id ? "chip on" : "chip"} href={href} aria-current={current === id ? "page" : undefined} title={title} aria-label={id === "shortlist" ? "Acquisition shortlist" : undefined}>{label}</a>
  );
  return (
    <header className="app-chrome">
      <Wordmark level="p" />
      <nav className="workspace-jobs" aria-label="Acquisition workspace">
        {item("explore", `/?funnel=universe${city}`, "Explore", "All mapped sites")}
        {item("pipeline", `/?funnel=pipeline${city}`, "Pipeline", "Acquisition pipeline")}
        <a className="chip" href="/acquisition" title="Depot desk, separate from the shortlist">Depot candidates</a>
        {item("shortlist", `/selection-review?disposition=Shortlist${marketQuery}${returnTo}`, "Shortlist", "Acquisition shortlist for this market")}
        {item("compare", `/?view=list&selectCompare=1${city}`, "Compare")}
        {item("work", `/?loops=work${city}`, "My work")}
        {item("review", `/?review=1&i=1${market ? `&qmarket=${encodeURIComponent(market)}` : ""}${city}`, "Review")}
      </nav>
      {market ? <p className="app-chrome-scope">{MARKETS[market] || market} · this market</p> : <p className="app-chrome-scope">All markets</p>}
    </header>
  );
}
