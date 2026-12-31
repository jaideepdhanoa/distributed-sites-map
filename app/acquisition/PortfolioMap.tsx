"use client";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import "maplibre-gl/dist/maplibre-gl.css";
import type { AcquisitionSite } from "@/lib/acquisition/serverTypes";
import type { MapLocation } from "@/lib/acquisition/locationPortfolio";
import { marketAreas } from "@/lib/acquisition/marketAreas";
import CandidateMapCanvas, { type CandidatePin } from "./CandidateMapCanvas";
import "./portfolioMap.css";

type Props = {
  sites: AcquisitionSite[];
  selectedId?: string | null;
  onSelect?: (id: string) => void;
  onMarket?: (market: string) => void;
  onLocations?: (locations: MapLocation[] | null) => void;
  adjacentList?: boolean;
};

export default function PortfolioMap({ sites, selectedId, onSelect, onMarket, onLocations, adjacentList }: Props) {
  const search = useSearchParams();
  const router = useRouter();
  const [revision, setRevision] = useState(0);
  const [response, setResponse] = useState<{ key: string; locations: MapLocation[]; degraded: boolean; failed: boolean } | null>(null);
  const included = useMemo(() => sites.filter(site => site.recordKind !== "example"), [sites]);
  const key = included.map(site => site.id + ":" + site.version).sort().join(",");

  useEffect(() => {
    const ctl = new AbortController();
    async function load() {
      const ids = key ? key.split(",").map(entry => entry.split(":")[0]) : [];
      const locations: MapLocation[] = [];
      let degraded = false;
      for (let start = 0; start < ids.length; start += 100) {
        const batches = [ids.slice(start, start + 50), ids.slice(start + 50, start + 100)].filter(batch => batch.length);
        await Promise.all(batches.map(async batch => {
          const res = await fetch("/api/acquisition/map?" + new URLSearchParams({ ids: batch.join(",") }), { cache: "no-store", signal: ctl.signal });
          if (!res.ok) throw Error("Map location read failed");
          const result = await res.json() as { locations: MapLocation[]; linkedUnavailable?: boolean };
          if (!Array.isArray(result.locations)) throw Error("Invalid locations");
          locations.push(...result.locations);
          degraded ||= !!result.linkedUnavailable;
        }));
      }
      if (!ctl.signal.aborted) setResponse({ key, locations, degraded, failed: false });
    }
    load().catch(() => {
      if (!ctl.signal.aborted) setResponse({ key, locations: [], degraded: false, failed: true });
    });
    return () => ctl.abort();
  }, [key, revision]);

  const data = response?.key === key ? response : null;
  const locations = data && !data.failed ? data.locations : null;
  useEffect(() => { onLocations?.(locations); }, [locations, onLocations]);
  const geography = useMemo(() => {
    const allowed = new Map(locations?.map(location => [location.id, location]));
    const pins: CandidatePin[] = [], unpinnedMarkets: string[] = [];
    for (const site of included) {
      const location = allowed.get(site.id);
      if (!location) continue;
      if (location.point) {
        pins.push({ id: site.id, name: site.name, basis: location.basis, point: [location.point.longitude, location.point.latitude] });
      } else unpinnedMarkets.push(site.market);
    }
    return { pins, unpinned: unpinnedMarkets.length, areas: marketAreas(unpinnedMarkets) };
  }, [locations, included]);
  const { pins, areas, unpinned } = geography;
  const grouped = areas.reduce((total, area) => total + area.count, 0);
  function openSite(id: string) {
    if (onSelect) return onSelect(id);
    const next = new URLSearchParams(search.toString());
    next.set("site", id); next.set("view", "map"); next.set("section", "evidence");
    router.push("/acquisition?" + next, { scroll: false });
  }
  function openMarket(market: string) {
    if (onMarket) return onMarket(market);
    const next = new URLSearchParams(search.toString());
    next.set("market", market); next.set("view", "map"); next.delete("site"); next.delete("section"); next.delete("page");
    router.push("/acquisition?" + next, { scroll: false });
  }

  return <section className="acq-portfolio-map" aria-label="Candidate locations">
    {pins.length || areas.length ? <CandidateMapCanvas pins={pins} areas={areas} selectedId={selectedId} onSelect={openSite} onMarket={openMarket}/>
      : <div className="candidate-location-state">
        <div className="candidate-world" aria-hidden="true"/>
        <div role="status" className="candidate-fallback-note">
          {!data ? <strong>Loading property locations…</strong> : data.failed ? <>
            <strong>Property locations unavailable</strong>
            <button type="button" className="text-link" onClick={() => setRevision(r => r + 1)}>Retry locations</button>
          </> : <><strong>{sites.length ? "No visible locations for this selection" : "No matching candidates"}</strong>
            <span>{sites.length ? "Review the candidates in the list." : "Change the filters to see candidates."}</span></>}
        </div>
      </div>}
    {data && !data.failed && <div className="candidate-map-key">
      <strong>{pins.length} mapped · {unpinned} without a visible pin</strong>
      {areas.length > 0 && <span><i className="candidate-key-area" aria-hidden="true"/>{grouped} shown by market area</span>}
      {pins.some(pin => pin.basis === "Address match") && <span><i className="candidate-key-match" aria-hidden="true"/>Approximate address match</span>}
      {pins.some(pin => pin.basis === "City assumed from market") && <span><i className="candidate-key-match" aria-hidden="true"/>Approximate match, city assumed from market</span>}
      {pins.some(pin => pin.basis === "Postcode area") && <span><i className="candidate-key-match" aria-hidden="true"/>Approximate UK postcode centre</span>}
      {pins.some(pin => pin.basis !== "Address match" && pin.basis !== "City assumed from market" && pin.basis !== "Postcode area") && <span><i className="candidate-key-source" aria-hidden="true"/>Source or reviewed pin</span>}
      {data.degraded && <span role="status">Linked coordinates temporarily unavailable</span>}
    </div>}
    {!adjacentList && included.length > 0 && <ul className="acq-map-sites">{included.map(site => <li key={site.id}>
      <button type="button" className="text-link" onClick={() => openSite(site.id)}>{site.name}</button>
    </li>)}</ul>}
  </section>;
}
