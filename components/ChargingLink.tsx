"use client";
import type {ReactNode} from "react";
import {explanationUrl} from "@/lib/charging/evidence";

export function ChargingLink({site,revision,returnTo,children,basis}:{site:string;workingMix?:string;revision?:string|null;returnTo?:string;basis?:"screen"|"detail"|"utility"|"working";children?:ReactNode}){
  // The site case, its saved revision and the shared layout all open the detailed case at its headline.
  const caseView=!basis || basis==="detail" || basis==="working";
  const href=caseView ? explanationUrl(site,revision,returnTo)+"#cost" : explanationUrl(site,undefined,returnTo)+"&basis="+basis;
  return <a className="text-link" href={href} onClick={event=>{
    event.stopPropagation();
    if (returnTo) return;
    const destination=new URL(href,window.location.origin);
    destination.searchParams.set("returnTo",window.location.pathname+window.location.search+window.location.hash);
    event.currentTarget.href=destination.toString();
  }}>{children??(basis==="utility"?"Inspect layout estimate":"Open cost per charge")}</a>;
}
