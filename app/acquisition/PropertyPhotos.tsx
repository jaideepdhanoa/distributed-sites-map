"use client";
import "./property-photos.css";
import PhotoReuseControl from "./PhotoReuseControl";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { maxPropertyPhotoBytes, photoCategories, type PropertyPhotoPage } from "@/lib/acquisition/propertyPhotoTypes";

export default function PropertyPhotos({siteId,siteVersion,canUpload,onChanged,preview=false}:{
  siteId:string;siteVersion:number;canUpload:boolean;onChanged?:()=>void;preview?:boolean
}) {
  const base="/api/acquisition/photos?siteId="+encodeURIComponent(siteId);
  const [page,setPage]=useState<PropertyPhotoPage|null>(null), [error,setError]=useState(""), [busy,setBusy]=useState(false);
  const [refresh,setRefresh]=useState(0), [opened,setOpened]=useState(false);
  const key=useRef<string|null>(null), running=useRef(false), current=useRef(siteId);
  current.current=siteId;
  useEffect(()=>{
    const guard=new AbortController(); setPage(null);setError("");setOpened(false);key.current=null;
    fetch(base,{cache:"no-store",signal:guard.signal}).then(async r=>{
      const payload=await r.json(); if (!r.ok) throw Error(payload.error??"Could not load photos.");
      if (!guard.signal.aborted) setPage(payload);
    }).catch(err=>{if (!guard.signal.aborted) setError(String(err.message));});
    return ()=>guard.abort();
  },[base,siteVersion,refresh]);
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
      if (current.current===siteId){setRefresh(n=>n+1);onChanged?.();}
    } catch(e){if (current.current===siteId)setError((e as Error).message);}
    finally {running.current=false;setBusy(false);}
  }
  const visiblePhotos=preview ? page?.photos.slice(0,1) : page?.photos;
  return <section className={preview ? "candidate-photo-preview" : "acq-card"} aria-label="Property photos">
    <div className="acq-heading">{preview ? <h4>Site photo</h4> : <h3>Property photos</h3>}{!preview && canUpload && page?.canUpload && page.sources.length>0 &&
      <button type="button" className="text-link" aria-expanded={opened} disabled={busy} onClick={()=>{setOpened(!opened);setError("");}}>
        {opened?"Close upload":"Add photo"}</button>}</div>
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
    {page && !page.photos.length && <p className="acq-meta">No photos recorded for your source access.</p>}
    <div className="acq-property-photos">{visiblePhotos?.map(photo=>{
      const href=base+"&photoId="+encodeURIComponent(photo.id);
      return <figure key={photo.id}><a href={href} target="_blank" rel="noreferrer">
        <img src={href} alt={photo.caption} width={photo.width} height={photo.height} loading="lazy"/>
      </a><figcaption><strong>{photo.category}</strong> · {photo.caption}<br/>{photo.attribution} · {photo.observedOn??"Capture date unknown"}<br/>
        <small>Added {new Date(photo.recordedAt).toLocaleDateString()} by {photo.recordedBy}</small></figcaption>
        {!preview && page?.canManageReuse && <PhotoReuseControl key={siteId+":"+photo.id} siteId={siteId} photoId={photo.id}/>}
      </figure>;
    })}</div>
    {!preview && page?.next && <button type="button" className="text-link" disabled={busy} onClick={more}>More photos</button>}
  </section>;
}
