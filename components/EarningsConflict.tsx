"use client";

import { cashTile } from "@/lib/keyNumbers";
import { earningsConflictNote } from "@/lib/decisionCopy";
import { isEmptyPhrase, normalizeMoneyText, plainDollars } from "@/lib/displayMoney";
import type { DealProps } from "@/lib/types";
import type { PnlTiles } from "./FinancialsEntry";

export default function EarningsConflict({ deal, tiles, pending = false }: { deal: DealProps; tiles?: PnlTiles | null; pending?: boolean }) {
  if (pending) return null;
  const cash = cashTile(deal);
  const stated = !cash.hidden && deal.stated_cash_flow_display ? normalizeMoneyText(deal.stated_cash_flow_display) : !cash.hidden && deal.stated_cash_flow != null ? normalizeMoneyText(cash.value) : "";
  const statementCash = tiles?.cash.text || deal.statementCash?.text || "";
  const purchaseCash = deal.purchase?.inputs?.cash != null ? plainDollars(deal.purchase.inputs.cash) : "";
  const retainedCash = deal.charging?.workingLayout?.retainedCash != null ? plainDollars(deal.charging.workingLayout.retainedCash) : "";
  const note = earningsConflictNote([
    { label: "Pipeline", value: stated && !isEmptyPhrase(stated) ? stated : "" },
    { label: "statement", value: statementCash && !isEmptyPhrase(statementCash) ? statementCash : "" },
    { label: "purchase notes", value: purchaseCash },
    { label: "cost notes", value: retainedCash && retainedCash !== purchaseCash ? retainedCash : "" },
  ]);
  if (!note) return null;
  return <p className="layer-meta" data-testid="earnings-conflict">{note}</p>;
}
