import {combinationChoices, combinationIds, resolveCombination, trimmedCombinationRow, type CombinationCatalog, type CombinationResult} from "./areaCombination";
import {areaCounts, layoutRights, rightsSummary} from "./assessedMix";
import type {ParcelCase} from "./parcelLayout";
import type {Zone} from "./options";

export type ExpansionLimits = {maxStates:number; maxDepth:number};
export type ExpansionBranch = {
  scope:string; baseMix:string; baseName:string; baseStalls:number; ids:string[]; stalls:number; delta:number;
  knownStalls:number; aboveKnown:number; hasFiledBranch:boolean; changes:{area:string;from:number;to:number}[];
  condition:string; rights:string; matchedMix?:string; checkedLayouts:number; limitedByService?:boolean;
};
export type ExpansionReview = {
  baseMix:string; baseStalls:number; branches:ExpansionBranch[]; tested:number; limited:boolean;
  limits:ExpansionLimits; reason?:string;
};

const defaults:ExpansionLimits={maxStates:48,maxDepth:5};
function bounded(value:number|undefined,fallback:number,max:number) {
  return Number.isFinite(value) ? Math.min(max,Math.max(0,Math.floor(value!))) : fallback;
}
const total=(layout:ParcelCase)=>layout.rows.reduce((sum,row)=>sum+row.count,0);
const key=(ids:string[])=>JSON.stringify([...ids].sort());

function operatingUse(layout:ParcelCase,zones:Map<string,Zone>) {
  const kinds=new Set(layout.rows.map(row=>zones.get(row.area)?.kind));
  const uses:string[]=[];
  if (kinds.has("ground")) uses.push("paving");
  if (kinds.has("vacuum") || kinds.has("apron") || kinds.has("storage")) uses.push("release of outdoor operations");
  if (kinds.has("bay")) uses.push("bay conversion");
  const description=uses.length ? uses.join(" and ") : "parking and existing pads";
  return description[0].toUpperCase()+description.slice(1);
}

export function operatingTerms(layout:ParcelCase,zones:Map<string,Zone>) {
  return [operatingUse(layout,zones),...(layout.period && layout.period!=="all-hours" ? [layout.period] : []),
    ...(layout.retainedAreas?.length ? ["retain "+layout.retainedAreas.join(", ")] : [])].join(" · ");
}

type Trial={ids:string[];depth:number;predicted:number};
type Search={
  base:ParcelCase; start:number; reference:boolean; tested:number; seen:Set<string>; frontier:Trial[];
};
type Winner={value:ExpansionBranch; source:Search; rank:number[]; trialKey:string};
function preference(a:number[],b:number[]) {
  for (let i=0;i<a.length;i++) if(a[i]!==b[i]) return a[i]-b[i];
  return 0;
}

function changedAreas(base:ParcelCase,result:CombinationResult) {
  const ids=combinationIds(base);
  const before=new Map(areaCounts(base.rows).map((p,i)=>[p.area,{stalls:p.stalls,id:ids[i]}]));
  const after=new Map(result.components.map(p=>[p.area,p]));
  return [...new Set([...before.keys(),...after.keys()])].sort().filter(area=>before.get(area)?.id!==after.get(area)?.id)
    .map(area=>({area,from:before.get(area)?.stalls ?? 0,to:after.get(area)?.stalls ?? 0}));
}

/** Test a smaller expansion below a utility threshold by shortening contiguous rows of the winning layout.
 * Keep the same areas, operating branch and source; every shortened bay and aisle must replay. */
export function reviewExpansionBelow(catalog:CombinationCatalog, branch:ExpansionBranch, base:ParcelCase,
  cap:number):ExpansionBranch|undefined {
  if(!Number.isInteger(cap) || cap<=Math.max(branch.baseStalls,branch.knownStalls) || cap>=branch.stalls) return;
  let current=resolveCombination(catalog,branch.ids,base);
  if (!current.valid || current.stalls!==branch.stalls) return;
  let remaining=current.stalls-cap;
  const prior=new Map(areaCounts(base.rows).map(p=>[p.area,p.stalls]));
  const candidates=current.components.filter(p=>p.rows.length===1 && p.stalls>Math.max(1,prior.get(p.area) ?? 0))
    .sort((a,b)=>(b.stalls-(prior.get(b.area)??0))-(a.stalls-(prior.get(a.area)??0)) || a.area.localeCompare(b.area));
  for(const part of candidates) {
    const trim=Math.min(remaining,part.stalls-Math.max(1,prior.get(part.area)??0));
    for(const fromEnd of [false,true]) {
      const clipped=trimmedCombinationRow(catalog,part,part.stalls-trim,fromEnd);
      if(!clipped) continue;
      const ids=current.components.map(p=>p.area===part.area ? clipped.id : p.id);
      const next=resolveCombination(catalog,ids,base);
      if(!next.valid || next.stalls!==current.stalls-trim) continue;
      current=next;
      remaining-=trim;
      break;
    }
    if(!remaining) break;
  }
  if(remaining || !current.layout || current.stalls!==cap) return;
  return {...branch,ids:current.components.map(p=>p.id),stalls:cap,delta:cap-branch.baseStalls,
    aboveKnown:cap-branch.knownStalls,changes:changedAreas(base,current),matchedMix:current.matchedCase?.mixId,
    rights:rightsSummary(layoutRights(current.layout.rows,catalog.zones)),limitedByService:true};
}

/** A bounded geometry screen. Every returned selection must still replay in the personal map editor. */
export function reviewExpansion(catalog:CombinationCatalog,reference:ParcelCase,requested:Partial<ExpansionLimits>={}):ExpansionReview {
  const limits={
    maxStates:bounded(requested.maxStates,defaults.maxStates,192),
    maxDepth:bounded(requested.maxDepth,defaults.maxDepth,10),
  };
  const review:ExpansionReview={baseMix:reference.mixId ?? "",baseStalls:total(reference),tested:0,limited:false,limits,branches:[]};
  const sameReference=catalog.cases.find(c=>c.mixId===reference.mixId && c.mixId && key(combinationIds(c))===key(combinationIds(reference)));
  if (!sameReference) return {...review,reason:"The reference drawing must be matched to the current measured parcel."};
  const starting=resolveCombination(catalog,combinationIds(sameReference),sameReference);
  if(!starting.valid || starting.stalls!==review.baseStalls)
    return {...review,reason:starting.reason || "The reference layout no longer fits the current rows and access constraints."};

  const zones=new Map(catalog.zones.map(zone=>[zone.label,zone]));
  const seeds:Search[]=[];
  const origins=new Set<string>();
  const known=new Map<string,number>();
  function branchKey(layout:ParcelCase) {
    return JSON.stringify([operatingUse(layout,zones),layout.period || "all-hours",[...(layout.retainedAreas ?? [])].sort()]);
  }
  for(const c of [sameReference,...catalog.cases]) {
    if (!c.mixId) continue;
    const ids=combinationIds(c);
    if (!ids.length) continue;
    // Two similarly named drawings can have different access routes or releases. Keep both when those terms differ.
    const origin=JSON.stringify([key(ids),c.period,c.approach,[...(c.retainedAreas ?? [])].sort(),c.condition,c.conversionCost,c.lostAnnualCash]);
    if(origins.has(origin)) continue;
    origins.add(origin);
    const start=total(c), branch=branchKey(c);
    if(c!==sameReference) {
      const replay=resolveCombination(catalog,ids,c);
      if(!replay.valid || replay.stalls!==start) continue;
    }
    known.set(branch,Math.max(start,known.get(branch) ?? 0));
    seeds.push({base:c,start,reference:c===sameReference,tested:0,seen:new Set([key(ids)]),frontier:[{ids,depth:0,predicted:start}]});
  }

  const winners=new Map<string,Winner>();
  function record(result:CombinationResult,trial:Trial,source:Search) {
    if(!result.layout || result.stalls<=source.start) return;
    const layout=result.layout, branch=branchKey(layout);
    const knownBranch=known.get(branch);
    const baseline=knownBranch ?? source.start;
    // Exclude already-drawn capacity in the same operating branch from the additional-stall screen.
    if(result.stalls<=baseline) return;
    const changes=changedAreas(source.base,result);
    const old=winners.get(branch);
    const comparableBase=branchKey(source.base)===branch;
    const trialKey=key(trial.ids);
    // Break ties using the closest comparable assessed basis, then the reference and fewest edits.
    const rank=[result.stalls,Number(comparableBase),source.start,Number(source.reference),-changes.length];
    const comparison=old ? preference(old.rank,rank) : -1;
    if(old && (comparison>0 || comparison===0 && old.trialKey<=trialKey)) return;
    const specific=changes.filter(p=>p.to>0).map(p=>zones.get(p.area)?.check).filter((s):s is string=>Boolean(s));
    const condition=["Conditional field-check trial. Verify pavement edges, curbs or landscaping, continuous vehicle access and the operating release.",
      ...new Set(specific)].join(" ");
    const rights=rightsSummary(layoutRights(layout.rows,catalog.zones));
    winners.set(branch,{source,rank,trialKey,value:{
      scope:operatingTerms(layout,zones),baseMix:source.base.mixId!,baseName:source.base.name,baseStalls:source.start,ids:trial.ids,
      stalls:result.stalls,delta:result.stalls-source.start,knownStalls:baseline,aboveKnown:result.stalls-baseline,hasFiledBranch:knownBranch!==undefined,
      changes,condition,rights,matchedMix:result.matchedCase?.mixId,checkedLayouts:0,
    }});
  }

  // Take one trial per seed per round so larger portfolios do not consume the full budget on the first drawing.
  while(review.tested<limits.maxStates && seeds.some(s=>s.frontier.length)) {
    for(const source of seeds) {
      if(review.tested>=limits.maxStates) break;
      if(!source.frontier.length) continue;
      source.frontier.sort((a,b)=>b.predicted-a.predicted || a.depth-b.depth || key(a.ids).localeCompare(key(b.ids)));
      const trial=source.frontier.shift()!;
      review.tested++; source.tested++;
      const result=resolveCombination(catalog,trial.ids,source.base);
      if(!result.valid || !result.layout) continue;
      record(result,trial,source);
      if(trial.depth>=limits.maxDepth) {review.limited=true;continue;}
      const depth=trial.depth+1;
      const counts=new Map(result.components.map(p=>[p.area,p.stalls]));
      function queue(ids:string[],predicted:number) {
        const signature=key(ids);
        if(!ids.length || source.seen.has(signature)) return;
        source.seen.add(signature);
        source.frontier.push({ids,depth,predicted});
      }
      for(const option of combinationChoices(catalog,trial.ids,source.base)) {
        if(option.upgrade) queue(option.upgrade.nextIds,result.stalls+option.upgrade.stalls-option.stalls);
        if(!option.nextIds || option.state==="blocked") continue;
        if(option.state==="included") {
          // A smaller intermediate layout can free an aisle for a different arrangement.
          queue(option.nextIds,result.stalls-option.stalls);
        } else {
          const removed=option.conflicts.reduce((sum,area)=>sum+(counts.get(area) ?? 0),0);
          queue(option.nextIds,result.stalls-removed+option.stalls);
        }
      }
    }
  }
  review.limited ||= seeds.some(s=>s.frontier.length);
  review.branches=[...winners.values()].map(w=>({...w.value,checkedLayouts:w.source.tested}))
    .sort((a,b)=>b.stalls-a.stalls || b.aboveKnown-a.aboveKnown || a.scope.localeCompare(b.scope));
  if(!review.branches.length) review.reason=review.tested
    ? "No additional stalls were found above the assessed drawings in the tested operating branches."
    : "No combination was tested within the review limits.";
  return review;
}
