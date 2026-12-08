"use client";
import type {ReactNode} from "react";
import {explanationUrl} from "@/lib/charging/evidence";

export function ChargingLink({site,revision,returnTo,children,basis}:{site:string;workingMix?:string;revision?:string|null;returnTo?:string;basis?:"screen"|"detail"|"utility"|"working";children?:ReactNode}){
  // A cost figure opens the shared layout's cost ledger at #cost, or the detailed case for a site without a shared layout.
  // The detailed operating case is named explicitly so it stays one click from the ledger.
  const href=!basis || basis==="working" ? explanationUrl(site,revision,returnTo)+"#cost" : explanationUrl(site,basis==="detail"?revision:undefined,returnTo)+"&basis="+basis;
  return <a className="text-link" href={href} onClick={event=>{
    event.stopPropagation();
    if (returnTo) return;
    const destination=new URL(href,window.location.origin);
    destination.searchParams.set("returnTo",window.location.pathname+window.location.search+window.location.hash);
    event.currentTarget.href=destination.toString();
  }}>{children??(basis==="utility"?"Inspect layout estimate":"Open cost per charge")}</a>;
}
