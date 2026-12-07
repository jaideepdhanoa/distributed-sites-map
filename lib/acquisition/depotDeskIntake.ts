import type {DeskAssessmentView} from "./depotDeskTypes";
import {researchSourceUrl} from "./propertyResearch";
type Payload={facts?:Record<string,string>;uses?:string[];sourceUrl?:string;observedAt?:string;sourceUpdatedAt?:string;recordKind?:string};
const openStages=new Set(["shortlist backup","shortlist pursuit","loi pursuit","in loi","loi","pursuing","pursue","lease pursuit"]);
export function deskIntake(payload:Payload,sourceSystem:string):DeskAssessmentView|null {
  const facts=new Map(Object.entries(payload.facts??{}).map(([k,v])=>[k.trim().toLowerCase(),String(v).trim()]));
  const status=(facts.get("status")??facts.get("stage")??"").toLowerCase();
  const use=(payload.uses??[]).join(" ").toLowerCase();
  const openTask=sourceSystem==="asana" && facts.get("asana task completion")?.toLowerCase()==="open" && /pit stop|service|parking|depot/.test(use);
  if(!openStages.has(status) && !openTask) return null;
  const source=researchSourceUrl(payload.sourceUrl);
  const notes=["reason for status","consideration points/confirmation points","potential concerns","site notes","additional site details"].map(k=>facts.get(k)).filter(Boolean).join(" ").toLowerCase();
  let question="Obtain the offered footprint, gate and turning dimensions, exclusive charging positions and a dated utility letter stating reserved kW and delivery date.";
  if (/tenant|possession|demis|subdivid/.test(notes)) question="Confirm the offered boundary, possession date, shared access and utilities on the lease exhibit.";
  else if (/railroad|railway|rrx/.test(notes)) question="Check queue storage, turning space and vehicle crossing rights against the rail alignment.";
  else if (/residen/.test(notes)) question="Confirm frontage, overnight operating limits and the fleet route near neighboring residences.";
  else if (/parking|offhail/.test(use)) question="Get a numbered parking plan, reserved stall count, access hours and a measured return route.";
  else if (/service/.test(use)) question="Get an offered floor plan with door and lift clearances, swept paths, allocated spaces and a dated utility service letter stating the available kW.";
  const rawDate=(payload.sourceUpdatedAt??payload.observedAt??"").slice(0,10);
  return {kind:"intake",note:null,question,asOf:rawDate,withheld:false,
    citations:source?[{label:sourceSystem==="asana"?"Referral task":"Referral worksheet",url:source}]:[]};
}
