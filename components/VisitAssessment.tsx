import { explanationUrl } from "@/lib/charging/evidence";
import { amounts } from "@/lib/charging/model";
import { currentUtilityRates } from "@/lib/charging/utility";
import { pipelineCost, pricedCaseContext, pricedCaseLabel } from "@/lib/charging/pipelineCost";
import { reviewLink } from "@/lib/reviewNavigation";
import type { SelectionRow } from "@/lib/selection/screen";
import type { VisitRecommendation } from "@/lib/selection/visitRecommendations";
import { savedVisitCase, visitAreaEvidence, visitLayoutSummary } from "@/lib/selection/visitShortlist";
import { workingDrawingHref } from "@/lib/spaces/reviewLink";
import "./site-visit.css";

export const visitLabels={recommended:"Recommended","evidence-needed":"Evidence needed",hold:"On hold"} as const;
const supportLabels={supported:"Supported",conditional:"Conditional",drawn:"Aerial drawing"} as const;
const money=(value:number|null|undefined, digits=0)=>value==null ? "Unmodeled" : amounts(value,digits);
const ceiling=(value:number|null|undefined)=>value==null ? "Unmodeled" : value<0 ? "No feasible purchase price" : money(value);

function NativeLayouts({recommendation:r,origin,utility}:{recommendation:VisitRecommendation;origin:string;utility:boolean}) {
  return <details className="disclosure visit-cases"><summary className="disclosure">Layouts and cost assumptions ({r.alternatives.length})</summary>
    {!r.alternatives.length && <p>No eligible drawn layout has a current case.</p>}
    {r.alternatives.map(option=><section key={option.key}>
      <h4>{option.stalls} {option.stalls===1?"stall":"stalls"} · {supportLabels[option.support]}</h4><p>{option.condition}</p>
      {option.areas.length>0 && <p><b>Operating areas</b> · {option.areas.join(" · ")}</p>}
      {option.checks.length>0 && <p><b>Layout checks</b> · {option.checks.join(" · ")}</p>}
      <dl className="visit-metrics">
        <div><dt>Supported stalls</dt><dd>{option.supportedStalls ?? "Unverified"}</dd></div>
        <div><dt>Additional conditional stalls</dt><dd>{option.conditionalStalls ?? "Unverified"}</dd></div>
        <div><dt>Modeled price</dt><dd>{money(option.price)}{option.terms && " · "+option.terms}</dd></div>
        <div><dt>Base utility allowance</dt><dd>{money(option.baseUtility)}</dd></div>
        <div><dt>Higher utility allowance</dt><dd>{money(option.highUtility)}</dd></div>
        <div><dt>Base cost per charge</dt><dd>{money(option.baseCost,2)}</dd></div>
        <div><dt>Higher-utility cost per charge</dt><dd>{money(option.highCost,2)}</dd></div>
        <div><dt>Depot benchmark per charge</dt><dd>{money(option.benchmark,2)}</dd></div>
        <div><dt>Price ceiling · base / higher utility</dt><dd>{ceiling(option.basePriceCeiling)} / {ceiling(option.highPriceCeiling)}</dd></div>
        {option.offerPrice!=null && <div><dt>Modeled offer</dt><dd>{money(option.offerPrice)}{option.offerTier && " · "+option.offerTier}</dd></div>}
        <div><dt>Net annual operating cash credited in cost per charge</dt><dd>{money(option.netCashCredit)}</dd></div>
        <div><dt>Annual operating cash before displacement</dt><dd>{money(option.retainedCash)}</dd></div>
        <div><dt>Annual displaced income</dt><dd>{money(option.displacedIncome)}</dd></div>
        <div><dt>Conversion works</dt><dd>{money(option.conversionCost)}</dd></div>
      </dl>
      {option.priceBasis && <p><b>Price basis</b> · {option.priceBasis}{option.priceDate && " · "+option.priceDate}</p>}
      {option.sourceUrl && /^https?:\/\//i.test(option.sourceUrl) && <p><a className="text-link" target="_blank" rel="noreferrer" href={option.sourceUrl}>Open price evidence ↗</a></p>}
      {option.cashBasis && <p><b>Operating cash basis</b> · {option.cashBasis}</p>}
      {option.utilityBasis && <p><b>Utility basis</b> · {option.utilityBasis}</p>}
      {option.validation && <p><b>To validate</b> · {option.validation}</p>}
      {option.screenIndex!=null && r.sourceRevision && <p><a className="text-link" href={explanationUrl(r.siteId,undefined,origin)+"&"+new URLSearchParams({
        basis:utility ? "utility" : "screen",layout:option.footprintId,visitRow:String(option.screenIndex),visitSource:r.sourceRevision,
        ...(utility ? {utilityRates:currentUtilityRates.version} : {}),
      })}>Inspect this layout in the cost model</a></p>}
    </section>)}
    <a className="text-link" href={explanationUrl(r.siteId,undefined,origin)+"#cost"}>Open site cost model</a>
    <small className="visit-revisions">{r.layoutRevision && <span>Layout revision · {r.layoutRevision}</span>}
      {r.sourceRevision && <span>Cost input revision · {r.sourceRevision}</span>}</small>
  </details>;
}

export function VisitAssessment({row,recommendation:r,origin,showNextCheck=true}:{row:SelectionRow;recommendation:VisitRecommendation;origin:string;showNextCheck?:boolean}) {
  const cost=pipelineCost(row.charging),siteCase=pricedCaseContext(row.charging);
  const {lead,maximum,checks}=visitLayoutSummary({row,recommendation:r});
  const area=visitAreaEvidence(row.visitFacts);
  const shared=row.financeVisible ? row.charging?.workingLayout : undefined;
  return <>
    {r.reasons.length>0 && <div className="visit-rationale"><h3>Why this site</h3><ul>{r.reasons.map(reason=><li key={reason}>{reason}</li>)}</ul></div>}
    {showNextCheck && <p><b>Next check</b> · {r.nextCheck}</p>}
    {row.review?.visitPlan?.fieldwork && row.review.visitPlan.fieldwork!==r.nextCheck && <p><b>On site</b> · {row.review.visitPlan.fieldwork}</p>}
    <dl className="visit-metrics">
      <div><dt>Service-area measurement</dt><dd>{area.method} · {area.description}{area.polygon && " · "+area.polygon}</dd>
        {area.frame && <small>Layout reviewed {area.frame.reviewedOn} · County match {area.frame.countyCheckedOn}
          {area.frame.countySource && /^https:\/\//i.test(area.frame.countySource) && <> · <a className="text-link" target="_blank" rel="noreferrer" href={area.frame.countySource}>County evidence ↗</a></>}
          {area.frame.layoutSource && /^https:\/\//i.test(area.frame.layoutSource) && <> · <a className="text-link" target="_blank" rel="noreferrer" href={area.frame.layoutSource}>Reviewed layout ↗</a></>}</small>}</div>
      <div><dt>Acquisition disposition</dt><dd>{row.review?.primary.disposition || "Unreviewed"}</dd></div>
      <div><dt>Ask on file</dt><dd>{row.asking || "Unverified"}</dd></div>
      <div><dt>Decision owner</dt><dd>{row.review?.primary.owner || "Unassigned"}</dd></div>
      <div><dt>Broker contact</dt><dd>{row.visitContact || "Unconfirmed"}</dd></div></dl>
    <section><h3>Charging economics</h3>
      {shared && <div><b>Shared acquisition layout</b> · {shared.stalls} {shared.drawingAvailable ? "drawn" : "filed"} stalls
        {shared.status==="priced" ? <> · {shared.support} fit · Base {shared.baseCost == null ? money(null,2) : <a className="text-link" href={explanationUrl(row.id,undefined,origin)+"#cost"}>{money(shared.baseCost,2)}</a>} / charge · Higher {money(shared.higherCost,2)} / charge{shared.higherEstimated && " (+50% utility estimate)"}</> : " · "+shared.reason}
        <p>{shared.drawingAvailable && <><a className="text-link" href={workingDrawingHref(row.id,shared.mixId,origin)}>Open shared drawing</a>{" · "}</>}
          <a className="text-link" href={explanationUrl(row.id,undefined,origin)+"#cost"}>Shared purchase assumptions</a></p>
      </div>}
      {lead && <p><b>{lead===maximum ? "Recommended visit layout · largest measured" : "Recommended visit layout"}</b> · {lead.stalls} {lead.stalls===1?"stall":"stalls"} · {supportLabels[lead.support]}
        {" · Base "+money(lead.baseCost,2)+" / charge · Higher utility "+money(lead.highCost,2)+" / charge"}</p>}
      {lead && <p><b>Net annual operating cash credited</b> · {money(lead.netCashCredit)}{lead.cashBasis && " · "+lead.cashBasis}</p>}
      {maximum && <div>
        {maximum!==lead && <p><b>Largest measured layout</b> · {maximum.stalls} {maximum.stalls===1?"stall":"stalls"} · {supportLabels[maximum.support]}
          {" · Base "+money(maximum.baseCost,2)+" / charge · Higher utility "+money(maximum.highCost,2)+" / charge"}</p>}
        <p>{maximum.condition}{maximum.price!=null && " · "+money(maximum.price)+(maximum.terms ? " "+maximum.terms : "")}
          {maximum.priceBasis && " · "+maximum.priceBasis}</p>
        {checks.length>0 && <p><b>Layout checks</b> · {checks.join(" · ")}</p>}</div>}
      {!shared && <p><b>Site-wide charging estimate</b> · {cost.amount!=null ? <a className="text-link" href={explanationUrl(row.id,undefined,origin)+"#cost"}>{cost.value+" / charge"}</a> : cost.value}{cost.basis && " · "+cost.basis}{siteCase && " · "+pricedCaseLabel(siteCase)}</p>}
      <p><b>Saved charging case</b> · {savedVisitCase(row.charging)}{row.charging?.selected && <> · <a className="text-link" href={explanationUrl(row.id,row.charging.selected,origin)}>Open saved revision</a></>}</p>
      <NativeLayouts recommendation={r} origin={origin} utility={Boolean(row.charging?.grid)}/>
    </section>
    <div className="visit-evidence"><a className="text-link" href={reviewLink("/space-review",{site:row.id,panel:"space-options"},origin)}>Inspect site layout and ground evidence{row.evidenceDate && " · "+row.evidenceDate}</a></div>
  </>;
}
