/** Labels a shared-layout higher cost so a reader can tell a filed allowance from the +50% estimate. */
export const higherCostBasis = (working: {higherCost: number | null; higherEstimated: boolean} | undefined) =>
  !working || working.higherCost == null || !Number.isFinite(working.higherCost) ? null : working.higherEstimated ? "+50% estimate" : "Filed";
