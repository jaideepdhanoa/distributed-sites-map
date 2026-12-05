import { createHash } from "node:crypto";
import { z } from "zod";
import { mapPower } from "../mapPower";
import type { DealProps, SiteProps } from "../types";

const category=z.enum(["service","grid","flood"]);
export type ProjectReading={category:z.infer<typeof category>;label:string;observations:{value:string;basis:string;date:string}[]};
export type ReadingChoice=ProjectReading & {digest:string};
export type ProjectReadingView={published:ProjectReading[];sharedAt:string|null;editor?:{
  revision:number;siteVersion:number;linkRevision:number;choices:ReadingChoice[];selected:string[];hasRelease:boolean;
}};

export const readingCommand=z.strictObject({
  siteId:z.uuid(),siteVersion:z.number().int().positive(),expectedRevision:z.number().int().nonnegative(),
  linkRevision:z.number().int().positive(), selections:z.array(z.strictObject({category,digest:z.string().regex(/^[0-9a-f]{64}$/)})).max(3)
}).refine(c=>new Set(c.selections.map(s=>s.category)).size===c.selections.length);
export type ReadingCommand=z.infer<typeof readingCommand>;

function day(value:unknown) {
  if(typeof value!=="string" || !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/.test(value)) return null;
  const date=value.slice(0,10), instant=Date.parse(date);
  return Number.isFinite(instant) && new Date(instant).toISOString().slice(0,10)===date ? date : null;
}

/** Construct approved display strings exclusively from typed numbers and controlled categories.
 * The underlying citation contributes to freshness without being included in the shared observation. */
export function readingChoices(deal:DealProps|null,site:SiteProps|null) {
  const power=mapPower(deal,site);
  const choices:ReadingChoice[]=[];
  function add(category:ProjectReading["category"],label:string,rows:{value:string;basis:string;date:string|null;citation:string}[]) {
    if(!rows.length || rows.some(r=>!r.date || !r.citation || !r.value)) return;
    const observations=rows.map(r=>({value:r.value,basis:r.basis,date:r.date!}));
    const digest=createHash("sha256").update(JSON.stringify([category,rows])).digest("hex");
    choices.push({category,label,observations,digest});
  }
  add("service",power.differing?"Electrical service · conflicting readings":"Electrical service",power.service.map(r=>({
    value:r.facts,basis:r.status,date:day(r.date),citation:r.evidence.href || r.evidence.label
  })));
  add("grid","Mapped grid proximity",power.distances.map(r=>({
    value:[r.sub!=null && r.sub+" mi to substation",r.line!=null && r.line+" ft to line"].filter(Boolean).join(" · "),
    basis:"Mapped distance to infrastructure",date:day(r.date),citation:r.source.href || r.source.label
  })));
  const zone=site?.flood_zone?.trim().toUpperCase();
  if(zone && /^(?:A|AE|AH|AO|AR|A99|A(?:[1-9]|[12]\d|30)|V|VE|V(?:[1-9]|[12]\d|30)|X|D|B|C)$/.test(zone))
    add("flood","Recorded flood zone",[{value:"Zone "+zone,basis:"Flood map record",date:day(site?.fields?.flood_zone?.date),citation:site?.fields?.flood_zone?.source || ""}]);
  return choices;
}
