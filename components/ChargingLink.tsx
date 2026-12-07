"use client";
import type {ReactNode} from "react";
import {explanationUrl, workingEconomicsHref} from "@/lib/charging/evidence";

export function ChargingLink({site,revision,returnTo,children,basis,workingMix}:{site:string;workingMix?:string;revision?:string|null;returnTo?:string;basis?:"screen"|"detail"|"utility"|"working";children?:ReactNode}){
  const href=basis === "working" && workingMix ? workingEconomicsHref(site, workingMix, returnTo) : explanationUrl(site,!basis || basis==="detail"?revision:undefined,returnTo)+(basis?"&basis="+basis:"");
  return <a className="text-link" href={href} onClick={event=>{
    event.stopPropagation();
    if (returnTo) return;
    const destination=new URL(href,window.location.origin);
    destination.searchParams.set("returnTo",window.location.pathname+window.location.search+window.location.hash);
    event.currentTarget.href=destination.toString();
  }}>{children??(basis==="utility"?"Inspect layout estimate":"Explain cost per charge")}</a>;
}
