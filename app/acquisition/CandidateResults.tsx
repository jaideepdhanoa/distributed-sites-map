"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { ArrowUpRight, Building2, MapPin, Navigation, SearchX } from "lucide-react";
import SheetGrid from "@/components/SheetGrid";
import { ChipFace } from "@/components/ChipFace";
import { PhoneCards } from "@/components/PhoneCards";
import { defaultLayout, displayIds, prepareRows, type SheetColumn } from "@/lib/listLayout";
import type { AcquisitionSite } from "@/lib/acquisition/serverTypes";
import { screenAcquisition } from "@/lib/acquisition/screening";
import type { MapLocation } from "@/lib/acquisition/locationPortfolio";
import { displayDate, siteStatus } from "./presentation";

export type CandidateHref = (changes:Record<string,string|null>) => string;
type PinFilter = "all" | "mapped" | "unmapped";
type Props = {
  sites:AcquisitionSite[]; map:boolean; selectedId:string|null; page:number; pins:MapLocation[]|null;
  sourceScope:string; recordSection:string|null; canReadPrivate:boolean; flags:Map<string,{late:boolean;conflict:boolean}>;
  href:CandidateHref; open:(id:string)=>void; close:()=>void; countNoun?:string;
};

function statusTone(site: AcquisitionSite) {
  if (site.decision === "pass" || site.sourceLifecycle === "closed") return "slate";
  if (site.decision === "hold") return "amber";
  if (site.decision === "pursue" || site.sourceLifecycle === "advanced") return "pine";
  return "sage";
}

function statusOrigin(site: AcquisitionSite) {
  if (site.decision) return "Team decision";
  if (site.sourceStatus) return "Source status";
  return "Intake";
}

function CandidateStatus({site}:{site:AcquisitionSite}) {
  return <ChipFace className={"stage-pill tone-"+statusTone(site)} label={siteStatus(site)} detail={statusOrigin(site)}/>;
}

const columns: SheetColumn<AcquisitionSite>[] = [
  {id:"site",label:"Property",text:s=>s.name},
  {id:"market",label:"Market",text:s=>s.market},
  {id:"use",label:"Intended use",text:s=>s.uses.join(" · ")},
  {id:"stage",label:"Status",text:siteStatus},
  {id:"nextStep",label:"Next step",text:s=>s.nextStep||""},
  {id:"owner",label:"Owner",text:s=>s.owner||""},
  {id:"updated",label:"Updated",text:s=>displayDate(s.updatedAt),compare:(a,b)=>a.updatedAt.localeCompare(b.updatedAt)}
];

export default function CandidateResults({sites,map,selectedId,page,pins,sourceScope,recordSection,canReadPrivate,flags,href,open,close,countNoun="matching"}:Props) {
  const [pinFilter,setPinFilter]=useState<PinFilter>("all");
  const readings=useMemo(()=>new Map(sites
    .filter(site=>(canReadPrivate || site.projectReview) && site.sources.length)
    .map(site=>[site.id,screenAcquisition(site)])),[sites,canReadPrivate]);
  function reported(site:AcquisitionSite) {
    const coverage=readings.get(site.id)?.coverage;
    return coverage ? coverage.reported+" / "+coverage.total : "";
  }
  const screeningColumns:SheetColumn<AcquisitionSite>[] = readings.size ? [
    {id:"coverage",label:"Criteria reported",text:reported,sortValue:site=>{
      const coverage=readings.get(site.id)?.coverage;
      return coverage && coverage.total ? coverage.reported/coverage.total : null;
    }},
    {id:"nextCheck",label:"Next evidence check",text:site=>readings.get(site.id)?.uncertainty || ""}
  ] : [];
  const availableColumns = [
    ...columns.slice(0,4),...screeningColumns,...columns.slice(4)
  ].filter(c=>canReadPrivate || (c.id!=="owner" && c.id!=="nextStep"));
  const [layout,setLayout]=useState(()=>({...defaultLayout(availableColumns.map(c=>c.id)),sort:null as ReturnType<typeof defaultLayout>["sort"]}));
  const ids=displayIds(layout,availableColumns.map(c=>c.id),false,[]);
  const sheetColumns=ids.map(id=>availableColumns.find(c=>c.id===id)!);
  const locationById=useMemo(()=>new Map(pins?.map(row=>[row.id,row])),[pins]);
  const filtered=map && pins && pinFilter!=="all"
    ? sites.filter(site=>Boolean(locationById.get(site.id)?.point)===(pinFilter==="mapped"))
    : sites;
  const ordered=map ? filtered : prepareRows(filtered,availableColumns,layout,ids);
  const pages=Math.max(1,Math.ceil(ordered.length/50));
  const current=Math.min(page,pages);
  const rows=ordered.slice((current-1)*50,current*50);
  function evidenceLink(site:AcquisitionSite) {
    return canReadPrivate || site.projectReview ? <Link className="candidate-evidence-link" prefetch={false}
      aria-label={"Property evidence for "+site.name} href={"/properties/"+site.id}><ArrowUpRight size={14} aria-hidden="true"/>Property evidence</Link> : null;
  }
  function siteLink(site:AcquisitionSite) {
    return <Link className="candidate-name acq-record-link" prefetch={false} scroll={false} aria-current={selectedId===site.id?"true":undefined}
      href={href({site:site.id,section:recordSection})}>{site.name}</Link>;
  }
  function cell(site:AcquisitionSite,id:string) {
    if (id==="site") return <div className="candidate-cell-name">{siteLink(site)}{evidenceLink(site)}</div>;
    if (id==="stage") return <div className="candidate-stage"><CandidateStatus site={site}/><small>{statusOrigin(site)}</small></div>;
    return availableColumns.find(c=>c.id===id)?.text(site) || "—";
  }
  const clearColumnFilters=()=>setLayout({...defaultLayout(availableColumns.map(c=>c.id)),sort:null});
  return <div className={"candidate-results "+(map?"candidate-rail":"candidate-table")}>
    <header className="candidate-results-heading">
      <div><h2 id="candidate-results-title">{map?"Depot candidates":"Candidate list"}</h2>
        <p>{ordered.length.toLocaleString()} {countNoun} <span className="candidate-scope">· {sourceScope}</span></p></div>
      {map && pins && <label className="candidate-pin-select"><span className="sr">Filter by map location</span>
        <select className="secondary" aria-label="Filter by map location" value={pinFilter} onChange={e=>setPinFilter(e.target.value as PinFilter)}>
          <option value="all">All locations</option><option value="mapped">Mapped</option><option value="unmapped">Without a visible pin</option>
        </select></label>}
    </header>
    {!ordered.length ? <div className="candidate-empty"><SearchX size={26} aria-hidden="true"/><h3>No matching candidates</h3>
      <p>Change the market, intended use, status or search.</p>
      {map && pinFilter!=="all" && <button className="text-link" type="button" onClick={()=>setPinFilter("all")}>Show all locations</button>}
      {!map && Object.keys(layout.filters).length>0 && <button className="text-link" type="button" onClick={clearColumnFilters}>Clear column filters</button>}
    </div> : map ? <ul className="candidate-cards acq-map-sites">{rows.map(site=>{
      const location=locationById.get(site.id);
      const flag=flags.get(site.id);
      const reading=readings.get(site.id);
      return <li key={site.id} className={selectedId===site.id?"selected":undefined}>
        <div className="candidate-row-symbol" aria-hidden="true">{location?.point?<MapPin size={17}/>:<Building2 size={17}/>}</div>
        <div className="candidate-row-info">{siteLink(site)}
          <p>{[site.market,...site.uses].filter(Boolean).join(" · ") || "Use unconfirmed"}</p>
          <div className="candidate-row-state"><CandidateStatus site={site}/><small>{statusOrigin(site)}</small>{flag?.conflict && <small>Conflicting evidence</small>}{flag?.late && <small>First decision past due</small>}</div>
          {location && location.basis!=="Summary only" && <small className="candidate-location"><Navigation size={11} aria-hidden="true"/>{location.basis}{location.point && " · "+location.point.latitude.toFixed(5)+", "+location.point.longitude.toFixed(5)}</small>}
          {reading && <div className="candidate-coverage" title="Criteria with a recorded source value for this use">
            <span className="candidate-coverage-track" aria-hidden="true"><i style={{width:(100*reading.coverage.reported/Math.max(1,reading.coverage.total))+"%"}}/></span>
            {reading.coverage.reported}/{reading.coverage.total} criteria reported
          </div>}
          {evidenceLink(site)}
        </div>
      </li>;
    })}</ul> : <div className="candidate-table-body">
      <SheetGrid rows={rows} rowId={s=>s.id} columns={sheetColumns} layout={layout} onLayout={setLayout}
        selectedId={selectedId} onOpen={open} onClose={close} renderCell={cell} labelledBy="candidate-results-title" wrapIds={["site","stage","use","nextStep","nextCheck"]}/>
      <PhoneCards commonStage="" rows={rows.map(site=>({id:site.id,name:site.name,stage:siteStatus(site),tone:statusTone(site),
        stageNote:statusOrigin(site),address:[site.market,...site.uses].filter(Boolean).join(" · "),facts:[reported(site) ? reported(site)+" criteria reported" : "",displayDate(site.updatedAt)],
        action:site.nextStep || readings.get(site.id)?.uncertainty,actionLabel:site.nextStep?"Next step":"Check",selected:selectedId===site.id,secondaryAction:evidenceLink(site),onOpen:()=>open(site.id)}))}/>
    </div>}
    {pages>1 && <nav className="candidate-pagination" aria-label="Intake pages">
      {current>1 && <Link scroll={false} href={href({page:String(current-1)})}>Previous</Link>}
      <span>Page {current} of {pages}</span>
      {current<pages && <Link scroll={false} href={href({page:String(current+1)})}>Next</Link>}
    </nav>}
  </div>;
}
