import {useEffect, useRef, type ReactNode} from "react";
import {ChevronLeft, ChevronRight} from "lucide-react";
import {screenLedger} from "@/lib/charging/screenLedger";
import {layoutLabel} from "@/lib/decisionCopy";
import {filedApproach, namedSketch} from "@/lib/spaces/layoutAnnotations";
import type {LayoutTrial} from "@/lib/spaces/layoutStudy";
import type {MapSpaceSite} from "@/lib/spaces/mapCatalog";
import type {Aerial, Point} from "@/lib/spaces/options";
import {sketchCase, type ParcelCase} from "@/lib/spaces/parcelLayout";
import type {VisitAnalysis} from "@/lib/spaces/visitAnalysis";
import styles from "./MapLayouts.module.css";

type Item=VisitAnalysis["cases"][number];
type Choice={
  key:string; title:string; label:string; group:string; frame:Aerial; site:MapSpaceSite;
  sketch:ReturnType<typeof namedSketch>; parcel?:Point[]; item?:Item; trial?:LayoutTrial;
  base?:number|null; high?:number|null;
};
const dollars=(n?:number|null)=>n!=null && Number.isFinite(n) ? "$"+n.toFixed(2) : "—";
const title=(c:Choice)=>c.sketch ? layoutLabel(c.sketch.stalls.length, c.title) : c.title;
const status=(c:Choice)=>c.item?.route ? ({partial:"Partial route",test:"Route test",conflict:"Access conflict"})[c.item.route.status]
  : filedApproach(c.sketch).length ? "Proposed approach" : "No approach drawn";

// Keep the review's own coordinate system. A field study can use a different
// image, different banks and different keep-clear polygons from the catalog.
export function mapLayouts(site:MapSpaceSite,frame:Aerial,cases:ParcelCase[],data:VisitAnalysis|undefined,
  trials:LayoutTrial[],shared?:string) {
  const result:Choice[]=[{key:"none",label:"Now",group:"Parcel",title:"Current use",site,frame,sketch:null}];
  function add(key:string,label:string,group:string,name:string,drawing:ParcelCase,item?:Item,trial?:LayoutTrial) {
    const field=!!item?.zones;
    const image=field ? data?.studyImage : frame;
    if (!image) return;
    const target=item?.zones ? {...site,frame:image,zones:item.zones.map(z=>({...z,edited:false}))} : site;
    const raw=sketchCase(drawing,target.zones,image);
    if (!raw) return;
    const route=item?.route;
    if (route && (route.frameId!==image.id || route.mixId!==item?.id || (!field && route.revision!==site.revision))) {
      if (field) return;
      item=undefined;
    }
    const sketch=namedSketch({...raw,approach:item?.route?.approach ?? raw.approach},drawing.rows);
    const ledger=field && item?.route?.status!=="conflict" && item?.ledger?.mixId===item?.id &&
      item?.ledger?.inputs.stalls===raw.stalls.length ? item?.ledger : undefined;
    if (field && item && !ledger && item.ledger) item={...item,ledger:undefined};
    result.push({key,label: item?.route?.status==="conflict" ? "Blocked" : label,group,
      title:name.replace(new RegExp("^"+raw.stalls.length+"\\s*·\\s*"),""),
      frame:image,site:target,sketch,item,trial,parcel:field ? data?.studyOutline : undefined,
      base:ledger ? screenLedger(ledger).perCharge : trial?.base,
      high:ledger && item?.high!=null ? screenLedger(ledger,{upgrade:item.high}).perCharge : trial?.high});
  }
  for (const item of data?.cases ?? []) if (item.zones) {
    const tag=item.id===data?.fieldTest?.first.id ? "Test first" : item.id===data?.fieldTest?.smaller?.id ? "Fallback" : "Field test";
    add(item.id,tag,"Field studies",item.title,item.drawing,item);
  }
  cases.forEach((c,i)=>{
    const match=data?.cases.find(v=>!v.zones && v.id===c.mixId && JSON.stringify(v.drawing.rows)===JSON.stringify(c.rows));
    add(String(i),shared && c.mixId===shared ? "Shared" : c.system ? "Modeled" : "Filed","Site layouts",c.name,c,match);
  });
  for (const trial of trials.slice(1)) add("trial:"+trial.id,"What if","Geometry tests",trial.label,trial.layout,undefined,trial);
  return result;
}

type Props={choices:Choice[]; value:string; choose:(id:string)=>void};
export function LayoutPicker({choices,value,choose}:Props) {
  const index=choices.findIndex(c=>c.key===value);
  const cycle=(step:number)=>choose(choices[(Math.max(0,index)+step+choices.length)%choices.length].key);
  return <div className={styles.picker}>
    <button type="button" className="icon-btn" aria-label="Previous layout" onClick={()=>cycle(-1)}><ChevronLeft size={18}/></button>
    <select className="secondary" aria-label="Charging layout" value={value} onChange={e=>choose(e.target.value)}>
      {index<0 && <option value={value} disabled>Choose a layout</option>}
      {Array.from(new Set(choices.map(c=>c.group))).map(group=><optgroup label={group} key={group}>
        {choices.filter(c=>c.group===group).map(c=><option key={c.key} value={c.key}>{title(c)}</option>)}
      </optgroup>)}
    </select>
    <button type="button" className="icon-btn" aria-label="Next layout" onClick={()=>cycle(1)}><ChevronRight size={18}/></button>
  </div>;
}

function Mini({choice:c}:{choice:Choice}) {
  const {frame,site,sketch,parcel}=c;
  const path=(p:Point[])=>p.map(([x,y])=>[x*frame.width/100,y*frame.height/100].join(",")).join(" ");
  const focus=[...site.zones.flatMap(z=>z.points),...parcel??[],...sketch?.stalls.flat()??[],...filedApproach(sketch)];
  const xs=focus.map(p=>p[0]*frame.width/100),ys=focus.map(p=>p[1]*frame.height/100);
  const box=focus.length ? [Math.min(...xs)-6,Math.min(...ys)-6,Math.max(...xs)-Math.min(...xs)+12,Math.max(...ys)-Math.min(...ys)+12]
    : [0,0,frame.width,frame.height];
  return <svg className={styles.mini} aria-hidden="true" viewBox={box.join(" ")}>
    <image href={frame.src} width={frame.width} height={frame.height} opacity=".84"/>
    {parcel && <polygon points={path(parcel)} fill="none" stroke="#ffdb54" vectorEffect="non-scaling-stroke"/>}
    {sketch?.aisles.map((s,i)=><polygon key={"a"+i} points={path(s)} fill="#efad38" opacity=".62"/>)}
    {sketch?.stalls.map((s,i)=><polygon key={i} points={path(s)} fill="#0861a6" stroke="white" strokeWidth=".55" vectorEffect="non-scaling-stroke"/>)}
    {[filedApproach(sketch),...c.item?.route?.branches??[]].map((p,i)=>p.length>1 && <polyline key={i} fill="none" points={path(p)}
      stroke={c.item?.route?.status==="conflict"?"#ff7955":"#5fffd8"} strokeWidth="1.6" vectorEffect="non-scaling-stroke"/>)}
  </svg>;
}

export function LayoutStrip({choices,value,choose}:Props) {
  const row=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    const list=row.current, active=list?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!list || !active) return;
    const a=active.getBoundingClientRect(),b=list.getBoundingClientRect();
    if(a.left<b.left || a.right>b.right) list.scrollLeft+=a.left-b.left-(b.width-a.width)/2;
  },[value,choices]);
  // Keep the immediate comparisons together. The grouped picker reaches every
  // mix and sensitivity without filling the map with near-identical cards.
  const studies=choices.filter(c=>c.item?.zones);
  const visible=studies.length ? choices.filter(c=>c.key==="none" || c.item?.zones ||
    c.label==="Shared" || c.key===value) : choices;
  return <div ref={row} className={"space-layout-strip "+styles.strip} role="group" aria-label="Compare scenarios">
    {visible.map(c=><button type="button" key={c.key} className={"paper-btn "+styles.card} aria-pressed={value===c.key}
      title={title(c)} aria-label={c.key==="none" ? "Current use" : c.label+" · "+title(c)} onClick={()=>choose(c.key)}>
      <span className={styles.caption}><b>{c.sketch?.stalls.length ?? "Now"}</b>{c.sketch?c.label:"Current use"}</span>
      <Mini choice={c}/>
      <span className={styles.foot}>{c.base!=null ? dollars(c.base)+" / "+dollars(c.high) : c.sketch ? layoutLabel(c.sketch.stalls.length, c.title) : "Area outlines"}</span>
    </button>)}
  </div>;
}

export function LayoutFacts({choice:c,pin,onPin,visible,saved}:{choice:Choice;pin?:number;onPin:(n:number)=>void;visible:boolean;
  saved?:{base:ReactNode;high?:number|null;estimated?:boolean;link:ReactNode}}) {
  const route=c.item?.route;
  if(!c.sketch) return <p>Current use · Select a layout to see proposed stalls and access.</p>;
  return <div className={styles.facts} aria-live="polite">
    <div className={styles.note} data-blocked={route?.status==="conflict"}>
      <small>{c.label} · {visible ? status(c) : "Overlays hidden"}</small>
      <strong>{c.sketch ? layoutLabel(c.sketch.stalls.length, c.title) : c.title}</strong>
    </div>
    {(c.item?.zones || c.trial || saved) && <>
      <div className={styles.metrics+(saved?" mix-price":"")}>
        <div><small>Drawn</small>{c.sketch.stalls.length}</div>
        <div><small>Base</small>{saved ? saved.base : dollars(c.base)}</div>
        <div><small>Higher</small>{dollars(saved ? saved.high : c.high)}</div>
      </div>
      {saved ? <><small>Per charge · {saved.estimated ? "Higher utility estimated at +50%" : "Base and higher utility budgets"}</small>{saved.link}</> : <>
      <small>{c.base!=null ? "Per charge · Base and higher utility budgets" : c.item?.reason || "No matched cost estimate"}</small>
      <small>Conditional only · Operating count unconfirmed</small></>}
    </>}
    {route?.status==="conflict" && <p>Access is blocked. Recheck the path before pricing.</p>}
    {route?.status==="partial" && <p>Verify the turns and exit on site.</p>}
    {!route && !filedApproach(c.sketch).length && <p>Entry, turns and exit still need a traced path.</p>}
    {route && <div className={styles.tests}>
      <strong>What to test</strong>
      {route.checks.map((check,i)=><div key={i} data-route-check={i}>
        <button type="button" className={"text-link "+styles.check} aria-expanded={pin===i} onClick={()=>onPin(i)}>
          <span>{String.fromCharCode(65+i)}</span>{check.title}
        </button>
        {pin===i && <p>{check.text}</p>}
      </div>)}
      <details className="disclosure"><summary className="disclosure">Route notes</summary>
        <p>{route.note}</p><small>{route.source}</small>
      </details>
    </div>}
  </div>;
}
