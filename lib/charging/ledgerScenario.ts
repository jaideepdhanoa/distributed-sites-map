import {higherUtilityCase,type HeadlineFootprint} from "./calibration";
import {fields,keys,type Inputs,type Key} from "./model";
import {validChange,type Changes,type LedgerBasis,type LedgerKey} from "./screenLedger";

/** Staffed hours in a year with 24-hour coverage, as the workbook ledger assumes. */
const covered = 365 * 24;
/** Keys the ledger reads from an earlier detailed-case scenario. */
const mapped = new Set<Key>(["stalls","ask","rent","rate","closing","years","tax","build","upgrade","conversion","cash","loss","posts","wage","fixed","dwell"]);

/** The ledger behind the displayed cost per charge, at the utility allowance that priced it. */
export function headlineLedger(head: HeadlineFootprint): LedgerBasis {
  const {ledger} = head;
  return ledger.inputs.upgrade === head.upgrade ? ledger : {...ledger, inputs:{...ledger.inputs, upgrade:head.upgrade}};
}

/** The higher utility allowance the ledger tests, and its label: filed, +50% estimate or planning estimate. */
export function ledgerHigher(head: HeadlineFootprint) {
  return {
    higherUtility: head.model === "utility" || !head.higherEstimated ? head.higherUpgrade : undefined,
    label: higherUtilityCase(head, null).label,
  };
}

const differs = (a: number | null | undefined, b: number | null | undefined) =>
  a != null && b != null && Math.abs(a - b) > 1e-9 * Math.max(1, Math.abs(b));

/** Reopen a saved detailed-case scenario on the ledger: each input it can express becomes a change to the
 * ledger's own inputs. Inputs the ledger does not have are named so the reader knows they were not applied. */
export function scenarioChanges(head: HeadlineFootprint, saved: Inputs, seed?: Inputs): {changes: Changes; notApplied: string[]; layoutChanged: boolean} {
  const ledger = headlineLedger(head), v = ledger.inputs, lease = ledger.terms === "lease", x = saved.values;
  const changes: Changes = {};
  const set = (key: LedgerKey, n: number | null | undefined, base = v[key]) => {
    if (n != null && Number.isFinite(n) && validChange(key, n) && differs(n, base)) changes[key] = n;
  };
  const stalls = x.stalls != null && validChange("stalls", x.stalls) ? x.stalls : v.stalls;
  set("stalls", x.stalls);
  set("price", lease ? x.rent : x.ask);
  for (const key of ["rate", "closing", "years", "tax"] as const) set(key, x[key]);
  set("unitBuild", stalls > 0 && x.build != null ? x.build / stalls : null);
  set("upgrade", x.upgrade);
  set("conversion", x.conversion);
  const baseCash = ledger.creditCash === false ? Math.min(v.cash, lease ? 0 : v.displaced) : v.cash;
  set("cash", x.cash, baseCash);
  if (!lease) set("displaced", x.loss);
  set("postCost", x.wage != null ? x.wage * covered : null);
  const skipped: string[] = [];
  if (x.posts != null && x.posts >= 0 && stalls > 0) {
    const perPost = changes.perPost ?? v.perPost;
    if (Math.ceil(stalls / perPost) !== x.posts) {
      let found: number | undefined;
      for (let p = 1; p <= stalls && found == null; p++) if (Math.ceil(stalls / p) === x.posts) found = p;
      if (found != null) changes.perPost = found; else skipped.push(fields.posts.label);
    }
  }
  if (x.fixed != null) {
    const chargers = Math.ceil(stalls / (changes.ports ?? v.ports));
    set("fixed", Math.max(0, x.fixed - v.insurance - chargers * v.perCharger));
  }
  if (x.dwell != null && x.dwell > 0) {
    const perStall = v.benchmark / v.referenceYears / v.referenceStalls;
    // A longer stall visit lowers completed charges. A shorter one cannot exceed the calibrated volume.
    set("volume", Math.min(covered * 60 / x.dwell / perStall * 100, v.volume));
  }
  const notApplied = [...skipped];
  if (seed) for (const k of keys) if (!mapped.has(k) && differs(x[k], seed.values[k])) notApplied.push(fields[k].label);
  return {changes, notApplied, layoutChanged: (saved.mixId != null && saved.mixId !== head.mixId) || saved.terms !== head.ledger.terms};
}
