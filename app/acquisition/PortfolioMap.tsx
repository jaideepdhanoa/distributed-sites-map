"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import "maplibre-gl/dist/maplibre-gl.css";
import type { Map as StreetMap } from "maplibre-gl";
import type { AcquisitionSite } from "@/lib/acquisition/serverTypes";
import type { MapLocation } from "@/lib/acquisition/locationPortfolio";
import { mutedPositronStyle } from "@/lib/mutedStyle";
import { watchFirstBasemapTile } from "@/lib/basemapLoad";
import "./portfolioMap.css";

type Row = {site:AcquisitionSite; location:MapLocation};
function dossierUrl(id:string,search:string) {
  const query=new URLSearchParams(search);
  query.set("view","map");query.set("site",id);query.set("section","evidence");
  return "/acquisition?"+query;
}

function StreetLayer({rows,search}:{rows:Row[];search:string}) {
  const host=useRef<HTMLDivElement>(null);
  const router=useRouter();
  const [failed,setFailed]=useState(false);
  const [retry,setRetry]=useState(0);
  const [overlaps,setOverlaps]=useState<string[]>([]);
  const byId=useMemo(()=>new Map(rows.map(row=>[row.site.id,row.site])),[rows]);
  useEffect(()=>{
    let active=true, map:StreetMap|undefined;
    let stop:(()=>void)|undefined, resize:ResizeObserver|undefined;
    setFailed(false);setOverlaps([]);
    async function draw() {
      const [ml,style]=await Promise.all([import("maplibre-gl"),mutedPositronStyle()]);
      if (!active || !host.current) return;
      ml.setWorkerUrl("/maplibre-gl-worker.js");
      const features=rows.filter(row=>row.location.point).map(({site,location})=>({
        type:"Feature" as const,properties:{id:site.id},
        geometry:{type:"Point" as const,coordinates:[location.point!.longitude,location.point!.latitude]}
      }));
      if(!features.length) return;
      const bounds=new ml.LngLatBounds();
      for(const feature of features) bounds.extend(feature.geometry.coordinates as [number,number]);
      const current=new ml.Map({container:host.current,style,center:bounds.getCenter(),zoom:5,pixelRatio:Math.min(window.devicePixelRatio||1,2)});
      map=current;
      current.addControl(new ml.NavigationControl({showCompass:false}),"top-right");
      current.fitBounds(bounds,{padding:48,maxZoom:15,duration:0});
      resize=new ResizeObserver(()=>current.resize());
      resize.observe(host.current);
      stop=watchFirstBasemapTile(current,style,()=>!!host.current?.getClientRects().length,()=>{if(active) setFailed(true);});
      current.on("load",()=>{
        if(!active) return;
        current.addSource("properties",{type:"geojson",data:{type:"FeatureCollection",features},cluster:true,clusterMaxZoom:15,clusterRadius:36});
        current.addLayer({id:"property-dots",type:"circle",source:"properties",paint:{
          "circle-radius":["case",["has","point_count"],18,9],"circle-color":"#1e4636","circle-stroke-width":2,"circle-stroke-color":"#fffdf8"
        }});
        current.addLayer({id:"property-count",type:"symbol",source:"properties",filter:["has","point_count"],
          layout:{"text-field":["get","point_count_abbreviated"],"text-size":13},paint:{"text-color":"#fffdf8"}});
        current.on("mouseenter","property-dots",()=>{current.getCanvas().style.cursor="pointer";});
        current.on("mouseleave","property-dots",()=>{current.getCanvas().style.cursor="";});
        current.on("click","property-dots",async event=>{
          const first=event.features?.[0];
          if (!first) return;
          if (typeof first.properties?.cluster_id==="number" && first.geometry.type==="Point") {
            const source=current.getSource("properties") as import("maplibre-gl").GeoJSONSource;
            const zoom=await source.getClusterExpansionZoom(first.properties.cluster_id).catch(()=>null);
            if (active && zoom!==null) current.easeTo({center:first.geometry.coordinates as [number,number],zoom});
            return;
          }
          const items=[...new Set((event.features??[]).map(feature=>String(feature.properties?.id??"")).filter(id=>byId.has(id)))];
          if(items.length===1) router.push(dossierUrl(items[0],search));
          else if(items.length>1) setOverlaps(items);
        });
      });
    }
    draw().catch(()=>{if(active) setFailed(true);});
    return ()=>{active=false;stop?.();resize?.disconnect();map?.remove();};
  },[rows,byId,search,router,retry]);
  return <>
    <div className="acq-map-canvas" ref={host} aria-label="Acquisition property locations" hidden={failed}/>
    {failed && <p role="status">Street map unavailable. The location list is available below. <button className="text-link" type="button" onClick={()=>setRetry(n=>n+1)}>Retry map</button></p>}
    {overlaps.length>0 && <div className="acq-map-overlap"><strong>Properties at this location</strong>
      {overlaps.map(id=><Link key={id} className="text-link" href={dossierUrl(id,search)}>{byId.get(id)?.name}</Link>)}
      <button className="text-link" type="button" onClick={()=>setOverlaps([])}>Dismiss</button></div>}
  </>;
}

export default function PortfolioMap({sites}:{sites:AcquisitionSite[]}) {
  const search=useSearchParams().toString();
  const [revision,setRevision]=useState(0);
  const [response,setResponse]=useState<{key:string;locations:MapLocation[];degraded:boolean;failed:boolean}|null>(null);
  const [group,setGroup]=useState<"located"|"unlocated">("located");
  const [page,setPage]=useState(0);
  const included=useMemo(()=>sites.filter(site=>site.recordKind!=="example"),[sites]);
  const key=included.map(site=>site.id+":"+site.version).sort().join(",");
  useEffect(()=>{
    const ctl=new AbortController();
    setPage(0);
    async function load() {
      const ids=key ? key.split(",").map(v=>v.split(":")[0]) : [];
      const locations:MapLocation[]=[];
      let degraded=false;
      for(let start=0; start<ids.length; start+=100) {
        const requests=[ids.slice(start,start+50),ids.slice(start+50,start+100)].filter(part=>part.length);
        await Promise.all(requests.map(async part=>{
          const res=await fetch("/api/acquisition/map?"+new URLSearchParams({ids:part.join(",")}),{cache:"no-store",signal:ctl.signal});
          if(!res.ok) throw Error("Map location read failed");
          const result=await res.json() as {locations:MapLocation[];linkedUnavailable?:boolean};
          if(!Array.isArray(result.locations)) throw Error("Invalid locations");
          locations.push(...result.locations);
          degraded ||= !!result.linkedUnavailable;
        }));
      }
      if(!ctl.signal.aborted) setResponse({key,locations,degraded,failed:false});
    }
    load().catch(()=>{if(!ctl.signal.aborted) setResponse({key,locations:[],degraded:false,failed:true});});
    return ()=>ctl.abort();
  },[key,revision]);
  const data=response?.key===key ? response : null;
  const rows=useMemo(()=>{
    const index=new Map(data?.locations.map(row=>[row.id,row]));
    return included.flatMap(site=>{
      const location=index.get(site.id);
      return location ? [{site,location}] : [];
    });
  },[data,included]);
  const located=useMemo(()=>rows.filter(row=>row.location.point),[rows]);
  const unlocated=useMemo(()=>rows.filter(row=>!row.location.point),[rows]);
  if(!data) return <p role="status">Loading property locations…</p>;
  if(data.failed) return <p role="alert">Could not load property locations. <button type="button" className="text-link" onClick={()=>setRevision(r=>r+1)}>Retry locations</button></p>;
  const active=located.length && unlocated.length ? group : located.length ? "located" : "unlocated";
  const list=active==="located" ? located : unlocated;
  const last=Math.max(0,Math.ceil(list.length/25)-1), current=Math.min(page,last);
  return <section className="acq-portfolio-map">
    <p><strong>{located.length} mapped</strong> · {unlocated.length} without a visible pin</p>
    {data.degraded && <p role="status">Linked property coordinates are temporarily unavailable. Source pins and address matches are shown.</p>}
    {located.length>0 ? <StreetLayer rows={located} search={search}/> : <p className="acq-map-empty">No confirmed pin is available for this selection. Open a property to review its permitted location evidence.</p>}
    {(located.length>0 && unlocated.length>0) && <div className="segmented" role="group" aria-label="Location list">
      {(["located","unlocated"] as const).map(value=><button key={value} className={`segmented ${group===value ? "on" : ""}`} type="button" aria-pressed={group===value}
        onClick={()=>{setGroup(value);setPage(0);}}>{value==="located"?"Mapped":"Without a visible pin"}</button>)}</div>}
    <ul className="acq-map-sites">{list.slice(current*25,(current+1)*25).map(({site,location})=><li key={site.id}>
      <Link className="text-link" href={dossierUrl(site.id,search)}>{site.name}</Link>
      <small>{[site.market,location.basis].filter(Boolean).join(" · ")}{location.point && " · "+location.point.latitude.toFixed(5)+", "+location.point.longitude.toFixed(5)}</small>
    </li>)}</ul>
    {last>0 && <div className="acq-map-pages"><button type="button" className="paper-btn" disabled={current===0} onClick={()=>setPage(current-1)}>Previous</button>
      <small>Page {current+1} of {last+1}</small><button type="button" className="paper-btn" disabled={current===last} onClick={()=>setPage(current+1)}>Next</button></div>}
  </section>;
}
