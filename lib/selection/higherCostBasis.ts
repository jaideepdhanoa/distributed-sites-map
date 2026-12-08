/** Labels a shared-layout higher cost so a reader can tell a filed allowance from the +50% estimate. */
export const higherCostBasis = (working: {higherCost: number | null; higherEstimated: boolean} | undefined) =>
  !working || working.higherCost == null || !Number.isFinite(working.higherCost) ? null : working.higherEstimated ? "+50% estimate" : "Filed";

/** CSV cell for the basis column. The label is a fixed constant that starts with "+", which the
 * shared CSV escaper would prefix with an apostrophe, so it is quoted without that prefix. */
export function higherCostBasisCell(value: string | number | null, csvCell: (v: string | number | null) => string) {
  return value === "+50% estimate" ? '"+50% estimate"' : csvCell(value);
}
