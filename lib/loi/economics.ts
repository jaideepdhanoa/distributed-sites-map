// Dollar inputs. Percentages use percentage points (10 = 10%). Null means unknown.
export type Structure = "purchase" | "combined" | "leasehold" | "area-lease";
export type RentStep = {
  months: number;
  monthly: number | null; // monthly base. For area-lease, price supplies the first block.
  taxPct: number | null;
  extras: number | null; // monthly occupancy costs, excluding rent tax
  escalationPct: number | null; // annual increase, reset at start of each block
  renewal?: boolean;
};
export type CashBridge = {
  // Annual amounts. Start before ground rent, after normalization.
  beforeRent: number | null;
  lostSales: number | null;
  avoidedCosts: number | null;
  reserve: number | null;
  oversight: number | null;
};
export type Economics = {
  structure: Structure;
  price: number | null; // upfront price, or starting base monthly rent for area-lease
  rent?: RentStep[]; // required for leasehold, optional for area-lease (otherwise price = flat all-in rent)
  cash: number | CashBridge | null; // retained annual cash before rent, or bridge. Area lease must be 0.
  months: number | null;
  rate: number | null;
  closing: number | null;
  tax: number | null; // annual tax on infrastructure
  stalls: number | null;
  posts: number | null;
  postCost: number | null;
  fixed: number | null; // annual upkeep + insurance, excluding equipment
  ports: number | null;
  perCharger: number | null; // annual
  unitBuild: number | null;
  conversion: number | null;
  upgrade: number | null; // net customer-funded work
  sessionsPerStall: number | null;
  volume: number | null; // percent of plan
  benchmark: number | null; // $/charge
  extraPerCharge?: number | null; // incremental route or tariff cost on matching scope
};
export type Result = {
  sessions: number;
  annualCash: number; // after ground rent. Zero on charging-area lease.
  firstYearCash: number;
  monthlyEquivalent: number; // all-in occupancy cost
  monthlyLimit: number | null; // area lease only, flat all-in monthly limit
  renewalMonths: number;
  upfront: number;
  annualCost: number;
  cpc: number;
  priceLimit: number; // same units as price, signed
  upgradeLimit: number; // signed
  priceCut: number; // same units as price
  contribution: number; // net reduction in upfront utility/works spending in lieu of price cut
  headroom: number; // annual dollars
  passes: boolean;
};
export type Evaluation = { ok:true; result:Result } | { ok:false; missing:string[] };

type Check = (label:string, value:unknown, minimum?:number, maximum?:number, integer?:boolean) => number;

function retainedCash(x: Economics["cash"], check: Check) {
  if (!x || typeof x !== "object") return check("Annual cash before rent", x, -Infinity);
  return check("Normalized cash before rent", x.beforeRent, -Infinity)
    - check("Lost sales", x.lostSales) + check("Avoided costs", x.avoidedCosts)
    - check("Replacement reserve", x.reserve) - check("Oversight", x.oversight);
}

// Price and every individual scheduled payment are discounted over the same
// operating period. Later blocks reset to their stated amounts. They do not
// change when the initial rent is renegotiated.
function occupancy(x: Economics, price:number, months:number, rate:number, check:Check, missing:string[]) {
  const area = x.structure === "area-lease";
  const none = {monthly:0, first:0, perDollar:0, renewalMonths:0};
  if (!area && x.structure !== "leasehold") {
    if (x.rent?.length) missing.push("Remove rent from the ownership case");
    return none;
  }
  if (area && x.rent === undefined) return {...none, monthly:price, perDollar:1};
  if (!Array.isArray(x.rent) || !x.rent.length) {
    missing.push("Rent schedule");
    return none;
  }
  let count = 0, weight = 0, pv = 0, first = 0, slope = 0, renewalMonths = 0;
  for (const [index, step] of x.rent.entries()) {
    const name = "Rent block " + (index + 1) + " ";
    const variable = area && index === 0;
    const base = variable ? price : check(name + "monthly amount", step?.monthly);
    const duration = check(name + "months", step?.months, 1, 1200, true);
    const escalation = check(name + "escalation (%)", step?.escalationPct, -100, 100) / 100;
    const tax = check(name + "tax (%)", step?.taxPct, 0, 100) / 100;
    const extras = check(name + "monthly extras", step?.extras);
    for (let i = 0; i < duration && count < months; i++) {
      count++;
      const discount = (1 + rate) ** (-count / 12);
      const multiplier = (1 + escalation) ** Math.floor(i / 12) * (1 + tax);
      const payment = base * multiplier + extras;
      weight += discount;
      pv += payment * discount;
      if (variable) slope += multiplier * discount;
      if (count <= 12) first += payment;
      if (step.renewal) renewalMonths++;
    }
    if (count === months) break;
  }
  if (count < months) missing.push("Rent through the full term, including any renewals");
  if (!weight) return none;
  return {monthly:pv / weight, first:first * 12 / Math.min(12, months), perDollar:slope / weight, renewalMonths};
}

/**
 * Calculate one internally consistent combination of assumptions. A price
 * change, a net contribution toward works and a recurring rent change each
 * affect a different annual cost. Limits are uncapped, signed and unrounded.
 * No result confers authority or proves site control.
 */
export function evaluate(base: Economics, changes: Partial<Economics> = {}): Evaluation {
  const x = {...base, ...changes};
  const missing: string[] = [];
  const check: Check = (label, value, min = 0, max = Infinity, integer = false) => {
    if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max ||
        (integer && !Number.isSafeInteger(value))) {
      missing.push(label);
      return 0;
    }
    return value;
  };
  if (!["purchase", "combined", "leasehold", "area-lease"].includes(x.structure)) missing.push("Structure");
  const area = x.structure === "area-lease";
  const price = check(area ? "Starting monthly rent" : "Upfront price", x.price);
  const months = check("Operating months", x.months, 1, 1200, true);
  const rate = check("Discount rate (%)", x.rate, 0, 100) / 100;
  const closing = area ? 0 : check("Closing costs (%)", x.closing, 0, 100) / 100;
  const tax = check("Infrastructure tax (%)", x.tax, 0, 100) / 100;
  const rent = occupancy(x, price, months, rate, check, missing);
  const cash = retainedCash(x.cash, check);
  if (area && x.cash !== 0) missing.push("Confirm zero business exposure for the area lease");
  const stalls = check("Usable stalls", x.stalls, 1, Infinity, true);
  const posts = check("Staffed posts", x.posts, 0, Infinity, true);
  const staffing = posts * check("Annual cost per post", x.postCost);
  const ports = check("Stalls per charger", x.ports, 1, Infinity, true);
  const fixed = check("Fixed annual cost", x.fixed);
  const perCharger = check("Annual upkeep per charger", x.perCharger);
  const upgrade = check("Net utility work", x.upgrade);
  const works = check("Conversion", x.conversion) + stalls * check("Build per stall", x.unitBuild) + upgrade;
  const sessions = stalls * check("Sessions per stall", x.sessionsPerStall, Number.MIN_VALUE)
    * check("Volume (%)", x.volume, Number.MIN_VALUE) / 100;
  const benchmark = check("Depot cost per charge", x.benchmark, Number.MIN_VALUE);
  const extra = x.extraPerCharge === undefined ? 0 : check("Increment per charge", x.extraPerCharge, -Infinity);
  if (missing.length) return {ok:false, missing};

  const recovery = rate === 0 ? 12 / months : rate / -Math.expm1(-months / 12 * Math.log1p(rate));
  const worksFactor = recovery + tax;
  const priceFactor = area ? 12 * rent.perDollar : (1 + closing) * recovery;
  const acquisition = area ? 0 : price * (1 + closing);
  const annualCash = area ? 0 : cash - 12 * rent.monthly;
  const firstYearCash = area ? 0 : cash - rent.first;
  const annualCost = acquisition * recovery + works * worksFactor
    + staffing + fixed + Math.ceil(stalls / ports) * perCharger + sessions * extra
    + (area ? 12 * rent.monthly : -annualCash);
  const budget = benchmark * sessions;
  const difference = budget - annualCost;
  // Never turn an exactly affordable zero price into "fails even at zero"
  // because annualization and its inverse differ by a few floating-point bits.
  const epsilon = 16 * Number.EPSILON * Math.max(budget, Math.abs(annualCost));
  const headroom = Math.abs(difference) <= epsilon ? 0 : difference;
  function ceiling(amount:number, factor:number) {
    return Math.abs(amount * factor + headroom) <= epsilon ? 0 : amount + headroom / factor;
  }
  const priceLimit = ceiling(price, priceFactor);
  const upgradeLimit = ceiling(upgrade, worksFactor);
  const result: Result = {
    sessions, annualCash, firstYearCash, monthlyEquivalent:rent.monthly, renewalMonths:rent.renewalMonths,
    upfront:acquisition + works, annualCost, cpc:annualCost / sessions, headroom,
    priceLimit, upgradeLimit, monthlyLimit:area ? ceiling(rent.monthly, 12) : null,
    priceCut:Math.max(0, price - priceLimit), contribution:Math.max(0, upgrade - upgradeLimit),
    passes:headroom >= 0,
  };
  if (Object.values(result).some(value => typeof value === "number" && !Number.isFinite(value))) {
    return {ok:false, missing:["Check magnitudes, term and session volume"]};
  }
  return {ok:true, result};
}

/** Translate an all-in lease budget to starting base rent holding fixed resets constant. */
export function startingPrice(base:Economics, value:number):number|null {
  if(base.structure!=="area-lease" || !base.rent?.length)return value;
  const zero=evaluate(base,{price:0}),step=evaluate(base,{price:1000});
  if(!zero.ok || !step.ok)return null;
  const floor=zero.result.monthlyEquivalent, delta=step.result.monthlyEquivalent-floor;
  return value>=floor && delta>0 ? (value-floor)*1000/delta:null;
}
