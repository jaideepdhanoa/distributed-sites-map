"use client";

import { useSearchParams } from "next/navigation";
import Wordmark from "./Wordmark";

const MARKETS: Record<string, string> = { PHX: "Phoenix", LAS: "Las Vegas", MIA: "Miami" };

/** The same workspace links as the map, kept on screens that used to drop the nav. */
export default function AppChrome({ current }: { current: "shortlist" | "review" }) {
  const params = useSearchParams();
  const market = params.get("market") || "";
  const back = params.get("returnTo") || "/";
  const marketQuery = market ? `&market=${encodeURIComponent(market)}` : "";
  const mapHref = (() => {
    if (!back.startsWith("/") || back.startsWith("//")) return "/";
    try {
      const url = new URL(back, "https://local.invalid");
      url.searchParams.delete("view");
      url.searchParams.delete("review");
      const search = url.searchParams.toString();
      return (url.pathname === "/" ? "/" : url.pathname) + (search ? `?${search}` : "");
    } catch {
      return "/";
    }
  })();
  return (
    <header className="app-chrome">
      <Wordmark level="p" />
      <nav className="workspace-jobs" aria-label="Acquisition workspace">
        <a className="chip" href={mapHref}>Map</a>
        <a className="chip" href={`/?view=list${market ? `&city=${encodeURIComponent(market)}` : ""}`}>List</a>
        <a className={current === "shortlist" ? "chip on" : "chip"} href={`/selection-review?disposition=Shortlist${marketQuery}`} aria-current={current === "shortlist" ? "page" : undefined} aria-label="Acquisition shortlist">Shortlist</a>
        <a className="chip" href={`/?review=1&i=1${market ? `&qmarket=${encodeURIComponent(market)}` : ""}`}>Review</a>
      </nav>
      {market ? <p className="app-chrome-scope">{MARKETS[market] || market} · this market</p> : <p className="app-chrome-scope">All markets</p>}
    </header>
  );
}
