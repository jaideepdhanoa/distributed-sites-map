import type {Evidence,Inputs,Key} from "./model";
import type {WorkingLayout} from "./workingLayout";

export const planning:Evidence={status:"assumed",source:"Scenario estimate",date:""};
export function sourceValue(input:Inputs,key:Key){
  return input.sourceValues?.[key] ?? {value:input.values[key],evidence:input.evidence[key]??planning};
}

/** Keep the first source observation while the case value is explored repeatedly. */
export function trialValue(input:Inputs,key:Key,value:number|null):Inputs {
  if(input.values[key]===value)return input;
  const source=sourceValue(input,key);
  const sourceValues={...input.sourceValues};
  const follows=value===source.value;
  if(follows)delete sourceValues[key];else sourceValues[key]=source;
  return {...input,...(key==="stalls" ? {siteMaximumStalls:undefined} : {}),values:{...input.values,[key]:value},sourceValues,
    evidence:{...input.evidence,[key]:follows?source.evidence:{...planning}},
    comparable:["depot","years","energy","efficiency","rate"].includes(key)?false:input.comparable};
}
export function changeValue(input:Inputs,key:Key,value:number|null){
  let next=trialValue(input,key,value);
  if((key==="hostWeek" || key==="hostEnd") && value!=null){
    const own=key==="hostWeek"?"ownWeek":"ownEnd",required=key==="hostWeek"?"weekdayHours":"weekendHours";
    const total=input.values[required], covered=input.values[own], host=input.values[key];
    if(total!=null && covered!=null && host!=null && covered+host===total)
      next=trialValue(next,own,Math.max(0,total-value));
  }
  return next;
}
export function explanationUrl(site:string,revision?:string|null,returnTo?:string){
  const params=new URLSearchParams({site,view:"explain"});
  if(revision)params.set("case",revision);
  if(returnTo)params.set("returnTo",returnTo);
  return "/charging?"+params.toString();
}

/** A shared cost link must reopen the footprint named when the figures were shared. */
export function workingEconomicsHref(site:string,mixId:string,returnTo?:string,workingRevision?:string|null) {
  const params = new URLSearchParams({basis:"working",layout:mixId});
  if (workingRevision) params.set("layoutRevision",workingRevision);
  return explanationUrl(site,undefined,returnTo) + "&" + params + "#cost";
}

/** Older links may omit the revision. An explicit identity must still match the current drawing. */
export function matchesWorkingLink(
  working: Pick<WorkingLayout,"mixId"|"layoutRevision"> | undefined,
  mix?: string | null, revision?: string | null, currentRevision?: string | null,
) {
  return !!working && (mix == null || mix === working.mixId) &&
    (revision == null || revision === working.layoutRevision) &&
    (currentRevision == null || currentRevision === working.layoutRevision);
}

export function reviseSource(input:Inputs,key:Key,value:number|null,evidence:Evidence):Inputs{
  if(input.sourceValues?.[key] && value!==input.values[key])
    return {...input,sourceValues:{...input.sourceValues,[key]:{value,evidence}}};
  const sourceValues={...input.sourceValues};
  delete sourceValues[key];
  return {...input,sourceValues,values:{...input.values,[key]:value},evidence:{...input.evidence,[key]:evidence},
    comparable:key==="depot"?false:input.comparable};
}
