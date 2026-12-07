import { askingView } from "../selection/acquisitionPrice";
import { offeredTransaction } from "../selection/opportunityDisplay";
import { siteDossierHref } from "../siteLink";
import type { DealProps } from "../types";
import { offeredDocumentPremises } from "./depotDocumentPremises";
import type { PropertyLinkTarget } from "./propertyLinkCatalog";
import { researchSourceUrl, type LinkedCharging } from "./propertyResearch";
import { reportedOfferTerms } from "./screening";
import type { AcquisitionSource } from "./serverTypes";

type OfferTerm = {label:string;value:string;currency:string|null;source:string;href:string|null;date:string|null};
export type PropertyOffer = {
  kind:"referral"|"distributed";
  id:string; href:string; name:string; premises:string[]; uses:string[]; stages:string[];
  terms:OfferTerm[]; charging?:LinkedCharging;
};

const sources = {gmail:"Broker forward",asana:"Asana referral",sheets:"Regional tracker",manual:"Submitted evidence"};
const unique = (items:string[]) => [...new Set(items.filter(Boolean))];

export function referralOffer(siteId:string, observations:AcquisitionSource[]):PropertyOffer|null {
  const current = observations.filter(source=>source.isCurrent && source.recordKind==="lead");
  if (!current.length) return null;
  const primary = current.find(source=>source.sourceSystem!=="manual") ?? current[0];
  const stages = current.flatMap(source=>Object.entries(source.facts)
    .filter(([field])=>field.trim().toLowerCase()==="status").map(([,value])=>value.trim()));
  return {kind:"referral",id:siteId,name:primary.siteName,href:"/properties/"+encodeURIComponent(siteId)+"?section=evidence",
    premises:unique(current.map(offeredDocumentPremises)),uses:unique(current.flatMap(source=>source.uses)),stages:unique(stages),
    terms:reportedOfferTerms(current).map(fact=>({label:fact.field,value:fact.value,currency:/rent|price|cost|\$/.test(fact.field.toLowerCase()) ? fact.currency : null,
      source:sources[fact.sourceSystem],href:researchSourceUrl(fact.sourceUrl),date:fact.sourceUpdatedAt || fact.observedAt || null}))};
}

/** Only the selected distributed target can supply a listing or a priced case. A universe parcel may have neither. */
export function distributedOffer(target:PropertyLinkTarget, deal:DealProps|undefined, charging:LinkedCharging|null):PropertyOffer {
  const listing=deal?.deal_id===target.siteId ? deal : undefined;
  const price=listing && askingView(listing);
  const option=listing?.opportunityReview?.primary;
  return {kind:"distributed",id:target.siteId,name:target.name,href:siteDossierHref(target.siteId,target.market),
    premises:target.address ? [target.address] : [],uses:option ? [offeredTransaction(option,listing?.selectionResearch?.scope)] : [],stages:listing?.stage ? [listing.stage] : [],
    terms:price && price.amount!=="Current ask unknown" ? [{label:"Distributed Sites price",value:price.amount,currency:null,
      source:price.label || "Distributed Sites listing",href:researchSourceUrl(price.url),date:null}] : [],
    ...(charging ? {charging} : {})};
}
