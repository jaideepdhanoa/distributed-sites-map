import { decisionEstimate } from "./headlineLayout";
import { initialCase, type Evidence, type Inputs, type Key } from "./model";
import { pipelineCost } from "./pipelineCost";
import type { LedgerBasis, LedgerInputs } from "./screenLedger";
import type { ChargingSummary } from "./summary";
import type { WorkingLayout } from "./workingLayout";
import type { DealProps } from "../types";

/** Source label for engineering defaults that reproduce the workbook ledger. */
export const calibrationSource = "Workbook calibration";
export const calibrationLabel = "Assumed (workbook calibration)";
/** Staffed hours in a year with 24-hour Moove coverage, as the workbook ledger assumes. */
const coveredHours = 365 * 24;
/** Fleet demand and available service sit above the calibrated stall turnover, so throughput
 * scales per stall as in the workbook until the stall count doubles. */
export const calibrationHeadroom = 2;

export type HeadlineFootprint = {
  model: "working" | "utility" | "workbook";
  ledger: LedgerBasis; stalls: number; mixId?: string; condition: string;
  upgrade: number; higherUpgrade: number; higherEstimated: boolean; headline: number;
};

/** The filed working layout's own ledger, used when a link names that layout. */
export function workingLayoutFootprint(working?: WorkingLayout): HeadlineFootprint | undefined {
  if (!working || working.status !== "priced" || !working.ledger || working.baseCost == null) return;
  return {model:"working", ledger:working.ledger, stalls:working.stalls, mixId:working.mixId, condition:working.condition,
    upgrade:working.baseUtility, higherUpgrade:working.higherUtility ?? working.baseUtility * 1.5,
    higherEstimated:working.higherUtility == null, headline:working.baseCost};
}

/** The ledger, footprint and utility allowance behind today's displayed site cost per charge. */
export function headlineFootprint(c?: ChargingSummary): HeadlineFootprint | undefined {
  if (!c) return;
  const cost = pipelineCost(c);
  if (cost.amount == null) return;
  const preferred = c.decisionLayouts?.preferred;
  if (preferred?.ledger && preferred.base != null && cost.amount === preferred.base) {
    const upgrade = preferred.ledger.inputs.upgrade;
    return {model:"working", ledger:preferred.ledger, stalls:preferred.stalls, mixId:preferred.id, condition:preferred.condition,
      upgrade, higherUpgrade:preferred.higherUtility ?? upgrade * 1.5,
      higherEstimated:preferred.higherEstimated, headline:preferred.base};
  }
  const working = workingLayoutFootprint(c.workingLayout);
  if (c.workingLayout) return working;
  const estimate = c.preliminary && "layouts" in c.preliminary ? c.preliminary : undefined;
  const u = c.utility;
  if (u && cost.amount === u.price) {
    const layout = estimate?.layouts[Number(u.key)];
    if (!layout) return;
    return {model:"utility", ledger:layout.ledger, stalls:layout.stalls, mixId:layout.mixId, condition:layout.condition,
      upgrade:u.central, higherUpgrade:u.high, higherEstimated:true, headline:u.price};
  }
  const decision = decisionEstimate(c.preliminary, c.decisionFootprint);
  const layout = decision && "layouts" in decision ? decision.layouts[0] : undefined;
  if (layout && cost.amount === layout.base.perCharge) {
    return {model:"workbook", ledger:layout.ledger, stalls:layout.stalls, mixId:layout.mixId, condition:layout.condition,
      upgrade:layout.ledger.inputs.upgrade, higherUpgrade:layout.ledger.inputs.upgrade * 1.5, higherEstimated:true, headline:layout.base.perCharge};
  }
}

/** Annual upkeep, insurance and charger maintenance at a stall count, as the ledger charges it. */
export function ledgerUpkeep(v: LedgerInputs, stalls: number) {
  return v.fixed + v.insurance + Math.ceil(stalls / v.ports) * v.perCharger;
}

/** Engineering inputs that make the detailed case complete the workbook volume per stall. */
export function calibratedThroughput(v: LedgerInputs, stalls: number, charger: number) {
  const perStall = v.benchmark / v.referenceYears / v.referenceStalls * v.volume / 100;
  const dwell = 60 * coveredHours / perStall;
  const perHour = stalls * perStall / coveredHours;
  const efficiency = 90;
  return {perStall, values:{uptime:100, dwell, charger, energy:charger * dwell / 60, efficiency, load:0,
    supply:calibrationHeadroom * stalls * charger / (efficiency / 100), demand:calibrationHeadroom * perHour}};
}

/** Start the detailed operating case on the same footprint, terms and costs as the headline ledger.
 * Every value is editable. Engineering inputs without site evidence are labeled as workbook calibration. */
export function calibratedCase(d: DealProps): Inputs | undefined {
  const head = headlineFootprint(d.charging);
  if (!head) return;
  const base = initialCase(d);
  const v = head.ledger.inputs, stalls = head.stalls, lease = head.ledger.terms === "lease";
  const cash = head.ledger.creditCash === false ? Math.min(v.cash, lease ? 0 : v.displaced) : v.cash;
  const throughput = calibratedThroughput(v, stalls, base.values.charger ?? 50);
  const date = head.ledger.date ?? "";
  const workbook: Evidence = {status:"assumed", source:"Workbook screening input", date:""};
  const filed: Evidence = {status:"assumed", source:(head.ledger.priceBasis || "Filed purchase scenario").slice(0,400), date,
    ...(head.ledger.source?.startsWith("https://") ? {url:head.ledger.source} : {})};
  const calibrated: Evidence = {status:"assumed", source:calibrationSource, date:""};
  const values: Inputs["values"] = {...base.values,
    stalls, days:365, weekdayHours:24, weekendHours:24, hostWeek:0, hostEnd:0, ownWeek:24, ownEnd:24, hostFee:0,
    posts:Math.ceil(stalls / v.perPost), wage:v.postCost / coveredHours,
    ask:lease ? null : v.price, rent:lease ? v.price : null, rate:v.rate, closing:v.closing, years:v.years, tax:v.tax,
    build:stalls * v.unitBuild, upgrade:head.upgrade, conversion:v.conversion, interruption:0,
    cash, loss:lease ? 0 : v.displaced, fixed:ledgerUpkeep(v, stalls),
    depot:head.ledger.proxy ?? base.values.depot, ...throughput.values};
  const evidence: Inputs["evidence"] = {...base.evidence};
  const source = (keys: Key[], e: Evidence) => { for (const key of keys) evidence[key] = e; };
  source(["posts","wage","rate","closing","years","tax","build","fixed","depot"], workbook);
  source(["ask","rent","conversion","cash","loss"], filed);
  evidence.upgrade = head.model === "utility" ? {status:"assumed", source:"Central utility planning estimate", date:""} : filed;
  evidence.stalls = {status:"assumed", source:head.condition.split(". ")[0].slice(0,400), date:""};
  source(["uptime","dwell","charger","energy","efficiency","load","supply","demand"], calibrated);
  if (lease) delete evidence.ask; else delete evidence.rent;
  return {...base, values, evidence, sourceValues:{}, mixId:head.mixId, layout:head.condition.split(". ")[0],
    terms:head.ledger.terms, comparator:"workbook", energyScope:"excluded"};
}

/** Costs that the workbook ledger scales with the stall count follow a stall trial unless edited. */
export function stallFollowers(values: Inputs["values"], previous: number | null, next: number | null, v?: LedgerInputs) {
  const updates: Partial<Record<Key, number>> = {};
  if (!v || previous == null || next == null || previous === next) return updates;
  const follow = (key: Key, before: number, after: number) => {
    if (values[key] != null && Math.abs(values[key]! - before) < 1e-6) updates[key] = after;
  };
  follow("build", previous * v.unitBuild, next * v.unitBuild);
  follow("posts", Math.ceil(previous / v.perPost), Math.ceil(next / v.perPost));
  follow("fixed", ledgerUpkeep(v, previous), ledgerUpkeep(v, next));
  return updates;
}

/** The higher utility allowance follows a changed base allowance in the same proportion. */
export function higherUtilityCase(head: HeadlineFootprint, upgrade: number | null) {
  const value = upgrade == null || upgrade === head.upgrade ? head.higherUpgrade
    : head.upgrade > 0 ? upgrade * head.higherUpgrade / head.upgrade : head.higherUpgrade;
  const label = head.model === "utility" ? "Higher planning estimate" : head.higherEstimated ? "+50% estimate" : "Filed allowance";
  return {upgrade:value, label};
}

/** A case on the headline footprint is priced like the headline, including a conditional fit. */
export function onHeadlineFootprint(draft: Inputs, head?: HeadlineFootprint) {
  return !!head && draft.mixId != null && draft.mixId === head.mixId && draft.terms === head.ledger.terms;
}
