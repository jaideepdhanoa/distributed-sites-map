import { acquisitionPrice } from "../selection/acquisitionPrice";
import type {DealProps} from "../types";
import type {ChargingFootprint} from "../spaces/pipelineFit";
import { priceableLayouts } from "./groundPrices";
import type {ScreenTenure} from "./preliminary";

export type PlanningPrice = {
  value:number; label:string; validation:string; source?:string|null; date?:string|null; layouts:ChargingFootprint[];
};

/** Evidence for a possible purchase may support a cost sensitivity before it supports a comparable offer. */
export function planningPriceCases(d:DealProps, selected?:ScreenTenure):PlanningPrice[] {
  const review=d.opportunityReview, option=review?.primary, fit=d.chargingSpace;
  if (!review || !option || d.kind!=="pipeline" || selected?.rights==="unavailable" || selected?.terms==="lease" ||
      !["Shortlist","Investigate","Watch availability","Hold","Reserve","Suggest drop"].includes(option.disposition) ||
      !["Property only","Operating acquisition","Offered acquisition","Site lead"].includes(option.route) ||
      /dropped|off[ -]market/i.test(d.stage??"") || fit?.value==="Use unavailable") return [];
  const layouts = priceableLayouts(d);
  if (!layouts.length) return [];
  const wait=option.disposition==="Watch availability" || d.listing_removed || Boolean(d.chargingHold && /seller availability/i.test(d.chargingHold));
  const gates = wait ? ["Only if the property becomes available on these terms."] : [];
  const prices = acquisitionPrice(d);
  const explicit = prices.facts.filter(f => f.origin === "planning");
  if (!explicit.length && d.asking_price_scope && d.asking_price_scope !== "property") return [];
  if (!explicit.length && /bundle|business.only|no real estate|leasehold|archived offering/i.test(d.selectionResearch?.scope ?? "")) return [];
  // The review identifies which assets a purchase case can fund. A cheaper amount in another
  // record can refer to the business alone and cannot add a property-purchase case.
  const candidates = explicit.length ? explicit : prices.unique;
  const quotes = candidates.filter((f,i) => f.value > 0 && candidates.findIndex(other => other.value === f.value) === i);
  return quotes.map(f => ({
    value:f.value, label:f.label, source:f.source, date:f.date, layouts,
    validation:[...gates, prices.conflict ? "The recorded prices disagree." : "",
      prices.conflict && explicit.length ? "Only the reviewed purchase terms are modeled." : "",
      f.validation || "Confirm the purchase price, included real estate and charging rights."].filter(Boolean).join(" "),
  }));
}
