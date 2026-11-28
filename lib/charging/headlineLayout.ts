import type { PreliminaryCost } from "./preliminary";

export function headlineLayout(estimate?: PreliminaryCost, utilityKey?: string) {
  if (!estimate || !("layouts" in estimate)) return undefined;
  return estimate.layouts[Number(utilityKey ?? 0)] ?? estimate.layouts[0];
}
