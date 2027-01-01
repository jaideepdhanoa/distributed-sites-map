"use client";

import { amounts } from "@/lib/charging/model";
import { decisionLayoutRows, type DecisionLayouts } from "@/lib/charging/decisionLayouts";
import { displayedDepot, pipelineCost } from "@/lib/charging/pipelineCost";
import { acquisitionPrice, askingView } from "@/lib/selection/acquisitionPrice";
import { cashTile } from "@/lib/keyNumbers";
import { isEmptyPhrase, normalizeMoneyText, plainDollars } from "@/lib/displayMoney";
import type { DealProps, SiteProps } from "@/lib/types";
import type { PnlTiles } from "./FinancialsEntry";
import EmptyValue from "./EmptyValue";

const roleLabel = { preferred: "Preferred", fallback: "Fallback", saved: "Saved working layout" } as const;

export function LayoutCostTable({ layouts, depot }: { layouts?: DecisionLayouts; depot?: number | null }) {
  const rows = decisionLayoutRows(layouts);
  if (!rows.length) return null;
  return <table className="decision-cost-table" data-testid="layout-cost-table">
    <caption>Cost per charge by layout</caption>
    <thead>
      <tr><th>Layout</th><th>Stalls</th><th>Base</th><th>Higher utility</th><th>Vs depot</th></tr>
    </thead>
    <tbody>
      {rows.map(row => {
        const vs = row.base != null && depot != null ? (row.base < depot ? "Below" : "At or above") : "—";
        return <tr key={row.role + row.id}>
          <th scope="row">{roleLabel[row.role]} · {row.title}</th>
          <td>{row.stalls}</td>
          <td>{row.base == null ? "Unpriced" : amounts(row.base, 2)}</td>
          <td>{row.high == null ? "Unpriced" : amounts(row.high, 2) + (row.higherEstimated ? " (+50% estimate)" : "")}</td>
          <td>{vs}{depot != null ? " " + amounts(depot, 2) : ""}</td>
        </tr>;
      })}
    </tbody>
  </table>;
}

function moneyOrMissing(value: string, hint: string) {
  return isEmptyPhrase(value) ? <EmptyValue hint={hint} /> : value;
}

export default function DecisionSummary({ deal, site, signedIn, tiles, pending, contact }: {
  deal: DealProps;
  site?: SiteProps | null;
  signedIn: boolean;
  tiles: PnlTiles | null;
  pending: boolean;
  contact: { name: string; email: string; phone: string };
}) {
  const review = deal.opportunityReview?.primary;
  const cost = deal.charging ? pipelineCost(deal.charging) : { value: "", basis: "", amount: null };
  const depot = deal.charging ? displayedDepot(deal.charging).amount : null;
  const preferred = deal.charging?.decisionLayouts?.preferred;
  const fallback = deal.charging?.decisionLayouts?.fallback;
  const ask = askingView(deal);
  const askConflict = acquisitionPrice(deal).conflict;
  const cash = cashTile(deal);
  const statementCash = tiles?.cash.text || "";
  const stated = signedIn && !cash.hidden ? normalizeMoneyText(cash.value) : "";
  const earningsConflict = Boolean(stated && statementCash && !isEmptyPhrase(stated) && !isEmptyPhrase(statementCash) && stated.replace(/[^\d.-]/g, "") !== statementCash.replace(/[^\d.-]/g, ""));
  const knownAsk = !isEmptyPhrase(ask.amount) ? ask.amount : "";
  const why = preferred
    ? `${preferred.stalls}-stall ${preferred.title} is the layout to test first${preferred.base != null && depot != null ? `, at ${amounts(preferred.base, 2)} per charge against the ${amounts(depot, 2)} depot` : ""}.`
    : deal.charging?.workingLayout
      ? `${deal.charging.workingLayout.stalls}-stall saved working layout is the current priced case.`
      : "Review the layout, cost and remaining checks before deciding.";
  const risk = deal.chips?.find(chip => chip.family === "biggest_gap")?.label
    || deal.charging?.fitReview?.next
    || preferred?.condition
    || review?.next
    || "Confirm the remaining site checks.";
  const next = review?.next || deal.next_step || "";
  const owner = review?.owner || "Decision owner unassigned";
  const due = review?.revisitOn || "";
  const maps = deal.address ? "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(deal.address) : "";
  const phone = contact.phone || site?.phone?.trim() || "";

  return <section className="decision-summary" aria-label="Decision summary" data-testid="decision-summary">
    <p className="decision-why"><b>Why this site</b> {why}</p>
    <dl className="summary-strip">
      <div><dt>Preferred layout</dt><dd>{preferred ? preferred.stalls + " stalls · " + preferred.title : deal.charging?.workingLayout ? deal.charging.workingLayout.stalls + " stalls · saved working layout" : <EmptyValue hint="Needs a layout" />}</dd></div>
      <div><dt>Fallback</dt><dd>{fallback ? fallback.stalls + " stalls · " + fallback.title : "None filed"}</dd></div>
      <div><dt>Cost per charge</dt><dd>{!signedIn || cost.amount == null ? <EmptyValue hint="Needs a layout" /> : <>
        {amounts(cost.amount, 2)} base
        {preferred?.high != null ? " · " + amounts(preferred.high, 2) + " higher" : deal.charging?.workingLayout?.higherCost != null ? " · " + amounts(deal.charging.workingLayout.higherCost, 2) + " higher" : ""}
        {depot != null && <small>Depot benchmark {amounts(depot, 2)}</small>}
      </>}</dd></div>
      <div><dt>Top risk</dt><dd>{risk}</dd></div>
      <div className="decision-next"><dt>Next action</dt><dd>{next || <EmptyValue hint="Choose the next check" />}<small>{owner}{due ? " · due " + due : ""}</small></dd></div>
      <div><dt>Ask</dt><dd>{!signedIn ? <EmptyValue /> : moneyOrMissing(knownAsk, "Check the listing")}{askConflict && <small>{ask.detail}</small>}{ask.label && !askConflict && <small>{ask.label}</small>}</dd></div>
      <div><dt>Earnings</dt><dd>
        {pending && !stated && !statementCash ? "Checking statement…" : stated && !isEmptyPhrase(stated) ? stated : statementCash && !isEmptyPhrase(statementCash) ? <>{statementCash}<small>Statement · unverified against the pipeline figure</small></> : <EmptyValue hint="Ask for earnings" />}
        {earningsConflict && <small>Pipeline {stated} and statement {statementCash} disagree. Both stay on file with their sources.</small>}
        {deal.purchase?.inputs?.normalized != null && <small>Normalized {plainDollars(deal.purchase.inputs.normalized)}</small>}
      </dd></div>
      <div><dt>Contact</dt><dd className="contact-actions">
        {contact.name || phone || contact.email || "No contact on file"}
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
