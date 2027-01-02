import PhotoFitChecks from "./spaces/PhotoFitChecks";
import {BrowserReviewLink} from "./spaces/BrowserReviewLink";
import { GroundFitPrices } from "./GroundFitPrices";
import { currentUtilityRates } from "@/lib/charging/utility";
import { chargingActionLabel } from "@/lib/charging/merit";
import { AcquisitionOfferTerms, compactMoney as compact, offerStatus } from "./AcquisitionOfferTerms";
import type { AcquisitionOfferCase } from "@/lib/charging/acquisitionOffer";
import { workingForExport } from "@/lib/charging/workingLayout";
import { explanationUrl, workingEconomicsHref } from "@/lib/charging/evidence";
import { DiligenceLayout } from "./DiligenceLayout";
import SiteCoverageReview from "./SiteCoverageReview";
import type { SelectionRow } from "@/lib/selection/screen";
import type { Opportunity, OpportunitySite } from "@/lib/selection/opportunity";
import { offeredTransaction } from "@/lib/selection/opportunityDisplay";
import { previewAtWord } from "@/lib/displayText";
import { reviewedSpaceHref, workingDrawingHref } from "@/lib/spaces/reviewLink";
import { visitRecordHref } from "@/lib/selection/visitRecordLink";
import { reviewLink } from "@/lib/reviewNavigation";
import { displayedFit, pipelineCost, pricedCaseContext, pricedCaseLabel } from "@/lib/charging/pipelineCost";
import { amounts } from "@/lib/charging/model";
import { filedScreenLabel } from "@/lib/charging/summary";
import { ChargingLink } from "./ChargingLink";
import { Evidence } from "./OpportunityReview";
import { VisitActions } from "./VisitDecision";
import SelectionResearch from "./SelectionResearch";

type Props = { row: SelectionRow; review: OpportunitySite; option: Opportunity; origin: string };
const marketNames:Record<string,string> = {LAS:"Las Vegas", MIA:"Miami", PHX:"Phoenix"};

function OfferComparison({offer,href}:{offer:AcquisitionOfferCase;href:string}) {
  const points = [
    ...(offer.low && offer.low.upgrade < offer.central.upgrade ? [{label:"Low",point:offer.low}] : []),
    {label:"Central",point:offer.central},
    ...(offer.high.upgrade > offer.central.upgrade ? [{label:"High",point:offer.high}] : [])
  ];
  return <section className="shortlist-offer-detail" aria-label="Offer by utility cost">
    <h3>What we can offer</h3>
    <p>{offer.stalls} stalls · {offer.condition} · Depot cost {amounts(offer.target,2)} per charge</p>
    <table><thead><tr><th scope="col">Utility upgrade</th><th scope="col">{offer.ask == null ? "At modeled price" : "At ask"} / charge</th>
      <th scope="col">{offer.ask == null ? "Break-even price" : "Screening price"}</th></tr></thead>
      <tbody>{points.map(({label,point})=><tr key={label}>
        <th scope="row">{label} · {compact(point.upgrade)}</th><td>{amounts(point.atAsk,2)}</td>
        <td>{point.ceiling <= 0 ? "No positive price" : amounts(Math.floor(Math.min(point.ceiling, offer.ask ?? Infinity)))}</td>
      </tr>)}</tbody></table>
    <small>{offer.utilityBasis}{offer.priceBasis && " · "+offer.priceBasis}</small>
    <a className="text-link" href={href}>Test price and upgrade cost</a>
  </section>;
}

export default function ShortlistCard({ row, review, option, origin }:Props) {
  const plan = option.route === review.primary.route ? review.visitPlan : undefined;
  const charging = row.charging;
  const shared = row.financeVisible ? workingForExport(row) : undefined;
  const cost = pipelineCost(charging);
  const fit = displayedFit(row.chargingSpace,charging);
  const alternatives = [review.primary, ...review.alternatives].filter(other => other.route !== option.route);
  const offer = charging?.offerCase;
  const priced = pricedCaseContext(shared && charging ? {...charging, workingLayout:shared, decisionLayouts:undefined} : charging,
    offer ? "offer" : "headline");
  const layout = priced?.layout;
  const u = priced?.model==="utility" || priced?.model==="offer" ? charging?.utility : undefined;
  const point = offer?.tier === "lower-utility" && offer.low ? offer.low : offer?.central;
  const utilityLabel = offer?.tier === "lower-utility" ? "Low" : "Central";
  const recordUrl = row.hasRecord || row.mapped ? reviewLink("/",{site:row.id,city:row.city,funnel:"pipeline",sheet:"full"},origin) : undefined;
  const params = new URLSearchParams({basis:u ? "utility" : "screen"});
  if (offer) {
    params.set("layoutKey",offer.key);
    params.set("offer","1");
    params.set("offerSource",charging.sourceRevision);
    if (u) params.set("utilityRates",currentUtilityRates.version);
  }
  if (!u && layout) {
    params.set("layout",layout.mixId || layout.condition);
  }
  const ledgerUrl = explanationUrl(row.id,undefined,origin)+"&"+params;
  // Shared prices must reopen the filed mix even when the headline is a field test.
  const caseUrl = shared ? workingEconomicsHref(row.id,shared.mixId,origin,shared.layoutRevision)
    : explanationUrl(row.id,undefined,origin)+"#cost";
  return <article aria-labelledby={"title-"+row.id} className="shortlist-card">
    <header className={"shortlist-summary"+(offer ? " shortlist-with-offer" : "")}>
      <div className="shortlist-identity"><h2 id={"title-"+row.id}>{recordUrl ? <a href={recordUrl}>{row.name}</a> : row.name}</h2>
        <small>{marketNames[row.city] ?? row.city}{shared ? <> · Shared acquisition layout · {shared.stalls} {shared.drawingAvailable ? "drawn" : "filed"} stalls</> : row.financeVisible && priced?.stalls!=null && <> · {priced.stalls} stalls in priced layout</>}{!shared && layout?.ledger.validation ? " · Confirm terms" : ""}</small>
        {offer && row.financeVisible && <strong className={"shortlist-terms-status "+offer.tier}>{offerStatus(offer)}</strong>}
      </div>
      {shared ? <dl className="shortlist-metrics shortlist-offer-metrics">
        <div><dt>Modeled purchase</dt><dd>{compact(shared.price)}</dd></div>
        <div><dt>Base / charge</dt><dd>{shared.baseCost == null ? amounts(null,2) : <a className="text-link" href={caseUrl}>{amounts(shared.baseCost,2)}</a>}</dd><small>{compact(shared.baseUtility)} utility</small></div>
        <div><dt>Higher / charge</dt><dd>{amounts(shared.higherCost,2)}</dd><small>{shared.higherUtility == null ? "+50% estimate · "+compact(shared.baseUtility*1.5)+" utility" : compact(shared.higherUtility)+" utility"}</small></div>
      </dl> : offer && point && row.financeVisible ? <dl className="shortlist-metrics shortlist-offer-metrics">
        <AcquisitionOfferTerms offer={offer} href={ledgerUrl}/>
        <div><dt>{offer.ask == null ? "Modeled" : "At ask"} / charge</dt>
          <dd>{amounts(point.atAsk,2)}</dd>
          <small>{utilityLabel} · {compact(point.upgrade)} upgrade</small></div>
      </dl> : row.financeVisible && <dl className="shortlist-metrics shortlist-cost-pair">
        <div><dt>{u?"Central":"Base"}{u ? " · "+compact(u.central)+" utility" : layout && <> · {compact(layout.base.upgrade)} utility</>}</dt><dd>
          {u ? <a className="text-link" href={caseUrl}>{amounts(u.price,2)}</a> : layout ? <a className="text-link" href={caseUrl}>{amounts(layout.base.perCharge,2)}</a> : charging ? <a className="text-link" href={caseUrl}>{cost.value}</a> : cost.value}</dd></div>
        <div><dt>Higher utility{u ? " · "+compact(u.high) : layout && <> · {compact(layout.downside.upgrade)}</>}</dt><dd>{u ? amounts(u.highPrice,2) : layout ? amounts(layout.downside.perCharge,2) : "—"}</dd></div>
      </dl>}
    </header>
    {shared && <p className="shortlist-open-review"><b>{shared.status==="priced" ? shared.support+" fit" : "Needs review"}</b> · {shared.reason}{" · "}
      {shared.drawingAvailable && <><a className="text-link" href={workingDrawingHref(row.id,shared.mixId,origin,shared.layoutRevision)}>Open parcel drawing</a>{" · "}</>}
      <a className="text-link" href={caseUrl}>Shared cost assumptions</a></p>}
    {!shared && fit?.groundFit && <p className="shortlist-open-review">Site-wide stall evidence · <a className="text-link" href={reviewedSpaceHref(row.id, origin)}>{fit.value}</a> · {fit.basis}</p>}
    <PhotoFitChecks checks={row.chargingSpace?.photoChecks}/>
    {review.shortlistConcern && <p className="shortlist-open-review"><b>Conditional shortlist</b> · {previewAtWord(review.shortlistConcern,150).preview}
      {recordUrl && <> · <a className="text-link" href={reviewLink("/",{site:row.id,city:row.city,funnel:"pipeline",panel:"discussion",sheet:"full"},origin)}>Review concern</a></>}
    </p>}
    <details className="disclosure shortlist-detail"><summary className="disclosure">Site details</summary>
    <BrowserReviewLink site={row.id} review={row.chargingSpace?.browserReview}/>
    {row.financeVisible && priced && <p className="shortlist-open-review">{pricedCaseLabel(priced)}</p>}
      <p>{offeredTransaction(option, option.route === review.primary.route ? row.research?.scope : undefined)}
        {recordUrl && <> · <a className="text-link" href={recordUrl}>Open site record →</a></>}</p>
    {row.financeVisible && <p><a className="text-link" href={visitRecordHref(row,origin)}>Open site visit</a></p>}
    {row.financeVisible && <GroundFitPrices fit={fit} charging={charging}/>}
    {row.financeVisible && offer && <OfferComparison offer={offer} href={ledgerUrl}/>}
    <div className="visit-decision shortlist-visit" aria-label="Visit decision">
      <div className="shortlist-judgment"><div><small>Filed fieldwork guidance</small><h3>{plan?.decision ?? "Review the next check"}</h3>
        <p><b>Why visit?</b> {plan?.reason ?? option.rationale}</p></div>
        <div className="shortlist-owner"><small>Decision owner</small><span>{option.owner ?? "Unassigned"}{option.revisitOn && <> · Review <time dateTime={option.revisitOn}>{option.revisitOn}</time></>}</span>
        </div></div>
      {review.shortlistConcern && <p><b>{row.pendingDrop ? "Drop proposal awaiting approval." : "Open question."}</b> {review.shortlistConcern}</p>}
      {row.financeVisible && !offer && !shared && <dl className="shortlist-figures">
        <div><dt>Asking price</dt><dd>{row.asking || "Price needs confirmation"}</dd></div>
        <div><dt>{fit?.groundFit ? "Site-wide stall evidence" : "Charging spaces"}</dt><dd>{fit?.value || row.option || "Needs measurement"}{fit?.basis && <small>{fit.basis}</small>}</dd></div>
        <div><dt>Site cost per charge</dt><dd>{u ? <a className="text-link" href={caseUrl}>{amounts(u.price,2)} central</a> : layout ? <a className="text-link" href={caseUrl}>{amounts(layout.base.perCharge,2)} base</a> : charging
          ? <ChargingLink site={row.id} returnTo={origin}>{cost.value}</ChargingLink>
          : cost.value}<small>{u ? u.condition : layout ? layout.condition : cost.basis}</small></dd></div>
      </dl>}
      {row.financeVisible && !offer && <DiligenceLayout site={row.id} charging={charging}/>}
      <p className="shortlist-next"><b>Next check</b> {option.next}</p>
      {plan && <VisitActions plan={plan} charging={charging}/>}
    </div>
    {review.coverage && <SiteCoverageReview evidence={review.coverage} fitReview={charging?.fitReview}/>}
    <details className="disclosure shortlist-evidence"><summary className="disclosure">Site evidence and economics</summary>
      <p>{option.route} · {row.stage} · {row.id}</p>
      <Evidence option={option}/>
      {alternatives.map(other=><div key={other.route}><h4>{other.route} · {other.disposition}</h4><p>{other.next}</p><Evidence option={other}/></div>)}
      {!fit?.groundFit && <p>{row.geometry} · {row.option}</p>}
      {row.assessed && !fit?.groundFit && <a className="text-link" href={reviewLink("/space-review",{site:row.id,panel:"space-options"},origin)}>Review layout evidence{row.evidenceDate && " · "+row.evidenceDate}</a>}
      {row.quickLube && row.priority !== "Screen fleet service" && <p>Check retained lifts and fleet-service rights separately.</p>}
      {row.mirrorStage && row.stage !== row.mirrorStage && <p>Workbook stage · {row.mirrorStage}</p>}
      {row.financeVisible && !charging?.fitReview && <p>{row.readiness} · Workbook base savings {row.amount == null ? "unmodeled" : (100*row.amount).toFixed(1)+"%"}</p>}
      {charging && <><h4>{shared ? "Operating case" : "Charging case"} · {charging.name}</h4><p><b>{chargingActionLabel(charging.merit.action)}</b></p><p>{charging.merit.next}</p>
        {!shared && <p>{cost.value}{cost.amount != null && "/charge"} · {cost.basis}{!charging.stale && charging.merit.netValue != null && " · Standalone downside network value "+amounts(charging.merit.netValue)}</p>}
        {!charging.selected && <p>{filedScreenLabel(charging.screen)}</p>}<ChargingLink site={row.id} returnTo={origin}/></>}
      {row.research && <SelectionResearch row={row.research} fitReview={charging?.fitReview}/>}
    </details>
    </details>
  </article>;
}
