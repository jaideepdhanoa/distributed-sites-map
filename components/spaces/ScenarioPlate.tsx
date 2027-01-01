"use client";

import {useRef,useState} from "react";
import {type Point,type Aerial,kinds} from "@/lib/spaces/options";
import {feetPerPercent,sketchCase} from "@/lib/spaces/parcelLayout";
import type {VisitAnalysis} from "@/lib/spaces/visitAnalysis";
import {aisleLabel, type GuideMode} from "@/lib/spaces/layoutAnnotations";
import {StudyAerial} from "./StudyAerial";
import {GuideModes} from "./LayoutGuide";

type Layout=VisitAnalysis["cases"][number];
type Props={data:VisitAnalysis;image?:Aerial;item:Layout;select:(id:string)=>void;
  setFocus:(zone:string)=>void;mapMode?:GuideMode;mode:GuideMode;setMode:(mode:GuideMode)=>void};
function midpoint(r:Point[]):Point {
  return [r.reduce((n,p)=>n+p[0],0)/r.length,r.reduce((n,p)=>n+p[1],0)/r.length];
}
function extent(points:Point[]):[number,number,number,number]|undefined {
  if (!points.length) return;
  const x=points.map(p=>p[0]),y=points.map(p=>p[1]);
  const margin=Math.max(3,.11*Math.max(Math.max(...x)-Math.min(...x),Math.max(...y)-Math.min(...y)));
  const left=Math.max(0,Math.min(...x)-margin),top=Math.max(0,Math.min(...y)-margin);
  return [left,top,Math.min(100,Math.max(...x)+margin)-left,Math.min(100,Math.max(...y)+margin)-top];
}
const letter=(i:number)=>i<26?String.fromCharCode(65+i):String(i+1);
const status=(item:Layout)=>item.route ? ({test:"Route test",partial:"Partial route",conflict:"Access conflict"} as const)[item.route.status]
  : item.drawing.approach?.length ? "Filed path · unverified" : "Path needed";

function drawing({data,image}:Props,item:Layout,current=false) {
  const zones=item.zones??data.native;
  const frame=item.zones?data.studyImage:image;
  if(!frame||(!item.zones && frame.id!==data.frameId)) return;
  const sketch=sketchCase(item.drawing,zones,frame);
  if(!sketch) return;
  const rows=item.drawing.rows,route=current?undefined:item.route;
  const approach=current?undefined:route?.approach??sketch.approach;
  const occupied=zones.filter(z=>rows.some(r=>r.area===z.label));
  const points=[...zones.flatMap(z=>z.points),...sketch.stalls.flat(),...sketch.aisles.flat(),
    ...approach??[],...route?.branches?.flat()??[],...route?.obstacles?.flat()??[]];
  const boundary=item.zones?data.studyOutline:undefined;
  const scale=feetPerPercent(frame);
  const photo={frameId:frame.id,src:frame.src,width:frame.width,height:frame.height,
    feetPerPixel:scale ? scale[0]*100/frame.width : undefined,northUp:Boolean(frame.bounds)&&!frame.kind,
    parcel:boundary,source:[frame.source,frame.date||"Undated"].join(" · "),crop:extent([...points,...boundary??[]])};
  const checks:{p:Point;title:string;text:string;area?:string}[]=route?.checks.slice()??[];
  if(!checks.length && approach?.length) checks.push({p:approach[0],title:"Check the approach",text:item.test});
  const areas=current?zones:occupied;
  for(const z of areas) checks.push({p:midpoint(z.points),title:z.label,area:z.label,
    text:z.check||kinds[z.kind].check||"Keep this area open during peak operations."});
  if(!route && approach?.length) checks.push({p:approach[approach.length-1],title:"Trace the return",
    text:"Verify the turn, queue clearance and right to exit. The drawn endpoint alone cannot establish access."});
  const labels=[...route?.labels??[],...zones.map(z=>{
    const count=current?0:rows.reduce((n,r)=>n+(r.area===z.label?r.count:0),0);
    return {p:midpoint(z.points),text:(count?count+" · ":"")+z.label};
  })];
  if(!current && approach?.length) labels.push({p:approach[0],text:"Start test"},
    {p:approach[approach.length-1],text:"Check return"});
  const check={checks,labels,obstacles:route?.obstacles,band:route?.band};
  const view={frameId:frame.id,title:current?"Existing use":item.title,currentUse:current,
    zones,approach,branches:route?.branches,blocked:route?.status==="conflict",
    stalls:current?[]:sketch.stalls,aisles:current?[]:sketch.aisles};
  return {photo,view,check,sketch};
}

export default function ScenarioPlate(props:Props) {
  const {data,item,select,setFocus,setMode}=props;
  const [existing,setExisting]=useState<string>();
  const current=existing===item.id;
  const setCurrent=(value:boolean)=>setExisting(value?item.id:undefined);
  const [expanded,expand]=useState(false);
  const [selection,mark]=useState<{id:string;pin:number|null}>();
  const pin=selection?.id===item.id?selection.pin:null;
  const focus=(pin:number|null)=>mark({id:item.id,pin});
  const dialog=useRef<HTMLDialogElement>(null);
  const plate=drawing(props,item,current);
  if(!plate) return <p role="status">Matching drawing unavailable. Recheck image and layout.</p>;
  const {photo,check,view,sketch}=plate;
  const mode=expanded?props.mode:props.mapMode??props.mode;
  const detail=mode!=="clean";
  function inspect(i:number){
    focus(pin===i?null:i);
    setFocus(check.checks[i]?.area??"");
  }
  const labels=mode==="engineering"&&!current?
    [...check.labels,...sketch.aisles.map((r,i)=>({p:midpoint(r),text:aisleLabel(item.drawing.rows[i],i)}))]:check.labels;
  const review={view,check:{...check,labels},pin,inspect,mode,selectZone:(name:string)=>{focus(null);setFocus(name);}};
  const board=(large:boolean)=><>
    <div style={{display:"flex",alignItems:"center",gap:6,flexWrap:"wrap"}}>
      {(!props.mapMode||large)&&<GuideModes mode={mode} onMode={m=>{focus(null);setMode(m);}}/>}
      <button className="paper-btn" type="button" aria-pressed={current} onClick={()=>{focus(null);setCurrent(!current);}}>
        {current?"Show proposal":"Current use"}</button>
      {pin!=null&&<button className="paper-btn" type="button" onClick={()=>focus(null)}>Whole site</button>}
      {large?<button className="paper-btn" type="button" onClick={()=>dialog.current?.close()}>Close</button>:
        <button className="paper-btn" type="button" onClick={()=>{setMode("annotated");expand(true);dialog.current?.showModal();}}>Full annotated view</button>}
    </div>
    <p><strong>{current?"Current use":status(item)}</strong> · {current?"Proposed rows and paths hidden":item.title}</p>
    <div style={{display:"grid",gridTemplateColumns:large&&detail?"repeat(auto-fit,minmax(min(100%,380px),1fr))":"minmax(0,1fr)",gap:12}}>
      <div style={{minWidth:0}}>
        <StudyAerial photo={photo} review={review}/>
        {!current&&<div style={{display:"flex",gap:10,flexWrap:"wrap",fontSize:12,marginBlock:8}}>
          {[[ "#0c5faa","9 × 18 ft"],["#df9e2d","Aisle"],...(view.approach?[[view.blocked?"#d55e40":"#138575",
            check.band&&item.route?.widthFt?item.route.widthFt+" ft test":"Test path"]]:[]),
            ["#ec876a","Keep clear"],...(photo.parcel?[["#e4c134","Approx. parcel"]]:[])].map(([color,text])=>
              <span key={text}><span aria-hidden="true" style={{display:"inline-block",width:12,height:10,background:color}}/> {text}</span>)}
        </div>}
        {mode==="engineering"&&!current&&<>{item.drawing.rows.map((r,i)=><p className="layer-meta" key={i}>{r.area} · {r.count} at {r.angle}° · {aisleLabel(r,i)}</p>)}
          <p className="layer-meta">{item.route?.source} · Frame {photo.frameId} · Revision {item.route?.revision??data.revision}</p></>}
      </div>
      <div style={{minWidth:0}}>
        {!current&&item.route&&<p>{item.route.note}</p>}
        {!current&&!view.approach&&<p>No matching access path. Trace the entry, each aisle and the return before counting stalls.</p>}
        {detail&&<><strong>What to test</strong>
          {check.checks.map((c,i)=><div key={i} style={{marginBlock:6}}>
            <button type="button" className="text-link" style={{textAlign:"left",whiteSpace:"normal",minHeight:40}} aria-pressed={pin===i} onClick={()=>inspect(i)}>
              {letter(i)} · {c.title}</button>
            {(large||pin===i)&&<div>{c.text}</div>}
          </div>)}
          <details className="disclosure"><summary className="disclosure">All drawing labels</summary>
            {labels.map((l,i)=><p key={i}>{l.text}</p>)}</details>
        </>}
      </div>
    </div>
    {data.cases.length>1&&<div role="group" aria-label="Alternative layouts" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,136px),1fr))",gap:8}}>
      {data.cases.map(c=>{
        const other=drawing(props,c);
        if(!other)return null;
        return <button key={c.id} type="button" className="paper-btn" aria-label={other.view.stalls.length+" · "+c.title} aria-pressed={item.id===c.id&&!current}
          style={{display:"block",minWidth:0,whiteSpace:"normal",height:"auto",textAlign:"left",padding:6,borderRadius:8,
            outline:item.id===c.id&&!current?"2px solid currentColor":undefined}}
          onClick={()=>{focus(null);setCurrent(false);select(c.id);}}>
          <StudyAerial mini photo={other.photo} review={{...review,view:other.view,check:other.check,pin:null}}/>
          <strong>{other.view.stalls.length} · {c.title.replace(/^\d+\s*·\s*/,"")}</strong><br/>{status(c)}
        </button>;
      })}
    </div>}
  </>;
  return <div style={{minWidth:0,overflowWrap:"anywhere"}}>
    {props.mapMode ? <button type="button" className="text-link" onClick={()=>{
      setMode("annotated");expand(true);dialog.current?.showModal();
    }}>Full annotated view</button> : <div hidden={expanded}>{board(false)}</div>}
    <dialog ref={dialog} onClose={()=>expand(false)} aria-label="Annotated site study" style={{width:"min(1160px,96vw)",maxHeight:"94dvh",overflowY:"auto",
      boxSizing:"border-box",border:0,padding:"clamp(10px,2vw,24px)",color:"inherit",background:"var(--paper,#fff)"}}>
      {expanded&&board(true)}
    </dialog>
  </div>;
}
