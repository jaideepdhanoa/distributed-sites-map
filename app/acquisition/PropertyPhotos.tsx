"use client";
import "./property-photos.css";
import type { PropertyResearchFinding, PropertyResearchView } from "@/lib/acquisition/propertyResearch";
import { researchPhoto } from "@/lib/acquisition/researchPhotos";
import PhotoReuseControl from "./PhotoReuseControl";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { maxPropertyPhotoBytes, photoCategories, type PropertyPhotoPage } from "@/lib/acquisition/propertyPhotoTypes";

type PhotoProps = {
  siteId:string;siteVersion:number;canUpload:boolean;onChanged?:()=>void;
} & ({currentPhotos:PropertyResearchFinding[];history?:false}|{history:true;currentPhotos?:never});

export default function PropertyPhotos({siteId,siteVersion,canUpload,onChanged,currentPhotos,history=false}:PhotoProps) {
  const base="/api/acquisition/photos?siteId="+encodeURIComponent(siteId);
  const listing=history ? base : base+"&bindings=1";
  const [page,setPage]=useState<PropertyPhotoPage|null>(null), [error,setError]=useState(""), [busy,setBusy]=useState(false);
  const [refresh,setRefresh]=useState(0), [opened,setOpened]=useState(false), [notice,setNotice]=useState("");
  const key=useRef<string|null>(null), running=useRef(false), current=useRef(siteId);
  current.current=siteId;
  useEffect(()=>{
    const guard=new AbortController(); setPage(null);setError("");setOpened(false);key.current=null;
    fetch(listing,{cache:"no-store",signal:guard.signal}).then(async r=>{
      const payload=await r.json(); if (!r.ok) throw Error(payload.error??"Could not load photos.");
      if (!guard.signal.aborted) setPage(payload);
    }).catch(err=>{if (!guard.signal.aborted) setError(String(err.message));});
    return ()=>guard.abort();
  },[listing,siteVersion,refresh]);
  async function more() {
    if (!page?.next || running.current) return;
    running.current=true;setBusy(true);setError("");
    try {
      const res=await fetch(base+"&after="+encodeURIComponent(page.next),{cache:"no-store"});
      const data=await res.json();
      if (!res.ok) throw Error(data.error??"Could not load photos.");
      if(current.current===siteId) setPage(previous=>previous && {...data,photos:[...previous.photos,...data.photos]});
    } catch(e){if(current.current===siteId)setError((e as Error).message);}
    finally{running.current=false;setBusy(false);}
  }
  async function upload(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (running.current || !page) return;
    const f=new FormData(event.currentTarget), file=f.get("photo"), source=page.sources[Number(f.get("binding"))];
    if (!(file instanceof File) || !file.size || file.size>maxPropertyPhotoBytes || !source) {
      setError("Choose a source and a JPEG, PNG or WebP photo up to 4 MB.");return;
    }
    const metadata={siteId,siteVersion,sourceSystem:source.system,sourceKey:source.key,sourceRevision:source.revision,
      caption:String(f.get("caption")),attribution:String(f.get("attribution")),category:String(f.get("category")),observedOn:f.get("observed")||null};
    const form=new FormData();form.set("metadata",JSON.stringify(metadata));form.set("photo",file);
    key.current??=crypto.randomUUID();running.current=true;setBusy(true);setError("");
    try {
      const res=await fetch(base,{method:"POST",headers:{"Idempotency-Key":key.current},body:form});
      const data=await res.json();if (!res.ok) throw Error(data.error??"Could not save photo.");
      if (current.current===siteId){setNotice("Photo saved to source history. Current property research will refresh after processing.");setRefresh(n=>n+1);onChanged?.();}
    } catch(e){if (current.current===siteId)setError((e as Error).message);}
    finally {running.current=false;setBusy(false);}
  }
  const visiblePhotos=history ? page?.photos.map(photo=>({
    ...photo,href:base+"&photoId="+encodeURIComponent(photo.id),date:photo.observedOn,detail:"Attachment · source revision "+photo.sourceRevision,
  })) : (currentPhotos ?? []).flatMap(finding=>{
    const image=researchPhoto(finding);
    return image?.siteId===siteId && image.id ? [{id:image.id,href:image.href,category:finding.label,caption:finding.value,
      attribution:finding.source,date:finding.date,detail:"Evidence applies to "+finding.premises,width:undefined,height:undefined}] : [];
  });
  return <section className="acq-card" aria-label={history?"Referral photo history":"Property photos"}>
    <div className="acq-heading"><h3>{history?"Referral photo history":"Property photos"}</h3>{canUpload && page?.canUpload && page.sources.length>0 &&
      <button type="button" className="text-link" aria-expanded={opened} disabled={busy} onClick={()=>{setOpened(!opened);setError("");}}>
        {opened?"Close upload":"Add photo"}</button>}</div>
    {history && <p className="acq-meta">Original attachments, including photos from earlier revisions of this referral.</p>}
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert">{error} <button type="button" className="text-link" onClick={()=>setRefresh(n=>n+1)}>Reload photos</button></p>}
    {!page && !error && <p role="status">Loading photos…</p>}
    {opened && page && <form className="acq-photo-upload" onSubmit={upload} onChange={()=>{key.current=null;setError("");}}>
      <fieldset disabled={busy}><legend>Photo and source</legend>
        <label>Photo (JPEG, PNG or WebP, up to 4 MB)<input className="field" type="file" name="photo" required accept="image/jpeg,image/png,image/webp"/></label>
        <label>What it shows<input className="field" name="caption" required maxLength={480}/></label>
        <label>Category<select className="secondary" name="category">{photoCategories.map(c=><option key={c}>{c}</option>)}</select></label>
        <label>Photographer or evidence source<input className="field" name="attribution" required maxLength={220}/></label>
        <label>Date photographed, if known<input className="field" type="date" name="observed"/></label>
        <label>Related referral<select className="secondary" name="binding">{page.sources.map((s,i)=><option key={s.system+"/"+s.key} value={i}>{s.label}</option>)}</select></label>
        <p>{page.projectScoped?"Visible to this referral’s authorized project reviewers and full-source reviewers.":"Visible to full-source reviewers."}</p>
        <button className="paper-btn" type="submit">{busy?"Saving…":"Save photo"}</button>
      </fieldset></form>}
    {page && !visiblePhotos?.length && <p className="acq-meta">{history ? "No attachments recorded for your source access." : "No current research photo for this referral."}</p>}
    <div className="acq-property-photos">{visiblePhotos?.map(photo=>{
      const href=photo.href;
      return <figure key={photo.id}><a href={href} target="_blank" rel="noreferrer">
        <img src={href} alt={photo.caption} width={photo.width} height={photo.height} loading="lazy"/>
      </a><figcaption><strong>{photo.category}</strong> · {photo.caption}<br/>{photo.attribution} · {photo.date?.slice(0,10)??"Date unavailable"}<br/>
        <small>{photo.detail}</small></figcaption>
        {page?.canManageReuse && <PhotoReuseControl key={siteId+":"+photo.id} siteId={siteId} photoId={photo.id}/>}
      </figure>;
    })}</div>
    {history && page?.next && <button type="button" className="text-link" disabled={busy} onClick={more}>More photos</button>}
  </section>;
}

export function CurrentPropertyPhotoPreview({siteId,siteVersion}:{siteId:string;siteVersion:number}) {
  const [view,setView]=useState<PropertyResearchView|null>(null);
  const [failed,setFailed]=useState(false);
  const [revision,setRevision]=useState(0);
  useEffect(()=>{
    const refresh=()=>{if(document.visibilityState==="visible") setRevision(n=>n+1);};
    document.addEventListener("visibilitychange",refresh);
    const timer=view?.schemaReady!==false && view?.status==="pending" ? window.setTimeout(refresh,30000) : undefined;
    return ()=>{document.removeEventListener("visibilitychange",refresh);window.clearTimeout(timer);};
  },[view]);
  useEffect(()=>{
    const guard=new AbortController();
    setView(null);setFailed(false);
    fetch("/api/acquisition/property-research?"+new URLSearchParams({siteId}),{cache:"no-store",signal:guard.signal}).then(async response=>{
      if(!response.ok) throw Error("Research unavailable");
      const result:PropertyResearchView=await response.json();
      if(!guard.signal.aborted && result.siteId===siteId) setView(result);
    }).catch(()=>{if(!guard.signal.aborted) setFailed(true);});
    return ()=>guard.abort();
  },[siteId,siteVersion,revision]);
  const finding=view?.categories.find(group=>group.key==="imagery")?.findings.find(row=>researchPhoto(row));
  const photo=finding && researchPhoto(finding);
  return <section className="candidate-photo-preview" aria-label="Property photos"><h4>Site photo</h4>
    {photo && finding ? <div className="acq-property-photos"><figure>
      <a href={photo.href} target="_blank" rel="noreferrer"><img src={photo.href} loading="lazy" alt={finding.value}/></a>
      <figcaption>{finding.value}<br/>Evidence applies to {finding.premises}<br/>{finding.source}{finding.date && " · "+finding.date.slice(0,10)}</figcaption>
    </figure></div> : <p className="acq-meta">{failed ? "Photo research unavailable." : !view ? "Loading photo research…" :
        view.schemaReady===false ? "Research setup pending. No current referral photo." : view.status==="pending" ? "Current photo research is queued." : "No current photo in the available research."}</p>}
  </section>;
}
