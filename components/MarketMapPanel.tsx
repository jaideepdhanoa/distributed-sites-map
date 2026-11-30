import { useEffect, useState } from "react";
import MapPanelGrip from "./MapPanelGrip";
import { ChevronDown } from "lucide-react";
import { inMapArea, type MapArea } from "@/lib/geoFilter";
import { formatMarket, marketColor, marketColors, marketMeasures, missingColor, sortMarketRows, type MarketMetric, type MarketRow } from "@/lib/marketContext";
import { costBands, isSiteMeasure, sortSiteRows, spaceBands, type MapMeasure, type SiteMeasure } from "@/lib/siteMeasures";

type Props = {
  metric: MapMeasure; choose: (metric: MapMeasure | null) => void; rows: MarketRow[]; area: MapArea | null;
  clustered: boolean;
  signedIn: boolean;
  missingLocations: number;
  showMissing: () => void;
  pick: (id: string) => void;
  openSpaces: (id: string) => void;
  spot: (point: [number,number] | null) => void;
};

const siteNotes: Record<SiteMeasure, string> = {
  cost: "Compared with this site's depot benchmark. A ring is a planning-rate utility estimate or an estimated stall count. A solid pin is a firm price on a map-drawn or verified layout.",
  spaces: "Under 4 is below the acquisition minimum. A ring is a system estimate, a workbook estimate, or an assumed count. A solid pin is map-drawn or verified. Gray needs a measurement.",
};

export default function MarketMapPanel({metric, choose, rows, area, pick, openSpaces, spot, clustered, signedIn, missingLocations, showMissing}: Props) {
  const [open, setOpen] = useState(() => typeof window !== "undefined" && window.matchMedia("(min-width: 768px)").matches);
  const [limit,setLimit] = useState(12);
  const [sort,setSort] = useState<{key:MapMeasure; desc:boolean} | null>(null);
  const [estimatesOnly,setEstimatesOnly] = useState(false);
  useEffect(()=>()=>spot(null),[spot]);
  const site = isSiteMeasure(metric);
  const measure = site ? null : marketMeasures[metric];
  const inView = rows.filter(row=>inMapArea(...row.point,area));
  const listed = site && metric === "spaces" && estimatesOnly ? inView.filter(row => row.site?.spaces.estimate) : inView;
  const sortKey = sort?.key ?? metric;
  const desc = sort?.desc ?? (metric !== "washes" && metric !== "cost");
  const ordered = site ? sortSiteRows(listed, metric, sortKey === metric ? desc : metric !== "cost") : sortMarketRows(listed, (sortKey === "cost" || sortKey === "spaces" ? metric : sortKey) as MarketMetric, desc);
  const known = site ? inView.filter(row => row.site?.[metric].known).length : inView.filter(row => row.evidence[metric] != null).length;
  const trade = !site && metric !== "traffic" && metric !== "washes";
  const columns: MarketMetric[] = trade ? [metric as MarketMetric, "washes"] : ["traffic", "washes"];
  function change(next: MapMeasure) { setSort(null); setLimit(12); setEstimatesOnly(false); choose(next); }
  function header(key: MarketMetric) {
    const label = key === "traffic" ? "Vehicles/day" : key === "washes" ? "Washes · 1 mi" : marketMeasures[key].title;
    const active = !site && sortKey === key;
    return <th key={key} scope="col" aria-sort={!active ? "none" : desc ? "descending" : "ascending"}>
      <button type="button" className="sort-header" onClick={()=>setSort({key,desc:sortKey === key ? !desc : key !== "washes"})}>{label}{active ? (desc ? " ↓" : " ↑") : ""}</button>
    </th>;
  }
  const swatch = (color: string, mark: "solid" | "ring") =>
    <i className={mark === "ring" ? "ring" : undefined} style={mark === "ring" ? { borderColor: color } : { background: color }} />;
  return <aside data-map-panel="market" className="market-panel" aria-label="Market context map">
    <header><div className="panel-grip-row"><MapPanelGrip label="Market context" /><h2>Market context</h2></div><button type="button" className="close" aria-label="Close market context" onClick={()=>choose(null)}>×</button></header>
    <div className="segmented market-tabs" role="group" aria-label="Market measure">
      {([["traffic","Traffic"],["washes","Nearby washes"],["population","Trade area"]] as const).map(([key,label])=>{
        const active = !site && (key === metric || (key === "population" && trade));
        return <button type="button" key={key} className={active ? "segmented on" : "segmented"} aria-pressed={active} onClick={()=>change(key)}>{label}</button>;
      })}
    </div>
    {signedIn && <select className="secondary" aria-label="Site measure" value={site ? metric : ""} onChange={event => {
      const next = event.target.value;
      if (next === "cost" || next === "spaces") change(next);
      else if (site) change("traffic");
    }}>
      <option value="">Site measures</option>
      <option value="cost">Cost per charge</option>
      <option value="spaces">Charging spaces</option>
    </select>}
    {trade && <select className="secondary" aria-label="Trade-area measure" value={metric} onChange={event=>change(event.target.value as MarketMetric)}>
      {(["population","growth","income"] as const).map(key=><option key={key} value={key}>{marketMeasures[key].title} · 3 miles</option>)}</select>}
    {measure && <p className="market-unit">{measure.title} · {measure.unit}</p>}
    {site && <p className="market-unit">{metric === "cost" ? "Cost per charge" : "Charging spaces"} · {siteNotes[metric]}</p>}
    <div className="market-legend">{site
      ? [...(metric === "cost" ? costBands : spaceBands).map(band => ({ label: band.label, color: band.color })), { label: metric === "spaces" ? "Needs measurement" : "No figure", color: missingColor }].map(band =>
        <span key={band.label}><i style={{background:band.color}}/>{band.label}</span>)
      : [...(measure?.bands ?? []), "Missing"].map((label,i)=><span key={label}><i style={{background:marketColors[i] || missingColor}}/>{label}</span>)}
      {site && <span><i className="ring" style={{borderColor:"#1c1914"}}/>Estimate</span>}
    </div>
    {clustered && <p className="market-unit">{metric === "cost" ? "Group labels count sites with a figure. They do not average the price." : "Group labels show readings / mapped sites."}</p>}
    {metric === "spaces" && <label className="market-estimate"><input type="checkbox" className="check" checked={estimatesOnly} onChange={event => { setEstimatesOnly(event.target.checked); setLimit(12); }} />Estimate only</label>}
    {missingLocations > 0 && <button type="button" className="text-link market-unplaced only-mobile" onClick={showMissing}>{missingLocations} {missingLocations === 1 ? "site needs" : "sites need"} a location</button>}
    <button type="button" className="paper-btn market-view-toggle" aria-expanded={open} onClick={()=>{setOpen(!open);spot(null);}}>
      <span>Sites in view <b>{inView.length}</b></span><small>{estimatesOnly && metric === "spaces" ? listed.length + " estimates" : known + " with data"}</small><ChevronDown size={16}/></button>
    {open && <div className="market-table-scroll">
      {listed.length ? <table><thead><tr><th scope="col">Site</th>{site
        ? <th scope="col" aria-sort={sortKey !== metric ? "none" : desc ? "descending" : "ascending"}>
            <button type="button" className="sort-header" onClick={()=>setSort({key:metric, desc:sortKey === metric ? !desc : metric !== "cost"})}>{metric === "cost" ? "Cost per charge" : "Spaces"}{sortKey === metric ? (desc ? " ↓" : " ↑") : ""}</button>
          </th>
        : columns.map(header)}</tr></thead>
        <tbody>{ordered.slice(0,limit).map(row => {
          const reading = site ? row.site?.[metric] : undefined;
          return <tr key={row.id} onMouseEnter={()=>spot(row.point)} onMouseLeave={()=>spot(null)}>
            <th scope="row"><button className="text-link" type="button" data-market-site={row.id} title={metric === "spaces" ? "Open spaces" : undefined} onFocus={()=>spot(row.point)} onBlur={()=>spot(null)} onClick={()=>metric === "spaces" ? openSpaces(row.id) : pick(row.id)}>
              {reading ? swatch(reading.color, reading.mark) : <i style={{background:marketColor(metric as MarketMetric, row.evidence[metric as MarketMetric])}}/>}{row.name}</button></th>
            {reading ? <td title={reading.basis || undefined}>{reading.label}{reading.detail && reading.detail !== reading.label && <small>{reading.detail}</small>}</td>
              : columns.map(key=><td key={key}>{formatMarket(row.evidence[key],key)}{key === "traffic" && row.evidence.trafficBasis === "Site traffic record" && <small>Site reading</small>}</td>)}
          </tr>;
        })}</tbody></table> : <p>{estimatesOnly ? "No estimates in this map area." : "No matching sites in this map area."}</p>}
      {ordered.length > limit && <button type="button" className="text-link" onClick={()=>setLimit(limit+24)}>Show more sites</button>}
    </div>}
  </aside>;
}
