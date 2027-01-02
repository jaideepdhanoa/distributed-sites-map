"use client";
import type {ReactNode} from "react";
import {explanationUrl, workingEconomicsHref} from "@/lib/charging/evidence";

export function ChargingLink({site,revision,returnTo,children,basis,workingMix,workingRevision}:{site:string;workingMix?:string;workingRevision?:string|null;revision?:string|null;returnTo?:string;basis?:"screen"|"detail"|"utility"|"working";children?:ReactNode}){
  // A cost figure opens the site's one cost page, the cost ledger at #cost.
  const href=basis==="working" && workingMix ? workingEconomicsHref(site,workingMix,returnTo,workingRevision)
    : !basis || basis==="working" ? explanationUrl(site,revision,returnTo)+"#cost"
    : explanationUrl(site,basis==="detail"?revision:undefined,returnTo)+"&basis="+basis;
  return <a className="text-link" href={href} onClick={event=>{
    event.stopPropagation();
    if (returnTo) return;
    const destination=new URL(href,window.location.origin);
    destination.searchParams.set("returnTo",window.location.pathname+window.location.search+window.location.hash);
    event.currentTarget.href=destination.toString();
  }}>{children??(basis==="utility"?"Inspect layout estimate":"Open cost per charge")}</a>;
}
