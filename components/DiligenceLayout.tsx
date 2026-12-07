import { decisionEstimate } from "@/lib/charging/headlineLayout";
import { diligenceLayout } from "@/lib/charging/diligenceLayout";
import type { ChargingSummary } from "@/lib/charging/summary";
import { amounts } from "@/lib/charging/model";
import { costRange, counted } from "@/lib/charging/pipelineCost";

export function DiligenceLayout({site,charging}:{site:string;charging?:ChargingSummary}) {
  if (charging?.workingLayout) return null;
  if(charging?.utility){
    const u=charging.utility;
    if (u.groundBasis === "conditional") return <p className="layer-meta">The {u.stalls}-stall price depends on the field check. {" "}
      <a className="text-link" href={"/charging?"+new URLSearchParams({site,view:"explain",basis:"utility"})}>Compare layouts</a></p>;
    return <p className="layer-meta">{u.qualifying} {u.qualifying === 1 ? "drawn stall meets" : "drawn stalls meet"} depot cost at the central utility estimate. {" "}
      <a className="text-link" href={"/charging?"+new URLSearchParams({site,view:"explain",basis:"utility"})}>Compare layouts</a></p>;
  }
  if (charging?.fitReview) return null;
  const layout=diligenceLayout(decisionEstimate(charging?.preliminary,charging?.decisionFootprint));
  if(!layout) return null;
  const query=new URLSearchParams({site,view:"explain",basis:"screen"});
  if(layout.mixId) query.set("layout",layout.mixId);
  return <p className="layer-meta"><b>Meets depot parity at base</b> · {counted(layout.stalls, "stall", "stalls")} · {layout.condition.split(". ")[0]} · {" "}
    <a className="text-link" href={"/charging?"+query}>{costRange(layout)} per charge</a>
    {" · "+amounts((layout.ledger.proxy!-layout.base.perCharge)*layout.base.sessions)+" annual headroom at base utility cost"}
    {layout.rights?.pending ? " · Validate use and access for "+counted(layout.rights.pending, "stall", "stalls") : ""}</p>;
}
