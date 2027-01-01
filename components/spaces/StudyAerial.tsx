"use client";
import {useState} from "react";
import type { Point, Zone } from "@/lib/spaces/options";
import type { GuideMode } from "@/lib/spaces/layoutAnnotations";
type Review={
  view:{frameId:string;currentUse:boolean;title:string;stalls:Point[][];aisles:Point[][];
    approach?:Point[];branches?:Point[][];zones:Zone[];blocked:boolean};
  check:{checks:{p:Point;title:string;text:string}[];labels:{p:Point;text:string}[];obstacles?:Point[][];band?:Point[]};
  mode:GuideMode;pin:number|null;inspect:(pin:number)=>void;selectZone:(name:string)=>void;
};
export type Photo = {
  frameId:string; src:string; width:number;height:number;
  source:string; feetPerPixel?:number; northUp:boolean;
  parcel?:readonly Point[]; crop?:readonly [number,number,number,number];
};
const ink="#0d3138",mint="#69f5d8";
type Box=[number,number,number,number];
function place(cx:number,cy:number,w:number,h:number,busy:Box[],scale:number,width:number,height:number){
  for(const d of [0,25,36,51,70,94,124]){
    for(const [u,v] of [[1,0],[-1,0],[0,1],[0,-1],[.7,.7],[-.7,.7],[.7,-.7],[-.7,-.7]]){
      const x=cx+d*u*scale,y=cy+d*v*scale;
      if(x<w||y<h||x>width-w||y>height-h||
        busy.some(([a,b,p,q])=>Math.abs(a-x)<w+p&&Math.abs(b-y)<h+q))continue;
      busy.push([x,y,w,h]);return [x,y];
    }
  }
  return null;
}
export function StudyAerial({photo,review,mini=false}:{photo:Photo;review:Review;mini?:boolean}){
  const [broken,setBroken]=useState("");
  const {view,check,pin,inspect}=review;
  if(view.frameId!==photo.frameId||
      !photo.src||photo.width<=0||photo.height<=0||broken===photo.src)
    return <span role="status">Matching aerial unavailable</span>;
  const detail=!mini && review.mode!=="clean";
  const marks=detail?check.checks:[],anchor=pin===null?undefined:marks[pin]?.p;
  const [l,t,w,h]=photo.crop??[0,0,100,100],zoom=anchor&&!mini?2.15:1;
  if(![l,t,w,h].every(Number.isFinite)||w<=0||h<=0)return <span role="status">Invalid crop</span>;
  const left=Math.max(0,Math.min(100-w/zoom,(anchor?.[0]??(l+w/2))-w/zoom/2));
  const top=Math.max(0,Math.min(100-h/zoom,(anchor?.[1]??(t+h/2))-h/zoom/2));
  const sx=photo.width/100,sy=photo.height/100,W=w*sx/zoom,H=h*sy/zoom;
  const unit=Math.max(Math.min(W,H)/(mini?140:395), mini?0.7:1.15),project=([x,y]:Point):Point=>[(x-left)*sx,(y-top)*sy];
  const polygon=(points:readonly Point[])=>points.map(p=>project(p).join(",")).join(" ");
  const busy:Box[]=[];
  const accent=view.blocked?"#ff9779":mint;
  const lines=view.currentUse?[]:[view.approach??[],...view.branches??[]];
  const arrows:{x:number;y:number;a:number}[]=[];
  const paths=lines.map(line=>{
  const route=!view.currentUse&&line.length>1&&line.every(p=>p.every(q=>Number.isFinite(q)&&q>=0&&q<=100))?
    line.map(project):[];
  let step=34*unit;
  for(let i=1;i<route.length;i++){
    const [x,y]=route[i-1],dx=route[i][0]-x,dy=route[i][1]-y,length=Math.hypot(dx,dy);
    if(!length)continue;
    for(;step<length;step+=86*unit) {
      const rx=x+dx*step/length,ry=y+dy*step/length;
      arrows.push({x:rx,y:ry,a:Math.atan2(dy,dx)*180/Math.PI});busy.push([rx,ry,10*unit,10*unit]);
    }
    step-=length;
  }
  return route;
  });
  const scale=photo.feetPerPixel&&photo.feetPerPixel>0?photo.feetPerPixel:null;
  const feet=scale?[100,50,25,10,5].find(x=>x/scale<W*.24):undefined;
  if(feet&&scale)busy.push([feet/scale/2+12*unit,H-18*unit,feet/scale/2+14*unit,20*unit]);
  if(photo.northUp)busy.push([20*unit,23*unit,20*unit,23*unit]);
  const centers=view.stalls.map(r=>{
    const p=r.map(project),x=p.reduce((n,a)=>n+a[0],0)/p.length,y=p.reduce((n,a)=>n+a[1],0)/p.length;
    busy.push([x,y,Math.max(...p.map(a=>Math.abs(a[0]-x))),Math.max(...p.map(a=>Math.abs(a[1]-y)))]);
    const width=Math.min(...p.map(([a,b],i)=>Math.hypot(a-p[(i+1)%p.length][0],b-p[(i+1)%p.length][1])).filter(n=>n>0));
    return {x,y,size:Math.min(unit*13,width*.55)};
  });
  const pins=marks.map((m,i)=>{
    const [cx,cy]=project(m.p);
    if(cx<0||cy<0||cx>W||cy>H)return null;
    const pos=place(cx,cy,17*unit,17*unit,busy,unit,W,H);
    if(!pos)return null;
    const [x,y]=pos;
    return <g key={i} tabIndex={0} role="button" aria-label={m.title} aria-pressed={pin===i}
      style={{cursor:"pointer"}} onClick={()=>inspect(i)}
      onKeyDown={e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();inspect(i)}}}>
      <line x1={x} y1={y} x2={cx} y2={cy} stroke="white" strokeWidth={unit}/>
      <circle cx={x} cy={y} r={15*unit} fill={pin===i?mint:"white"} stroke={ink} strokeWidth={2*unit}/>
      <text x={x} y={y+4.5*unit} fontSize={14*unit} fill={ink}>{i<26?String.fromCharCode(65+i):i+1}</text>
    </g>;
  });
  const labels=mini?[]:check.labels.slice(0,detail?30:4).map(({text,p},i)=>{
    const [cx,cy]=project(p),width=(Math.min(text.length,29)*7.4+15)*unit;
    if(cx<0||cy<0||cx>W||cy>H)return null;
    const pos=place(cx,cy,width/2+2*unit,14*unit,busy,unit,W,H) ?? [Math.min(W-width/2, Math.max(width/2, cx)), Math.min(H-16*unit, Math.max(16*unit, cy-22*unit))];
    const [x,y]=pos;
    busy.push([x,y,width/2+2*unit,14*unit]);
    return <g key={i}><line x1={cx} y1={cy} x2={x} y2={y} stroke="white" strokeWidth={unit}/>
      <rect x={x-width/2} y={y-12*unit} width={width} height={24*unit} rx={3*unit} fill={ink}/>
      <text x={x} y={y+5*unit} fontSize={Math.max(12, 13*unit)} fill="white">{text.length>29?text.slice(0,28)+"…":text}</text></g>;
  });
  return <span className="study-aerial" style={{display:"block",minWidth:0,touchAction:"pinch-zoom"}}><svg style={{display:"block",width:"100%",height:"auto",background:ink,touchAction:"pinch-zoom"}}
    viewBox={"0 0 "+W+" "+H} role={mini?"img":"group"} aria-label={view.title}
    fontFamily="system-ui, sans-serif" fontWeight="bold" textAnchor="middle">
    <image href={photo.src} onError={()=>setBroken(photo.src)} x={-left*sx} y={-top*sy} width={photo.width} height={photo.height} opacity={.79}/>
    {photo.parcel&&<polygon points={polygon(photo.parcel)} fill="none" stroke="#ffdb54" strokeWidth={2*unit}/>}
    {!mini&&view.zones.map(z=><polygon key={z.id||z.label} points={polygon(z.points)}
      stroke={z.kind==="clear"?"#ffb195":"white"} strokeWidth={unit} strokeDasharray={review.mode==="engineering"?undefined:"6 4"}
      fill={z.kind==="clear"?"#ea724f":"white"} fillOpacity={z.kind==="clear"?.26:.06}>
      <title>{z.label}</title></polygon>)}
    {view.aisles.map((r,i)=><polygon key={i} points={polygon(r)} fill="#efad38" fillOpacity={.44} stroke="#fbd16b" strokeWidth={unit}/>)}
    {check?.obstacles?.map((r,i)=><polygon key={i} points={polygon(r)} fill="#f87553" fillOpacity={.35} stroke="#ff987e" strokeWidth={unit}/>)}
    {view.stalls.map((r,i)=><polygon key={i} points={polygon(r)} fill="#0c5faa" fillOpacity={.9} stroke="white" strokeWidth={unit}/>)}
    {detail&&centers.map(({x,y,size},i)=><text key={i} x={x} y={y+size*.35} fontSize={size} fill="white">{i+1}</text>)}
    {paths.length>0&&check.band&&<polygon points={polygon(check.band)} fill={view.blocked?"#f77653":"#078e77"} fillOpacity={.43} stroke={accent} strokeWidth={unit}/>}
    {paths.map((route,j)=>route.length>1&&[ink,accent].map((color,i)=><polyline key={j+color} points={route.map(p=>p.join(",")).join(" ")}
      fill="none" strokeWidth={(i?2:4)*unit} stroke={color} strokeLinejoin="round"/>))}
    {!mini&&arrows.map(({x,y,a},i)=><path key={i} d="M-6 -6 L4 0 L-6 6 L-3 0 Z" transform={"translate("+x+" "+y+")rotate("+a+")scale("+unit+")"} fill={accent} stroke={ink}/>)}
    {!mini&&view.zones.map(z=><polygon key={z.id||z.label} fill="transparent" style={{cursor:"pointer"}}
      points={polygon(z.points)} onClick={()=>review.selectZone(z.label)}><title>{z.label}</title></polygon>)}
    <g pointerEvents="none">{labels}</g>{pins}
    {!mini&&photo.northUp&&<g transform={"scale("+unit+")"}><rect x="4" y="4" width="30" height="41" rx="5" fill={ink}/><text x="19" y="18" fontSize="11" fill="white">N</text><path d="M19 21L28 40L19 35L10 40Z" fill={mint}/></g>}
    {!mini&&feet&&scale&&<g><rect x={6*unit} y={H-32*unit} width={feet/scale+12*unit} height={28*unit} fill={ink}/><text x={12*unit+feet/scale/2} y={H-17*unit} fontSize={11*unit} fill="white">{feet} ft</text><path d={"M"+12*unit+" "+(H-11*unit)+"h"+feet/scale} stroke="white" strokeWidth={2*unit}/></g>}
  </svg>{!mini&&<small>{photo.source} · {view.currentUse?"Mapped areas. Verify current use on site.":"Proposed movements only. Verify at peak demand."}</small>}</span>;
}
