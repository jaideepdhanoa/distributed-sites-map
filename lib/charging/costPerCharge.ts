/** Use cost and completed charges from the same period. Each model checks its own evidence. */
export function costPerCompletedCharge(netCost: number, completedCharges: number) {
  return netCost / completedCharges;
}

export function annualRecovery(rate: number, years: number) {
  return rate === 0 ? 1 / years : rate / (1 - Math.pow(1 + rate, -years));
}

/** Carry the utility upgrade at the layout's combined recovery and tax rate. */
export function annualCostWithUpgrade(beforeUtility: number, upgrade: number, annualFactor: number) {
  return beforeUtility + upgrade * annualFactor;
}
