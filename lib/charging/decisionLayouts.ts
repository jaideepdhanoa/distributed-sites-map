import type { LedgerBasis } from "./screenLedger";
import type { WorkingLayout } from "./workingLayout";
import type { VisitAnalysis } from "../spaces/visitAnalysis";

export type DecisionLayoutRole = "preferred" | "fallback" | "saved";

export type DecisionLayoutCase = {
  role: DecisionLayoutRole;
  id: string;
  title: string;
  stalls: number;
  base: number | null;
  high: number | null;
  higherEstimated: boolean;
  higherUtility: number | null;
  condition: string;
  ledger?: LedgerBasis;
};

export type DecisionLayouts = {
  preferred?: DecisionLayoutCase;
  fallback?: DecisionLayoutCase;
  saved?: DecisionLayoutCase;
};

function savedCase(working?: WorkingLayout): DecisionLayoutCase | undefined {
  if (!working) return;
  return {
    role: "saved",
    id: working.mixId,
    title: "Saved working layout",
    stalls: working.stalls,
    base: working.status === "priced" ? working.baseCost : null,
    high: working.status === "priced" ? working.higherCost : null,
    higherEstimated: working.higherEstimated,
    higherUtility: working.higherUtility ?? (working.baseUtility != null ? working.baseUtility * 1.5 : null),
    condition: working.status === "priced" ? working.condition : working.reason,
    ledger: working.ledger,
  };
}

function fromTest(
  role: "preferred" | "fallback",
  test: { id: string; stalls: number; base: number; high: number } | undefined,
  analysis: VisitAnalysis,
): DecisionLayoutCase | undefined {
  if (!test) return;
  const item = analysis.cases.find(row => row.id === test.id);
  if (!item) return;
  return {
    role,
    id: item.id,
    title: item.title,
    stalls: test.stalls,
    base: test.base,
    high: test.high,
    higherEstimated: item.high == null,
    higherUtility: item.high ?? (item.ledger ? item.ledger.inputs.upgrade * 1.5 : null),
    condition: item.test,
    ledger: item.ledger,
  };
}

/** Preferred field-test layout wins the headline. The saved working pair stays labeled beside it. */
export function decisionLayoutsFrom(analysis: VisitAnalysis | undefined, working?: WorkingLayout): DecisionLayouts | undefined {
  const saved = savedCase(working);
  const preferred = analysis ? fromTest("preferred", analysis.fieldTest?.first, analysis) : undefined;
  const fallback = analysis ? fromTest("fallback", analysis.fieldTest?.smaller, analysis) : undefined;
  if (!preferred && !fallback && !saved) return;
  return { preferred, fallback, saved };
}

export function headlineDecision(layouts?: DecisionLayouts) {
  return layouts?.preferred?.base != null ? layouts.preferred : undefined;
}

export function decisionLayoutRows(layouts?: DecisionLayouts) {
  return [layouts?.preferred, layouts?.fallback, layouts?.saved].filter((row): row is DecisionLayoutCase => Boolean(row));
}
