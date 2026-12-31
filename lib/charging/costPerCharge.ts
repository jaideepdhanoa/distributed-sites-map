/** Use cost and completed charges from the same period. Each model checks its own evidence. */
export function costPerCompletedCharge(netCost: number, completedCharges: number) {
  return netCost / completedCharges;
}

// Match the currency formatter on the site card, including decimal half cents.
// Use this only at the display or export boundary. Keep ranking at full precision.
const unitCost = new Intl.NumberFormat("en-US", {useGrouping:false,minimumFractionDigits:2,maximumFractionDigits:2});
export function publishedCost(value?:number|null) {
  return value!=null && Number.isFinite(value) ? unitCost.format(value) : null;
}

export function annualRecovery(rate: number, years: number) {
  return rate === 0 ? 1 / years : rate / (1 - Math.pow(1 + rate, -years));
}

/** Carry the utility upgrade at the layout's combined recovery and tax rate. */
export function annualCostWithUpgrade(beforeUtility: number, upgrade: number, annualFactor: number) {
  return beforeUtility + upgrade * annualFactor;
}
