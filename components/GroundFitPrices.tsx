import { amounts } from "@/lib/charging/model";
import type { ChargingSummary } from "@/lib/charging/summary";
import type { PipelineFit } from "@/lib/spaces/pipelineFit";

/** The two prices can rely on different operating areas. Keep each beside its own count. */
export function GroundFitPrices({fit, charging}:{fit?:PipelineFit; charging?:ChargingSummary}) {
  const review = fit?.groundFit;
  if (!review || review.status === "hold" || charging?.workingLayout) return null;
  const prices = charging?.groundPrices;
  const figures = [
    {label:"Supported", count:review.low, price:prices?.supported},
    ...(review.high > review.low ? [{label:"Conditional", count:review.high, price:prices?.conditional}] : []),
  ].filter(row=>row.count > 0);
  if (!figures.length) return null;
  return <div className="ground-fit-prices" role="group" aria-label="Cost per charge by space evidence">
    {figures.map(({label,count,price})=><div key={label}>
      <b>{label} · {count} {count === 1 ? "stall" : "stalls"}</b>{" "}
      {price ? <span title={price.condition}>{amounts(price.central,2)}/charge · {amounts(price.higher,2)} at higher utility</span>
        : <span>Awaiting a priced layout</span>}
    </div>)}
  </div>;
}
