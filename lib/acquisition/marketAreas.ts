import { CITY_VIEW } from "../filter";
import cityCenters from "./cityCenters.json";

export type MarketArea = { market: string; count: number; center: [number, number] };

// General city cartography, never a property location. cityCenters.json is derived
// from Natural Earth v5.1.2 populated places (1:10m, public domain). Keep unique
// city names with population >= 250,000 or capital status, rounded to 0.1 degree.
// https://github.com/nvkelso/natural-earth-vector/tree/ca96624/geojson
const cities: Record<string, number[]> = cityCenters;
const domestic: Record<string, string> = {
  phx: "PHX", phoenix: "PHX", las: "LAS", "las vegas": "LAS", mia: "MIA", miami: "MIA",
};
// Natural Earth names that are not unique worldwide (London, Ontario; Birmingham,
// Alabama) are left out of cityCenters.json. These markets are the UK cities.
// City centres rounded to 0.1 degree, the same precision as cityCenters.json.
const ambiguous: Record<string, number[]> = {
  london: [-0.1, 51.5], birmingham: [-1.9, 52.5],
};

export function marketAreas(markets: string[]): MarketArea[] {
  const counts = new Map<string, number>();
  for (const market of markets) counts.set(market, (counts.get(market) || 0) + 1);
  return [...counts].flatMap(([market, count]) => {
    const key = market.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase();
    const city = Object.hasOwn(domestic, key) ? CITY_VIEW[domestic[key]].center : Object.hasOwn(ambiguous, key) ? ambiguous[key] : Object.hasOwn(cities, key) ? cities[key] : null;
    return city ? [{ market, count, center: [city[0], city[1]] as [number, number] }] : [];
  }).sort((a, b) => b.count - a.count || a.market.localeCompare(b.market));
}
