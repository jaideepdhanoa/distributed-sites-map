import type { AcquisitionOfferCase } from "@/lib/charging/acquisitionOffer";
import { amounts } from "@/lib/charging/model";

import { compactDollars } from "@/lib/displayMoney";

export const compactMoney = (value:number) => compactDollars(value);

function compactOffer(value:number) {
  // A rounded-up offer would exceed the modeled limit.
  const unit = value >= 1_000_000 ? 1_000_000 : value >= 1_000 ? 1_000 : 1;
  const step = Math.max(1, unit / 1000);
  return compactMoney(Math.floor(value / step) * step);
}

function discountLabel(value:number) {
  const percent = value * 100;
  return (percent > 0 && percent < 0.1 ? "<0.1" : percent.toLocaleString("en-US", {maximumFractionDigits:1})) + "% below ask";
}

export function offerStatus(offer:AcquisitionOfferCase) {
  if (offer.ask == null) return "Confirm asking price";
  if (offer.tier === "lower-utility") return "Needs a lower upgrade cost";
  return offer.tier === "negotiated" ? "Needs a price cut" : "At asking price";
}

export function AcquisitionOfferTerms({offer, href}:{offer:AcquisitionOfferCase;href?:string}) {
  const ceiling=offer.offer ?? offer.central.ceiling;
  const label=offer.ask==null ? "Modeled ceiling" : "Screening price";
  return <>
    <div><dt>{offer.ask == null ? "Modeled price" : "Asking price"}</dt>
      <dd title={amounts(offer.ask ?? offer.modeledPrice)}>{compactMoney(offer.ask ?? offer.modeledPrice)}</dd></div>
    <div><dt>{label}</dt><dd title={amounts(Math.floor(ceiling))}>
      {href ? <a className="text-link" href={href} aria-label={"Test "+label.toLowerCase()+" of "+amounts(Math.floor(ceiling))}>{compactOffer(ceiling)}</a> : compactOffer(ceiling)}</dd>
      <small>{offer.tier==="lower-utility" && offer.low?"Low · "+compactMoney(offer.low.upgrade):"Central · "+compactMoney(offer.central.upgrade)} power</small>
      {offer.discount != null && offer.discount > 0 && <small>{discountLabel(offer.discount)}</small>}</div>
  </>;
}
