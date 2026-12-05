"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import type { PhotoReuseState } from "@/lib/acquisition/photoReuseTypes";

const endpoint = "/api/property-photos";
export const photoReuseChanged = "property-photo-reuse-changed";

export default function PhotoReuseControl({siteId,photoId}:{siteId:string;photoId:string}) {
  const [open,setOpen] = useState(false);
  const [view,setView] = useState<PhotoReuseState|null>(null);
  const [epoch,setEpoch] = useState(0);
  const [error,setError] = useState("");
  const [notice,setNotice] = useState("");
  const [busy,setBusy] = useState(false);
  const locked = useRef(false);
  const write = useRef<AbortController|null>(null);
  const receipt = useRef({body:"",key:""});
  const pendingReadback = useRef<boolean|null>(null);

  useEffect(()=>{
    if (!open) return;
    const control = new AbortController();
    setView(null);
    setError("");
    async function load() {
      const response = await fetch(endpoint+"?"+new URLSearchParams({siteId,photoId}),{cache:"no-store",signal:control.signal});
      if (!response.ok) throw Error(response.status===403 || response.status===404
        ? "Sharing controls are unavailable for this photo." : "Could not load sharing permissions.");
      const state:PhotoReuseState = await response.json();
      if (control.signal.aborted) return;
      setView(state);
      if (pendingReadback.current!==null) {
        const confirmed = pendingReadback.current ? state.shared : !state.hasRelease && !state.shared;
        setNotice(!confirmed ? "The sharing state changed again. Review the current status."
          : pendingReadback.current ? "Photo shared with Distributed Sites." : "Shared photo withdrawn.");
        pendingReadback.current=null;
      }
    }
    void load().catch(err=>{if (!control.signal.aborted) setError(err.message);});
    return ()=>control.abort();
  },[open,siteId,photoId,epoch]);

  useEffect(()=>()=>write.current?.abort(),[siteId,photoId]);

  async function change(action:"publish"|"withdraw",fields?:FormData) {
    if (!view || locked.current) return;
    const publication = action==="publish";
    if (publication && (!view.canShare || !view.targetName)) return;
    const rightsBasis = fields?.get("rightsBasis");
    const displayCaption = String(fields?.get("displayCaption") ?? "").trim();
    const displayCredit = String(fields?.get("displayCredit") ?? "").trim();
    if (publication && (rightsBasis!=="owned" && rightsBasis!=="permitted" || !displayCaption || !displayCredit)) {
      setError("Choose the reuse rights and enter a caption and credit for Distributed Sites.");
      return;
    }
    const body = JSON.stringify({siteId,photoId,expectedRevision:view.revision,linkRevision:view.linkRevision,action,
      ...(publication && {rightsBasis,displayCaption,displayCredit})});
    if (receipt.current.body!==body) receipt.current={body,key:crypto.randomUUID()};
    const control = new AbortController();
    write.current=control; locked.current=true; setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json","Idempotency-Key":receipt.current.key},
        body,signal:control.signal});
      if (control.signal.aborted) return;
      if (response.status===409 || response.status===403 || response.status===404) {
        setView(null);
        setEpoch(n=>n+1);
        setNotice("The property link, photo or permissions changed. Review the current sharing state.");
        return;
      }
      if (!response.ok) throw Error(publication ? "Could not share this photo. Retry the same submission." : "Could not withdraw the shared photo. Retry to confirm.");
      receipt.current={body:"",key:""};
      pendingReadback.current=publication;
      setView(null);
      setEpoch(n=>n+1);
      window.dispatchEvent(new Event(photoReuseChanged));
    } catch (err) {
      if (!control.signal.aborted) setError((err as Error).message);
    } finally {
      if (write.current===control) {
        write.current=null; locked.current=false;
        if (!control.signal.aborted) setBusy(false);
      }
    }
  }

  function publish(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void change("publish",new FormData(event.currentTarget));
  }

  return <div className="photo-reuse-controls">
    <button type="button" className="text-link" aria-expanded={open} disabled={busy} onClick={()=>{
      setView(null); setNotice(""); setError(""); setOpen(!open);
    }}>{open ? "Close photo sharing" : "Manage photo sharing"}</button>
    {open && <div>
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error} {!view && <button className="text-link" type="button" onClick={()=>setEpoch(n=>n+1)}>Retry</button>}</p>}
      {!view && !error && <p role="status">Loading sharing permissions…</p>}
      {view && (view.shared || view.hasRelease) ? <>
        {view.shared ? <p>This photo is shared with Distributed Sites{view.targetName && <> for <strong>{view.targetName}</strong></>}.</p>
          : view.catalogAvailable===false ? <p>A photo release is on record. Live visibility could not be checked. You can still withdraw this release.</p>
          : <p>A photo release is on record. It is hidden from Distributed Sites because the source or property match changed.</p>}
        <button className="secondary" type="button" disabled={busy} onClick={()=>void change("withdraw")}>{busy ? "Withdrawing…" : view.shared ? "Withdraw shared photo" : "Withdraw recorded release"}</button>
      </> : view?.canShare && view.targetName ? <form onSubmit={publish}>
        <p>Distributed Sites reviewers for <strong>{view.targetName}</strong> will see this image, its category and capture date, and the caption and credit you enter here.</p>
        <fieldset disabled={busy}><legend>Share this photo</legend>
          <label>Caption for Distributed Sites<input className="field" name="displayCaption" required maxLength={480}/></label>
          <label>Credit for Distributed Sites<input className="field" name="displayCredit" required maxLength={220}/></label>
          <label>Reuse rights<select className="secondary" name="rightsBasis" required defaultValue="">
            <option value="" disabled>Choose rights</option>
            <option value="owned">Moove owns the rights to this photo</option>
            <option value="permitted">The rights holder permits this reuse</option>
          </select></label>
          <button type="submit" className="paper-btn">{busy ? "Sharing…" : "Share photo"}</button>
        </fieldset>
      </form> : view?.catalogAvailable===false ? <p>The property catalog is unavailable. <button type="button" className="text-link" onClick={()=>setEpoch(n=>n+1)}>Check again</button></p>
        : view && <p>Sharing requires a current source and a confirmed Distributed Sites property match.</p>}
    </div>}
  </div>;
}
