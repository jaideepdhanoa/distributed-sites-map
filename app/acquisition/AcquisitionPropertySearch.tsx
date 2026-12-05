"use client";
import { useEffect, useState } from "react";
import CommandSearch from "@/components/CommandSearch";

export default function AcquisitionPropertySearch({shared}:{shared:boolean}) {
  const [open,setOpen]=useState(false);
  useEffect(()=>{
    const key=(e:KeyboardEvent)=>{
      const typing=e.target instanceof HTMLElement && (e.target.isContentEditable || e.target.closest("input,textarea,select"));
      if (!((e.metaKey || e.ctrlKey) && e.key.toLowerCase()==="k") && !(e.key==="/" && !typing && !e.metaKey && !e.ctrlKey && !e.altKey)) return;
      e.preventDefault();setOpen(true);
    };
    window.addEventListener("keydown",key);return ()=>window.removeEventListener("keydown",key);
  },[]);
  return <><button className="paper-btn" type="button" onClick={()=>setOpen(true)}>Search properties</button>
    <CommandSearch open={open} onClose={()=>setOpen(false)} signedIn acquisition distributed={shared}/></>;
}
