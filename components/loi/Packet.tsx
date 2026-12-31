"use client";

import { useEffect, useRef, useState } from "react";
import { packetHtml, type PacketKind, type PacketReport } from "@/lib/loi/packet";
import styles from "./Packet.module.css";

type Photo = {label:string; url:string};
const labels:Record<PacketKind,string> = {memo:"Decision memo",slides:"Slide deck",seller:"Seller draft"};

function readPhoto(file:File):Promise<Photo> {
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onerror=()=>reject(new Error("Could not read this file."));
    reader.onload=()=>{
      const url=String(reader.result);
      const image=new Image();
      image.onerror=()=>reject(new Error("Choose a valid PNG, JPEG or WebP image."));
      image.onload=()=>resolve({label:file.name.replace(/\.[^.]+$/,""),url});
      image.src=url;
    };
    reader.readAsDataURL(file);
  });
}

function Viewer({url,kind,filename,onClose}:{
  url:string; kind:PacketKind; filename:string; onClose:()=>void;
}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const frame=useRef<HTMLIFrameElement>(null);
  const [ready,setReady]=useState(false);
  useEffect(()=>{
    const el=dialog.current!;
    el.showModal();
    return ()=>el.close();
  },[]);
  function print() {
    frame.current?.contentWindow?.focus();
    frame.current?.contentWindow?.print();
  }
  return <dialog className={styles.viewer} aria-label={labels[kind]} ref={dialog}
    onCancel={event=>{event.preventDefault();onClose();}}>
    <div className={styles.bar}>
      <span className="eyebrow">{labels[kind]}</span>
      <a className="text-link" href={url} download={filename}>Download HTML</a>
      <button className="paper-btn" type="button" onClick={print} disabled={!ready}>Print / Save PDF</button>
      <button className="close" type="button" aria-label="Close preview" onClick={onClose}>✕</button>
    </div>
    <iframe className={styles.preview} title={labels[kind]} ref={frame} src={url}
      sandbox="allow-same-origin allow-modals allow-popups allow-popups-to-escape-sandbox"
      referrerPolicy="no-referrer" onLoad={()=>setReady(true)} />
  </dialog>;
}

// Remount on site change so even temporary attachments never cross property records.
export function Packet({report}:{report:PacketReport}) {
  return <Outputs key={report.site} report={report}/>;
}

function Outputs({report}:{report:PacketReport}) {
  const input=useRef<HTMLInputElement>(null);
  const [photos,setPhotos]=useState<Photo[]>([]);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState("");
  const [view,setView]=useState<{kind:PacketKind; url:string; filename:string}>();
  useEffect(()=>{
    if (view) return ()=>URL.revokeObjectURL(view.url);
  },[view]);
  async function attach(files:File[]) {
    if(!files.length) return;
    setError("");
    if(files.length>6 || files.some(f=>!["image/jpeg","image/png","image/webp"].includes(f.type)) ||
       files.reduce((sum,f)=>sum+f.size,0)>24*1024*1024) {
      setError("Choose up to six JPG, PNG or WebP files totaling 24 MB or less.");
      return;
    }
    setLoading(true);
    try {
      setPhotos(await Promise.all(files.map(readPhoto)));
    } catch {
      setError("Could not read the images. Choose PNG, JPEG or WebP files.");
    } finally {setLoading(false);}
  }
  function preview(kind:PacketKind) {
    const html=packetHtml({...report,evidence:[...(report.evidence??[]),...photos]},kind);
    const url=URL.createObjectURL(new Blob([html],{type:"text/html;charset=utf-8"}));
    const name=(report.site+"-"+report.base.structure+"-"+report.revision).replace(/[^a-z0-9_-]+/gi,"-");
    setView({url,kind,filename:kind==="seller"?"discussion-draft.html":name+"-"+kind+".html"});
  }
  return <section className={styles.outputs} aria-label="LOI review packet">
    <div className="eyebrow">Review packet</div>
    <div className={styles.actions}>
      {(["memo","slides","seller"] as const).map(kind=>
        <button key={kind} className="paper-btn" type="button" disabled={loading}
          onClick={()=>preview(kind)}>{labels[kind]}</button>)}
    </div>
    <p>Preview the current inputs, including unsaved edits. Download HTML or print to PDF. The seller draft omits site details and pricing pending clearance.</p>
    <div className={styles.actions}>
      <input type="file" hidden ref={input} accept="image/jpeg,image/png,image/webp" multiple
        aria-label="Select local aerial and visit photos" onChange={event=>{
          const files=Array.from(event.target.files??[]);
          event.target.value="";
          void attach(files);
        }}/>
      <button type="button" className="text-link" disabled={loading} onClick={()=>input.current?.click()}>
        {loading?"Reading photos…":photos.length?"Replace local images":"Add aerial and visit photos"}
      </button>
      {photos.length>0&&<button className="text-link" type="button" disabled={loading}
        onClick={()=>{setPhotos([]);setError("");}}>Remove images</button>}
    </div>
    {error&&<p role="alert">{error}</p>}
    {photos.length>0&&<p role="status">Local to this internal export. Not saved to the site. Captions use file names.</p>}
    {photos.map((photo,i)=><label key={photo.url.slice(-32)+i} className={styles.caption}>
      Image {i+1}
      <input className="field" value={photo.label} maxLength={180} onChange={event=>{
        const label=event.target.value;
        setPhotos(rows=>rows.map((row,n)=>n===i?{...row,label}:row));
      }}/>
    </label>)}
    {view&&<Viewer {...view} onClose={()=>setView(undefined)}/>}
  </section>;
}
