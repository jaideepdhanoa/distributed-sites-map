import { z } from "zod";
import type { CaseEvent, CaseRecord } from "./caseReview";

export const obligationCategories = ["Renewal notice","Option exercise","Payment","Landlord work","Tenant work","Condition","Other"] as const;
export const obligationStates = ["Open","Fulfilled in source","Released in source"] as const;
const clauseText = z.string().trim().min(1).max(180);
const origin = z.number().int().positive().nullable();
const contractSource = z.url({protocol:/^https$/}).max(2000).refine(v=>{
  const url=URL.parse(v);return !!url && !url.username && !url.password;
});

export const obligationTerms = z.strictObject({
  originRevision: origin, previousRevision: origin, title: clauseText, category:z.enum(obligationCategories),
  state:z.enum(obligationStates), contractVersion:clauseText, clause:clauseText, contractSource,
  dueOn:z.iso.date().nullable(), trigger:clauseText.nullable(),
}).refine(o=>Boolean(o.dueOn || o.trigger),"Record a due date or the condition that starts the obligation.")
  .refine(o=>(o.originRevision===null)===(o.previousRevision===null),"Choose the obligation and its latest revision together.");
type Revision = Pick<CaseRecord["events"][number],"revision"|"event">;
type ObligationEvent = Extract<CaseEvent,{kind:"obligation"}>;
export type ObligationVersion = {origin:number;revision:number;event:ObligationEvent};

export function obligationsAt(rows:Revision[],throughRevision:number):ObligationVersion[] {
  const latest=new Map<number,ObligationVersion>();
  for (const {revision,event} of rows) {
    if (revision>throughRevision || event.kind!=="obligation") continue;
    const origin=event.terms.originRevision ?? revision;
    const current=latest.get(origin);
    if (!current || current.revision<revision) latest.set(origin,{origin,revision,event});
  }
  return [...latest.values()].sort((a,b)=>a.origin-b.origin);
}

export function obligationIssue(rows:Revision[],event:ObligationEvent,currentRevision:number):string|null {
  const terms=event.terms;
  if (event.date>new Date().toISOString().slice(0,10)) return "Use a documented evidence date through today. A future obligation can have a future due date.";
  if (terms.originRevision===null) return null;
  const previous=obligationsAt(rows,currentRevision).find(r=>r.origin===terms.originRevision);
  if (!previous || terms.previousRevision!==previous.revision) return "Reopen the latest version of this pursuit’s obligation before recording a change.";
  if (event.date<previous.event.date) return "The documented change predates the previous obligation version.";
  return null;
}

export function obligationSnapshot(rows:Revision[],throughRevision:number) {
  return obligationsAt(rows,throughRevision).map(({origin,revision,event:e})=>({
    obligationRevisionId:origin,revision,category:e.terms.category,title:e.terms.title,status:e.terms.state,owner:e.owner,
    dueOn:e.terms.dueOn,trigger:e.terms.trigger,contractVersion:e.terms.contractVersion,clause:e.terms.clause,contractSource:e.terms.contractSource,
    evidenceAsOf:e.date,evidence:e.evidence,evidenceSource:e.source,nextCheck:e.nextCheck,
  }));
}
