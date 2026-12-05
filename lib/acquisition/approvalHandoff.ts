import { z } from "zod";
import { obligationSnapshot } from "./contractObligations";
import type { CaseEvent, CaseRecord } from "./caseReview";

export const approvalRoutes=["Finance review","Partner review","Legal review"] as const;
export const economicUnits=["per property/month","per stall/month","per property, one-time"] as const;
const text=z.string().trim().min(1).max(180);
const note=z.string().trim().min(1).max(4000);
export const versionEvidenceLink=z.url({protocol:/^https$/}).max(2000).refine(value=>{
  const url=URL.parse(value);
  return !!url && !url.username && !url.password;
}, "Use a source link without embedded credentials.");
const source={source:versionEvidenceLink,asOf:z.iso.date()};
export const approvalBasis=z.strictObject({
  economics:z.strictObject({...source,amount:z.number().finite().nonnegative().max(1e12),currency:z.string().regex(/^[A-Z]{3}$/),unit:z.enum(economicUnits)}).nullable(),
  power:z.strictObject({...source,capacityKw:z.number().positive().finite().max(1e9),availableOn:z.iso.date()}).nullable(),
  zoning:z.strictObject({...source,position:note}).nullable(),
}).refine(b=>!!(b.economics||b.power||b.zoning),"Record at least one source-backed assumption.");
export type ApprovalBasis=z.infer<typeof approvalBasis>;
export const versionedReview=z.strictObject({
  documentVersion:text,
  previousRevision:z.number().int().positive().nullable(),
  basis:approvalBasis,
  localRule:z.strictObject({scope:text,terms:note,source:versionEvidenceLink}).nullable(),
});
export const reviewedHandoff=z.strictObject({throughRevision:z.number().int().positive(),conditions:note});
export const handoffReceipt=z.strictObject({packageRevision:z.number().int().positive(),reference:text});
type Revision=CaseRecord["events"][number];
type Reviewed=Extract<CaseEvent,{kind:"review"}>;
type Handoff=Extract<CaseEvent,{kind:"delivery"}>;
export const isVersioned=(e:CaseEvent):e is Reviewed & {versioned:NonNullable<Reviewed["versioned"]>}=>e.kind==="review" && !!e.versioned;

export function basisLines(b:ApprovalBasis):string[] {
  return [
    b.economics && `Economics · ${b.economics.currency} ${b.economics.amount} ${b.economics.unit} · ${b.economics.asOf} · ${b.economics.source}`,
    b.power && `Power · ${b.power.capacityKw} kW available ${b.power.availableOn} · ${b.power.asOf} · ${b.power.source}`,
    b.zoning && `Zoning · ${b.zoning.position} · ${b.zoning.asOf} · ${b.zoning.source}`,
  ].filter((v):v is string=>!!v);
}

export function basisChanges(prior:ApprovalBasis,now:ApprovalBasis):string[] {
  const changes:string[]=[];
  for(const field of ["economics","power","zoning"] as const) {
    if(!!prior[field]!==!!now[field]) changes.push(field+" evidence "+(now[field]?"added":"omitted from revised basis"));
  }
  const a=prior.economics,b=now.economics;
  if(a&&b) {
    if(a.currency!==b.currency||a.unit!==b.unit) changes.push(`Economics needs a common basis · ${a.currency} ${a.unit} → ${b.currency} ${b.unit}`);
    else if(a.amount!==b.amount) changes.push(`Economics · ${a.amount} → ${b.amount} ${b.currency} ${b.unit}`);
  }
  if(prior.power&&now.power) {
    if(prior.power.capacityKw!==now.power.capacityKw) changes.push(`Power capacity · ${prior.power.capacityKw} → ${now.power.capacityKw} kW`);
    if(prior.power.availableOn!==now.power.availableOn) changes.push(`Power availability · ${prior.power.availableOn} → ${now.power.availableOn}`);
  }
  if(prior.zoning&&now.zoning&&prior.zoning.position!==now.zoning.position) changes.push(`Zoning · ${prior.zoning.position} → ${now.zoning.position}`);
  return changes;
}

export function approvalHandoffIssue(rows:Pick<Revision,"revision"|"event">[],next:CaseEvent,currentRevision:number):string|null {
  if(next.kind==="review") {
    const dedicated=approvalRoutes.some(route=>route===next.route);
    if(dedicated!==!!next.versioned) return "Record an external version and source-backed basis for this review discipline.";
    if(!dedicated && ["Basis revised","Re-review requested"].includes(next.outcome)) return "Choose a versioned review discipline.";
    if(!next.versioned) return null;
    const last=rows.filter(r=>isVersioned(r.event)&&r.event.route===next.route).at(-1);
    if((last?.revision??null)!==next.versioned.previousRevision) return "The prior review revision must be the latest version for this discipline.";
    if((next.outcome==="Re-review requested"||next.outcome==="Basis revised")&&!last) return "Record the earlier external review and its basis first.";
    if(last && next.date<last.event.date) return "The new version predates the previous review.";
    if(Object.values(next.versioned.basis).some(field=>field && field.asOf>next.date)) return "Supporting evidence must be dated on or before the recorded review.";
    if(next.outcome==="Basis revised" && last && isVersioned(last.event) && !basisChanges(last.event.versioned.basis,next.versioned.basis).length) return "Record the changed assumption, or choose an external review outcome.";
  }
  if(next.kind!=="delivery") return null;
  if(next.status==="Package reviewed for handoff") {
    if(next.receipt) return "Record the receiving evidence separately from the package review.";
    if(!next.reviewedPackage||next.reviewedPackage.throughRevision!==currentRevision || !rows.length) return "Review this pursuit's current evidence before preparing the package.";
    if(rows.some(row=>row.event.date>next.date)) return "The package review date precedes evidence included in this version.";
    return null;
  }
  if(next.reviewedPackage) return "A reviewed package requires a package review event.";
  const packages=rows.filter(row=>row.event.kind==="delivery" && row.event.reviewedPackage);
  if(next.receipt) {
    const linked=packages.find(r=>r.revision===next.receipt?.packageRevision);
    if(!linked || next.status==="Agreement executed") return "Choose a reviewed package for the delivery receipt.";
    if(next.status==="Returned for evidence" || next.status==="Accepted in writing") {
      const submitted=rows.filter(row=>row.event.kind==="delivery" && row.event.status==="Package submitted").at(-1)?.event;
      if(submitted?.kind!=="delivery" || submitted.receipt?.packageRevision!==next.receipt.packageRevision) return "The receiving response must reference the submitted package version.";
    }
    if(linked.event.date>next.date) return "The receipt date precedes the package review.";
  } else if(packages.length && next.status!=="Agreement executed") return "Record the receiving team's reference against the reviewed package.";
  return null;
}

export function packageText(pursuit:CaseRecord,revision:number) {
  const prepared=pursuit.events.find(row=>row.revision===revision);
  if(!prepared||prepared.event.kind!=="delivery"||!prepared.event.reviewedPackage) return null;
  const e=prepared.event;
  const pkg=e.reviewedPackage!;
  const parts=[pursuit.name+" — delivery handoff","Package reviewed "+e.date+" · revision "+revision,
    "Pursuit: "+pursuit.use+" · "+pursuit.route,"Receiving team: "+e.receiver,"Prepared by: "+prepared.actor,
    "Owner: "+e.owner,"Next action: "+e.nextCheck,"Conditions: "+pkg.conditions,"Review evidence: "+e.evidence,"Source: "+e.source,
    "", "Pursuit evidence through revision "+pkg.throughRevision];
  for(const row of pursuit.events.filter(x=>x.revision<=pkg.throughRevision)) {
    const ev=row.event;
    parts.push("",`r${row.revision} · ${ev.date} · ${ev.kind} · recorded by ${row.actor}`);
    if(ev.kind==="obligation") parts.push(ev.terms.title+" · "+ev.terms.category+" · "+ev.terms.state,
      "Deadline: "+(ev.terms.dueOn??"Condition-based"),"Trigger: "+(ev.terms.trigger??"—"),
      ev.terms.contractVersion+" · "+ev.terms.clause+" · "+ev.terms.contractSource);
    if(ev.kind==="demand") parts.push(`${ev.marketNeed} · ${ev.quantity} ${ev.unit} required by ${ev.needBy}`);
    if(ev.kind==="tour") parts.push(["power","price","location","layout","entitlement"].map(k=>k+": "+(ev[k as keyof typeof ev]??"Unrecorded")).join(" · "));
    if(ev.kind==="economics") parts.push(`${ev.currency} ${ev.rent+ev.infrastructure+ev.maintenance+ev.additional}/month for ${ev.stalls} stalls`);
    if(ev.kind==="delivery") parts.push(ev.status+" · "+ev.receiver);
    if(ev.kind==="review") {
      parts.push(ev.route+" · "+ev.outcome+" · authority: "+ev.authority);
      if(ev.versioned) {
        parts.push("External document version: "+ev.versioned.documentVersion,...basisLines(ev.versioned.basis));
        if(ev.versioned.localRule) parts.push("Documented rule ("+ev.versioned.localRule.scope+"): "+ev.versioned.localRule.terms+" · "+ev.versioned.localRule.source);
      }
    }
    parts.push(ev.evidence,"Owner: "+ev.owner,"Next action: "+ev.nextCheck,"Source: "+ev.source);
  }
  const receipts=pursuit.events.filter((r):r is Revision & {event:Handoff}=>r.event.kind==="delivery"&&r.event.receipt?.packageRevision===revision);
  parts.push("","Recorded delivery receipts");
  if(!receipts.length) parts.push("No receiving-team receipt recorded.");
  for(const {revision:r,event:v,actor} of receipts) parts.push(`r${r} · ${v.status} · ${v.date} · ${v.receiver} · ${v.receipt?.reference} · recorded by ${actor}`,v.evidence,"Owner: "+v.owner,"Next action: "+v.nextCheck,"Source: "+v.source);
  return parts.join("\n")+"\n";
}

// A portable record of the evidence actually reviewed. Package receipts remain
// separate events and can arrive later without changing this export.
export function deliveryPackage(siteId:string,pursuit:CaseRecord,revision:number) {
  const prepared=pursuit.events.find(row=>row.revision===revision);
  if(!prepared || prepared.event.kind!=="delivery" || !prepared.event.reviewedPackage) return null;
  const review=prepared.event;
  const through=prepared.event.reviewedPackage.throughRevision;
  return {
    schema:"moove.acquisition.delivery-package",schemaVersion:1,siteId,pursuitId:pursuit.id,packageRevision:revision,
    pursuit:{name:pursuit.name,use:pursuit.use,transaction:pursuit.route},
    reviewed:{throughRevision:through,date:review.date,recordedBy:prepared.actor,recordedAt:prepared.at,owner:review.owner,receiver:review.receiver,
      conditions:prepared.event.reviewedPackage.conditions,evidence:review.evidence,source:review.source},
    obligations:obligationSnapshot(pursuit.events,through),
    evidence:pursuit.events.filter(row=>row.revision<=through).map(row=>({revision:row.revision,recordedBy:row.actor,recordedAt:row.at,event:row.event})),
  };
}
