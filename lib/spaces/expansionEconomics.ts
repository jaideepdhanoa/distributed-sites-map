import { screenLedger, type LedgerBasis } from "../charging/screenLedger";
import type { ChargingSummary } from "../charging/summary";
import { serviceAllowance } from "../charging/utility";
import { layoutGroundBasis } from "./groundFitDisplay";
import type { CombinationResult } from "./areaCombination";
import type { Assessment, Zone } from "./options";
import type { ParcelCase } from "./parcelLayout";

export type ExpansionEconomics = {
  status: "priced" | "withheld";
  base: number | null;
  high: number | null;
  requiredKw: number;
  referenceKw: number;
  baseUtility?: number;
  highUtility?: number | null;
  assumptions: string[];
  reason?: string;
  source?: string;
};

type Branch = Pick<import("./expansionReview").ExpansionBranch, "baseMix" | "baseStalls" | "stalls" | "changes">;
type Inputs = { charging?: ChargingSummary; branch: Branch; baseCase: ParcelCase; trial: CombinationResult; zones: Zone[]; assessment: Assessment };
type Basis = { ledger: LedgerBasis; source: string; filedBudget?: {base:number; high:number|null} };

function costBasis(charging: ChargingSummary, mix: string, stalls: number): Basis | undefined {
  const working = charging.workingLayout;
  if (working?.mixId === mix && working.stalls === stalls) {
    if (working.status !== "priced" || !working.drawingAvailable || !working.ledger) return;
    return {ledger:working.ledger, source:"Shared acquisition comparison",
      filedBudget:{base:working.baseUtility, high:working.higherUtility}};
  }
  const preliminary = charging.preliminary;
  if (!preliminary || !("layouts" in preliminary)) return;
  const exact = preliminary.layouts.filter(row => row.mixId === mix && row.stalls === stalls &&
    row.parcel && !row.ledger.hypothetical && layoutGroundBasis(row) !== "hold");
  // One footprint can have more than one purchase price or set of operating terms.
  if (exact.length !== 1) return;
  return {ledger:exact[0].ledger, source:exact[0].ledger.priceBasis};
}

/** Existing larger drawings keep their own commercial and operating case. */
export function priceExistingExpansion(charging: ChargingSummary | undefined, mix: string, stalls: number) {
  const pending = (reason: string) => ({base:null, high:null, reason, source:undefined as string | undefined});
  if (!charging) return pending("Financial access and a current charging ledger are needed.");
  if (charging.fitReview?.status === "insufficient" || charging.screenTenure?.rights === "unavailable")
    return pending("Resolve the recorded charging-rights or site-fit hold.");
  const exact = costBasis(charging, mix, stalls);
  if (!exact || exact.ledger.inputs.stalls !== stalls) return pending("File a current cost case for this exact drawing and offering.");
  if (exact.ledger.allocationNeeded?.length) return pending("Allocate conversion costs and displaced operating income to this drawing.");
  const allowance = serviceAllowance(stalls, charging.grid ?? {spare:null, frontage:null, nearby:null, conflict:false});
  const baseUtility = exact.filedBudget ? exact.filedBudget.base : allowance.central;
  const highUtility = exact.filedBudget ? exact.filedBudget.high : allowance.high;
  const base = screenLedger(exact.ledger, {upgrade:baseUtility}).perCharge;
  const high = highUtility === null ? null : screenLedger(exact.ledger, {upgrade:highUtility}).perCharge;
  if (base === null || !Number.isFinite(base) || (high !== null && !Number.isFinite(high)))
    return pending("Complete the cost and completed-charge inputs for this drawing.");
  return {base, high, baseUtility, highUtility, source:exact.source, reason:undefined as string | undefined,
    terms:exact.ledger.terms, price:exact.ledger.inputs.price, retainedCash:exact.ledger.inputs.cash,
    annualDisplaced:exact.ledger.inputs.displaced, conversion:exact.ledger.inputs.conversion};
}

/** Price a geometry-only sensitivity through the ordinary charging ledger and utility load bands.
 * The result is separate from the shared drawing and from any saved underwriting selection. */
export function priceExpansion({charging, branch, baseCase, trial, zones, assessment}: Inputs): ExpansionEconomics {
  const grid = charging?.grid ?? {spare:null, frontage:null, nearby:null, conflict:false};
  const initialService = serviceAllowance(branch.baseStalls, grid);
  const service = serviceAllowance(branch.stalls, grid);
  const loads = {requiredKw:service.peak, referenceKw:initialService.peak};
  const withheld = (reason: string): ExpansionEconomics => ({...loads, status:"withheld", base:null, high:null, assumptions:[], reason});
  if (!trial.valid || !trial.layout || trial.stalls !== branch.stalls || !Number.isInteger(trial.stalls) ||
      trial.stalls <= branch.baseStalls || !baseCase.mixId || baseCase.mixId !== branch.baseMix ||
      assessment.status !== "reviewed") return withheld("Redraw the expanded rows and their continuous drive aisles.");
  if (!charging) return withheld("Open an authorized current charging ledger for this property.");
  if (charging.fitReview?.status === "insufficient" || charging.screenTenure?.rights === "unavailable")
    return withheld("Resolve the recorded charging-rights or site-fit hold.");
  if (trial.layout.period && trial.layout.period !== "all-hours")
    return withheld("Model completed charges within the available operating hours.");
  const matched = trial.matchedCase?.mixId ? costBasis(charging, trial.matchedCase.mixId, trial.stalls) : undefined;
  const reference = costBasis(charging, branch.baseMix, branch.baseStalls);
  const basis = matched ?? reference;
  if (!basis) return withheld("File a current price and operating ledger for this exact starting drawing.");
  if (!matched) {
    const changedOperations = branch.changes.filter(c => !zones.some(z => z.label === c.area && (z.kind === "parking" || z.kind === "pad")));
    if (changedOperations.length) return withheld("Price the additional works and change in operating income for " +
      changedOperations.map(c => c.area).join(", ") + ".");
  }
  if (basis.ledger.allocationNeeded?.length) return withheld("Allocate conversion costs and displaced operating income to the chosen areas.");
  const dollars = (amount:number) => "$" + amount.toLocaleString("en-US", {maximumFractionDigits:0});
  const inputs = basis.ledger.inputs;
  const terms = basis.ledger.terms === "lease" ? dollars(inputs.price) + " monthly rent" : dollars(inputs.price) + " purchase";
  const assumptions = [terms + " on the " + basis.source + " terms. Equal utilization for every stall.",
    "Operating inputs: " + dollars(inputs.cash) + " cash per year, " + dollars(inputs.displaced) + " annual displacement and " + dollars(inputs.conversion) + " of conversion works.",
    "Power uses the managed planning profile; confirm service capacity, upgrade cost and delivery with the utility."];
  let baseUtility = service.central;
  let highUtility: number | null = service.high;
  const budget = basis.filedBudget;
  if (budget) {
    const basisLoad = matched ? service : initialService;
    const standardBase = budget.base === basisLoad.central;
    const standardHigh = budget.high === null || budget.high === basisLoad.high;
    if (!matched && (!standardBase || !standardHigh) && service.basis !== initialService.basis)
      return withheld("The larger load changes the service requirement. Obtain a revised allowance for the filed site's utility budget.");
    if (matched || service.basis === initialService.basis) {
      baseUtility = budget.base;
      highUtility = budget.high;
      if (!matched && (!standardBase || !standardHigh))
        assumptions.push("This sensitivity holds the filed utility allowance fixed. Ask the utility to price the increased load.");
    } else if (budget.high === null) {
      highUtility = null;
    }
  }
  if (!matched) assumptions.push("Assumes the changed parking or pad is available with the starting layout’s retained cash, conversion budget and displaced income. Verify those assumptions on site.");
  assumptions.push(service.basis + (initialService.basis !== service.basis ? " at the expanded load; the starting layout used " + initialService.basis + "." : "."));
  const base = screenLedger(basis.ledger, {stalls:trial.stalls, upgrade:baseUtility}).perCharge;
  const high = highUtility === null ? null : screenLedger(basis.ledger, {stalls:trial.stalls, upgrade:highUtility}).perCharge;
  if (base === null || !Number.isFinite(base) || (high !== null && !Number.isFinite(high)))
    return withheld("Complete the construction, staffing, maintenance and completed-charge inputs.");
  return {...loads, status:"priced", base, high, baseUtility, highUtility, assumptions, source:basis.source};
}
