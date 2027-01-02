"use client";

import { amounts } from "@/lib/charging/model";
import { decisionLayoutRows, headlineDecision, type DecisionLayouts } from "@/lib/charging/decisionLayouts";
import { displayedDepot, pipelineCost } from "@/lib/charging/pipelineCost";
import { acquisitionPrice, askingView } from "@/lib/selection/acquisitionPrice";
import { cashTile } from "@/lib/keyNumbers";
import { attractivenessLine, decisionNext, decisionRisk, depotComparison, earningsConflictNote, layoutLabel } from "@/lib/decisionCopy";
import { isEmptyPhrase, normalizeMoneyText, plainDollars } from "@/lib/displayMoney";
import type { DealProps, SiteProps } from "@/lib/types";
import type { PnlTiles } from "./FinancialsEntry";
import EmptyValue from "./EmptyValue";

const roleLabel = { preferred: "Preferred trial", fallback: "Fallback trial", saved: "Saved working layout" } as const;

function statementPeriod(period?: string, note?: string) {
  const filed = (period || "").trim();
  if (filed && !/^latest$/i.test(filed)) return filed;
  const found = (note || "").match(/[A-Z][a-z]{2}(?:–[A-Z][a-z]{2})?\s+\d{4}/);
  return found?.[0] || "";
}

export function LayoutCostTable({ layouts, depot }: { layouts?: DecisionLayouts; depot?: number | null }) {
  const rows = decisionLayoutRows(layouts);
  if (!rows.length) return null;
  return <div className="table-scroll"><table className="decision-cost-table" data-testid="layout-cost-table">
    <caption>Cost per charge by layout</caption>
    <thead>
      <tr><th>Layout</th><th>Stalls</th><th>Base</th><th>Higher utility</th><th>Vs depot</th></tr>
    </thead>
    <tbody>
      {rows.map(row => {
        const vs = depotComparison(row.base, row.high, row.ledger?.proxy ?? depot ?? null, (value) => amounts(value, 2));
        const title = row.role === "saved" ? roleLabel.saved : roleLabel[row.role] + " · " + layoutLabel(row.stalls, row.title);
        return <tr key={row.role + row.id}>
          <th scope="row">{title}</th>
          <td>{row.stalls}</td>
          <td>{row.base == null ? "Unpriced" : amounts(row.base, 2)}</td>
          <td>{row.high == null ? "Unpriced" : amounts(row.high, 2) + (row.higherEstimated ? " (+50% estimate)" : "")}</td>
          <td>{vs}</td>
        </tr>;
      })}
    </tbody>
  </table></div>;
}

function moneyOrMissing(value: string, hint: string) {
  return isEmptyPhrase(value) ? <EmptyValue hint={hint} /> : value;
}

export default function DecisionSummary({ deal, site, signedIn, tiles, pending, contact, contactPending = false, compact = false }: {
  deal: DealProps;
  site?: SiteProps | null;
  signedIn: boolean;
  tiles: PnlTiles | null;
  pending: boolean;
  contact: { name: string; email: string; phone: string };
  contactPending?: boolean;
  compact?: boolean;
}) {
  const review = deal.opportunityReview?.primary;
  const cost = deal.charging ? pipelineCost(deal.charging) : { value: "", basis: "", amount: null };
  const depot = deal.charging ? displayedDepot(deal.charging).amount : null;
  const preferred = headlineDecision(deal.charging?.decisionLayouts);
  const working = deal.charging?.workingLayout;
  const lead = preferred ?? working;
  const leadLabel = preferred ? roleLabel.preferred : working ? roleLabel.saved : "";
  const higher = preferred ? preferred.high : working?.higherCost;
  const estimated = preferred ? preferred.higherEstimated : working?.higherEstimated;
  const higherLabel = higher != null ? amounts(higher, 2) + " higher" + (estimated ? " (+50% estimate)" : "")
    : preferred || working ? "Higher unpriced" : "";
  const fallback = deal.charging?.decisionLayouts?.fallback;
  const ask = askingView(deal);
  const askConflict = acquisitionPrice(deal).conflict;
  const cash = cashTile(deal);
  const statementCash = tiles?.cash.text || deal.statementCash?.text || "";
  const stated = signedIn && !cash.hidden && deal.stated_cash_flow_display ? normalizeMoneyText(deal.stated_cash_flow_display) : signedIn && !cash.hidden && deal.stated_cash_flow != null ? normalizeMoneyText(cash.value) : "";
  const purchaseCash = deal.purchase?.inputs?.cash != null ? plainDollars(deal.purchase.inputs.cash) : "";
  const retainedCash = deal.charging?.workingLayout?.retainedCash != null ? plainDollars(deal.charging.workingLayout.retainedCash) : "";
  const earningsNote = pending ? "" : earningsConflictNote([
    { label: "Pipeline", value: stated },
    { label: "statement", value: statementCash },
    { label: "purchase notes", value: purchaseCash },
    { label: "cost notes", value: retainedCash },
  ]);
  const knownAsk = !isEmptyPhrase(ask.amount) && ask.amount !== "Current ask unknown" ? ask.amount : "";
  const why = attractivenessLine(review?.rationale, deal.decision_reason, (deal as DealProps & { summary_why?: string }).summary_why, site?.summary_why);
  const risk = decisionRisk(deal);
  const riskLine = risk || "No risk filed";
  const next = decisionNext(deal);
  const owner = review?.owner || "Decision owner unassigned";
  const due = review?.revisitOn || "";
  const maps = deal.address ? "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(deal.address) : "";
  const phone = contact.phone || site?.phone?.trim() || "";

  if (compact) {
    const price = cost.amount == null ? cost.value || "Layout needed" : amounts(cost.amount, 2) + " base";
    return <p className="decision-compact" data-testid="decision-summary">
      {[signedIn && leadLabel, signedIn && lead && lead.stalls + " stalls", signedIn && price,
        signedIn && cost.amount != null && higherLabel, next].filter(Boolean).join(" · ")}
    </p>;
  }

  return <section className="decision-summary" aria-label="Decision summary" data-testid="decision-summary">
    {why ? <p className="decision-why"><b>Why this site</b> {why}</p> : null}
    <dl className="summary-strip">
      <div><dt>{leadLabel || "Preferred layout"}</dt><dd>{preferred ? layoutLabel(preferred.stalls, preferred.title) : working ? working.stalls + " stalls" : <EmptyValue hint="Needs a layout" />}</dd></div>
      <div><dt>{fallback ? roleLabel.fallback : "Fallback"}</dt><dd>{fallback ? layoutLabel(fallback.stalls, fallback.title) : "None filed"}</dd></div>
      <div><dt>Cost per charge</dt><dd>{!signedIn || cost.amount == null ? <EmptyValue hint="Needs a layout" /> : <>
        {amounts(cost.amount, 2)} base
        {higherLabel && " · " + higherLabel}
        {depot != null && <small>Depot benchmark {amounts(depot, 2)}</small>}
      </>}</dd></div>
      <div className="decision-risk"><dt>Top risk</dt><dd className="decision-line">{riskLine}</dd></div>
      <div className="decision-next"><dt>Next action</dt><dd className="decision-line">{next && risk && next === risk ? "Same as top risk" : next || <EmptyValue hint="Choose the next check" />}<small>{owner}{due ? " · due " + due : ""}</small></dd></div>
      <div><dt>Ask</dt><dd>{!signedIn ? <EmptyValue /> : moneyOrMissing(knownAsk, "Check the listing")}{askConflict && <small>{ask.detail}</small>}{ask.label && !askConflict && <small>{ask.label}</small>}</dd></div>
      <div><dt>Earnings</dt><dd>
        {pending ? "Checking statement…" : stated && !isEmptyPhrase(stated) ? stated : statementCash && !isEmptyPhrase(statementCash) ? <>{statementCash}<small>{[statementPeriod(deal.statementCash?.period, tiles?.cash.note), "Statement", "unverified against the pipeline figure"].filter(Boolean).join(" · ")}</small></> : <EmptyValue hint="Ask for earnings" />}
        {earningsNote && <small>{earningsNote}</small>}
        {deal.purchase?.inputs?.normalized != null && <small>Normalized {plainDollars(deal.purchase.inputs.normalized)}</small>}
      </dd></div>
      <div><dt>Contact</dt><dd className="contact-actions">
        {contact.name || phone || contact.email || "No contact on file"}
        {!phone && !contact.email && (contactPending ? <small>Checking contact…</small> : <small>{contact.name ? "Broker contact · no phone or email on file" : "No phone or email on file"}</small>)}
        <span>
          {phone && <a className="paper-btn" href={"tel:" + phone}>Call</a>}
          {contact.email && <a className="paper-btn" href={"mailto:" + contact.email}>Email</a>}
          {maps && <a className="paper-btn" href={maps} target="_blank" rel="noopener noreferrer">Directions</a>}
        </span>
      </dd></div>
    </dl>
    {signedIn && <LayoutCostTable layouts={deal.charging?.decisionLayouts} depot={depot} />}
    {(deal.charging?.fitReview?.status === "unmeasured" || deal.chargingSpace?.count == null) &&
      <p className="layer-meta">Operating stall count is unknown. Drawn stalls are not the same as stalls with documented rights.</p>}
  </section>;
}
