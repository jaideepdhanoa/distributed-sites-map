import type { CSSProperties, ReactNode } from "react";
import type { PropertyOffer } from "@/lib/acquisition/propertyOffers";
import { displayDate } from "./presentation";

function values(items:string[],empty:string) {
  return items.length ? items.map(item=><div key={item}>{item}</div>) : empty;
}

export default function PropertyOffers({offers}:{offers:PropertyOffer[]}) {
  if (offers.length<2) return null;
  const includeCharging = offers.some(offer=>offer.kind==="distributed");
  function row(label:string,render:(offer:PropertyOffer)=>ReactNode) {
    return <tr><th scope="row">{label}</th>{offers.map(offer=><td key={offer.id}>{render(offer)}</td>)}</tr>;
  }
  return <section className="shared-research property-offers" aria-label="Offers at this property">
    <h3>Offers at this property</h3>
    <p>Each column shows the premises and commercial terms from its own record.</p>
    <div className="acq-table-wrap" role="region" aria-label="Offer comparison" tabIndex={0}>
      <table className="acq-table" style={{"--offer-count":offers.length} as CSSProperties}>
        <thead><tr><th scope="col">Compare</th>{offers.map(offer=><th scope="col" key={offer.id}>
          <small>{offer.kind==="distributed" ? "Distributed Sites" : "Depot referral"}</small>
          <a className="text-link" href={offer.href}>{offer.name}</a>
        </th>)}</tr></thead>
        <tbody>
          {row("Premises",offer=>values(offer.premises,"Premises to confirm"))}
          {row("Proposed use",offer=>values(offer.uses,offer.kind==="distributed" ? "Distributed site" : "Use to confirm"))}
          {row("Source stage",offer=>values(offer.stages,"No stage recorded"))}
          {row("Quoted terms",offer=>offer.terms.length ? offer.terms.map((term,index)=><div className="offer-term" key={index}>
            <strong>{term.label}</strong> {term.value}{term.currency && " · "+term.currency}
            <small>{term.href ? <a className="text-link" href={term.href} target="_blank" rel="noreferrer">{term.source} ↗</a> : term.source}
              {term.date && <> · <time dateTime={term.date}>{displayDate(term.date)}</time></>}</small>
          </div>) : "No quoted terms recorded")}
          {includeCharging && row("Modeled cost per charge",offer=>{
            if (offer.kind==="referral") return "No depot charging case shown";
            const charging=offer.charging;
            if (charging?.costPerCharge==null) return "No eligible priced layout";
            return <><strong><a className="text-link" href={charging.href}>{charging.costPerCharge.toLocaleString("en-US",{style:"currency",currency:"USD"})} / charge</a></strong>
              {charging.stalls!=null && <div>{charging.stalls} charging stalls</div>}
              <small>{charging.basis}</small><a className="text-link" href={charging.href}>Open charging case</a></>;
          })}
        </tbody>
      </table>
    </div>
  </section>;
}
