"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import type { GeoJSONSource, Map as StreetMap, MapMouseEvent, Marker, StyleSpecification } from "maplibre-gl";
import { mutedPositronStyle } from "@/lib/mutedStyle";
import { satelliteSources } from "@/lib/mapBasemaps";
import { watchFirstBasemapTile } from "@/lib/basemapLoad";
import type { MarketArea } from "@/lib/acquisition/marketAreas";

export type CandidatePin = { id: string; name: string; basis: string; point: [number, number] };
type Props = {
  pins: CandidatePin[];
  areas: MarketArea[];
  selectedId?: string | null;
  onSelect: (id: string) => void;
  onMarket: (market: string) => void;
};

const imagery: StyleSpecification = {
  version: 8,
  glyphs: "https://demotiles.maplibre.org/font/{fontstack}/{range}.pbf",
  sources: satelliteSources,
  layers: [{ id: "imagery", type: "raster", source: "imagery" }, { id: "labels", type: "raster", source: "labels" }],
};

function arrangeMarketButtons(markers: Marker[]) {
  const occupied: DOMRect[] = [];
  for (const marker of markers) {
    const button = marker.getElement();
    button.hidden = false;
    const at = button.getBoundingClientRect();
    // While zoomed out, retain larger markets first. The filter lists every market.
    button.hidden = occupied.some(other => at.x < other.right + 3 && at.right + 3 > other.x &&
      at.y < other.bottom + 3 && at.bottom + 3 > other.y);
    if (!button.hidden && at.width && at.height) occupied.push(at);
  }
}

export default function CandidateMapCanvas({ pins, areas, selectedId, onSelect, onMarket }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const mapRef = useRef<StreetMap | null>(null);
  const [basemap, setBasemap] = useState<"positron" | "satellite">("positron");
  const [retry, setRetry] = useState(0);
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState<StreetMap | null>(null);
  const [overlaps, setOverlaps] = useState<string[]>([]);
  const camera = useRef<{ center: [number, number]; zoom: number; geometry: string } | null>(null);
  const events = useRef({ onSelect, onMarket });
  events.current = { onSelect, onMarket };
  const geometry = JSON.stringify([pins.map(p => [p.id, p.point, p.basis]), areas]);
  const latest = useRef({ pins, areas, geometry });
  latest.current = { pins, areas, geometry };
  const fitKey = useRef("");
  const byId = useMemo(() => new Map(pins.map(pin => [pin.id, pin])), [pins]);

  useEffect(() => {
    let active = true;
    let map: StreetMap | undefined, stop: (() => void) | undefined, resize: ResizeObserver | undefined;
    const fail = () => { if (active) setFailed(true); };
    setFailed(false);
    setReady(null);
    setOverlaps([]);
    async function init() {
      const [ml, style] = await Promise.all([import("maplibre-gl"), basemap === "satellite" ? imagery : mutedPositronStyle()]);
      if (!active || !host.current) return;
      ml.setWorkerUrl("/maplibre-gl-worker.js");
      const saved = camera.current;
      const restore = saved && saved.geometry === latest.current.geometry;
      const current = new ml.Map({ container: host.current, style, center: restore ? saved.center : [0, 23],
        zoom: restore ? saved.zoom : 1, pixelRatio: Math.min(window.devicePixelRatio || 1, 2) });
      map = current;
      mapRef.current = current;
      fitKey.current = restore ? saved.geometry : "";
      current.addControl(new ml.NavigationControl({ showCompass: false }), "top-right");
      resize = new ResizeObserver(() => current.resize());
      resize.observe(host.current);
      stop = watchFirstBasemapTile(current, style, () => !!host.current?.getClientRects().length, fail);
      current.on("load", () => {
        if (!active) return;
        current.addSource("properties", { type: "geojson", data: { type: "FeatureCollection", features: [] },
          cluster: true, clusterRadius: 36, clusterMaxZoom: 15 });
        current.addLayer({ id: "property-dots", type: "circle", source: "properties", paint: {
          "circle-radius": ["case", ["has", "point_count"], 17, 8],
          "circle-color": ["case", ["in", ["get", "basis"], ["literal", ["Address match", "City assumed from market", "Postcode area"]]], "#976c2c", "#1e4636"],
          "circle-stroke-width": 2, "circle-stroke-color": "#fffdf8",
        } });
        if (style.glyphs) current.addLayer({ id: "property-count", type: "symbol", source: "properties", filter: ["has", "point_count"],
          layout: { "text-field": ["get", "point_count_abbreviated"], "text-size": 13 }, paint: { "text-color": "#fffdf8" } });
        current.addSource("selection", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
        current.addLayer({ id: "selected-property", type: "circle", source: "selection",
          paint: { "circle-radius": 13, "circle-color": "transparent", "circle-stroke-width": 3, "circle-stroke-color": "#1d6d95" } });
        current.on("mouseenter", "property-dots", () => { current.getCanvas().style.cursor = "pointer"; });
        current.on("mouseleave", "property-dots", () => { current.getCanvas().style.cursor = ""; });
        current.on("click", "property-dots", async (event: MapMouseEvent) => {
          const items = current.queryRenderedFeatures(event.point, { layers: ["property-dots"] });
          const first = items[0];
          if (!first || first.geometry.type !== "Point") return;
          if (typeof first.properties.cluster_id === "number") {
            const zoom = await (current.getSource("properties") as GeoJSONSource).getClusterExpansionZoom(first.properties.cluster_id).catch(() => null);
            if (active && zoom !== null) current.easeTo({ center: first.geometry.coordinates as [number, number], zoom });
          } else {
            const ids = [...new Set(items.map(item => String(item.properties.id)).filter(Boolean))];
            if (ids.length === 1) events.current.onSelect(ids[0]);
            else setOverlaps(ids);
          }
        });
        setReady(current);
      });
    }
    init().catch(fail);
    return () => {
      active = false;
      if (map) {
        const center = map.getCenter();
        camera.current = { center: [center.lng, center.lat], zoom: map.getZoom(), geometry: fitKey.current };
      }
      stop?.(); resize?.disconnect(); map?.remove(); mapRef.current = null;
    };
  }, [basemap, retry]);

  useEffect(() => {
    if (!ready || ready !== mapRef.current) return;
    const current = ready;
    let active = true;
    const markers: Marker[] = [];
    const arrange = () => arrangeMarketButtons(markers);
    const { pins: currentPins, areas: currentAreas } = latest.current;
    const features = { type: "FeatureCollection" as const, features: currentPins.map(pin => ({
      type: "Feature" as const, geometry: { type: "Point" as const, coordinates: pin.point }, properties: { id: pin.id, basis: pin.basis },
    })) };
    (current.getSource("properties") as GeoJSONSource).setData(features);
    setOverlaps([]);
    void import("maplibre-gl").then(ml => {
      if (!active) return;
      const bounds = new ml.LngLatBounds();
      for (const pin of currentPins) bounds.extend(pin.point);
      for (const area of currentAreas) {
        bounds.extend(area.center);
        const button = document.createElement("button");
        button.type = "button";
        button.className = "paper-btn market-marker acq-market-bubble";
        button.setAttribute("aria-label", area.market + ", " + area.count + " candidates without a property pin");
        button.title = "Market area · " + area.market;
        const count = document.createElement("span");
        count.className = "market-count"; count.textContent = String(area.count);
        button.append(area.market, count);
        button.onclick = event => {
          event.stopPropagation();
          events.current.onMarket(area.market);
          current.easeTo({ center: area.center, zoom: Math.max(8, current.getZoom()) });
        };
        markers.push(new ml.Marker({ element: button }).setLngLat(area.center).addTo(current));
      }
      if (!bounds.isEmpty() && fitKey.current !== geometry) {
        current.fitBounds(bounds, { padding: Math.min(64, Math.max(24, current.getContainer().clientWidth / 9)),
          maxZoom: currentPins.length ? 15 : 8, duration: 0 });
      }
      fitKey.current = geometry;
      arrange(); current.on("move", arrange);
    });
    return () => {
      active = false;
      current.off("move", arrange);
      for (const marker of markers) marker.remove();
    };
  }, [ready, geometry]);

  useEffect(() => {
    if (!ready || ready !== mapRef.current) return;
    const pin = latest.current.pins.find(item => item.id === selectedId);
    (ready.getSource("selection") as GeoJSONSource).setData({
      type: "FeatureCollection",
      features: pin ? [{ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: pin.point } }] : [],
    });
    if (pin && (!ready.getBounds().contains(pin.point) || ready.getZoom() < 9)) {
      ready.easeTo({ center: pin.point, zoom: Math.max(11, ready.getZoom()) });
    }
  }, [ready, selectedId, geometry]);

  return <div className="candidate-geography">
    <div ref={host} className="candidate-canvas" aria-label="Acquisition property locations" hidden={failed}/>
    {failed && <div className="candidate-cartographic-fallback">
      {/* Local, public-domain Natural Earth 1:110m land outline, with the same source revision as marketAreas. */}
      <div className="candidate-world" aria-label="World market overview">
        {areas.map(area => <span key={area.market} className="candidate-world-dot" title={area.market} style={{
          left: (area.center[0] + 180) / 360 * 100 + "%", top: (90 - area.center[1]) / 180 * 100 + "%",
        }}/>)}
      </div>
      <div className="candidate-fallback-note"><strong>Interactive map unavailable</strong>
        <span>Use the candidate list or retry the map.</span>
        <button type="button" className="text-link" onClick={() => setRetry(n => n + 1)}>Retry map</button>
      </div>
      {areas.length > 0 && <div className="candidate-fallback-markets" aria-label="Filter by market">
        {areas.map(area => <button key={area.market} className="paper-btn market-marker" type="button"
          onClick={() => onMarket(area.market)}>{area.market}<span className="market-count">{area.count}</span></button>)}
      </div>}
    </div>}
    {!failed && <div className="segmented candidate-basemap" role="group" aria-label="Basemap">
      {(["satellite", "positron"] as const).map(value => <button key={value} type="button" className={`segmented ${basemap === value ? "on" : ""}`}
        aria-pressed={value === basemap} onClick={() => setBasemap(value)}>{value === "satellite" ? "Satellite" : "Streets"}</button>)}
    </div>}
    {overlaps.some(id => byId.has(id)) && <div className="acq-map-overlap"><strong>Properties at this location</strong>
      {overlaps.map(id => byId.has(id) && <button key={id} className="text-link" type="button" onClick={() => onSelect(id)}>{byId.get(id)?.name}</button>)}
      <button className="text-link" type="button" onClick={() => setOverlaps([])}>Dismiss</button></div>}
  </div>;
}
