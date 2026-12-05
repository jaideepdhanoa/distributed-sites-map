"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { SharedPropertyPhotoPage } from "@/lib/acquisition/photoReuseTypes";
import { photoReuseChanged } from "./PhotoReuseControl";
import "./property-photos.css";

export default function SharedPropertyPhotos({distributedSiteId}:{distributedSiteId:string}) {
  const [page,setPage] = useState<SharedPropertyPhotoPage|null>(null);
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const request = useRef<AbortController|null>(null);
  const base = "/api/property-photos?"+new URLSearchParams({distributedSiteId});
  const load = useCallback(async (after?:string)=>{
    if (after && request.current) return;
    request.current?.abort();
    const control = new AbortController();
    request.current=control;
    setBusy(true);
    setError("");
    if (!after) setPage(null);
    try {
      const response = await fetch(base+(after ? "&after="+encodeURIComponent(after) : ""),{cache:"no-store",signal:control.signal});
      if (control.signal.aborted) return;
      if (response.status===403 || response.status===404) {setPage(null);return;}
      if (!response.ok) throw Error("Could not load the shared property photos.");
      const result:SharedPropertyPhotoPage = await response.json();
      if (!control.signal.aborted) setPage(previous=>after && previous
        ? {...result,photos:[...previous.photos,...result.photos.filter(next=>!previous.photos.some(photo=>photo.id===next.id))]}
        : result);
    } catch (err) {
      if (!control.signal.aborted) setError((err as Error).message);
    } finally {
      if (request.current===control) {request.current=null;if (!control.signal.aborted) setBusy(false);}
    }
  },[base]);

  useEffect(()=>{
    const refresh = ()=>{void load();};
    refresh();
    window.addEventListener(photoReuseChanged,refresh);
    window.addEventListener("focus",refresh);
    return ()=>{
      window.removeEventListener(photoReuseChanged,refresh);
      window.removeEventListener("focus",refresh);
      request.current?.abort();
    };
  },[load]);

  if (!page?.photos.length && !error) return null;
  return <section className="property-shared-gallery" aria-label="Shared property photos">
    <h3>Shared property photos</h3>
    {error && <p role="alert">{error} <button type="button" className="text-link" onClick={()=>void load()}>Retry</button></p>}
    <div className="acq-property-photos">{page?.photos.map(photo=>{
      const href=base+"&photoId="+encodeURIComponent(photo.id);
      return <figure key={photo.id}><a href={href} target="_blank" rel="noreferrer">
        <img src={href} alt={photo.caption} width={photo.width} height={photo.height} loading="lazy" decoding="async"/>
      </a><figcaption><strong>{photo.category}</strong> · {photo.caption}<br/>
        {photo.attribution} · {photo.observedOn ? <time dateTime={photo.observedOn}>{photo.observedOn}</time> : "Capture date unknown"}
      </figcaption></figure>;
    })}</div>
    {page?.next && <button className="text-link" type="button" disabled={busy} onClick={()=>void load(page.next!)}>{busy ? "Loading…" : "More shared photos"}</button>}
  </section>;
}
