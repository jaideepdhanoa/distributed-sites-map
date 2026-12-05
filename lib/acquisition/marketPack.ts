import type { CapacityReport, PlanningReference, RequirementRow } from "./capacity";
import { csvCell } from "./periodReport";
import type { AcquisitionDisposition, AcquisitionSourceSystem } from "./serverTypes";

export type PackSource = { system: AcquisitionSourceSystem; status: string | null; count: number };
export type PackFlow = { system: AcquisitionSourceSystem; firstBindings: number; revisions: number };
export type PackDecision = { siteId: string; name: string; decision: AcquisitionDisposition; version: number; at: string; owner: string | null; next: string | null };
export type MarketPack = {
  market: string; start: string; end: string; provisional: boolean;
  statuses: PackSource[]; flows: PackFlow[]; decisions: PackDecision[];
  unresolved: number; uncertified: number; conflictingMarket: number;
  pursuits: number; eligiblePursuits: number; withoutPursuit: number;
  requirements: Pick<RequirementRow,"use"|"unit"|"needBy"|"quantity"|"confirmed"|"gap"|"status">[];
  references: PlanningReference[];
};

export function marketCapacitySlice(report: CapacityReport, market: string) {
  const normal = (s: string) => s.trim().replace(/\s+/g," ").toLowerCase();
  const matches = (r: {market:string}) => normal(r.market) === normal(market);
  const pursuits = report.pursuits.filter(matches);
  return {
    pursuits: pursuits.length, eligiblePursuits: pursuits.filter(p => p.eligible).length,
    withoutPursuit: report.unassigned.filter(matches).length,
    requirements: report.requirements.filter(matches).map(({use,unit,needBy,quantity,confirmed,gap,status}) =>
      ({use,unit,needBy,quantity,confirmed,gap,status})),
    references: report.references.filter(matches),
  };
}

export function reconcilePlanningReference(r: Pick<PlanningReference,"reportedGrossDemand"|"reportedSupply"|"reportedGapSupplyMinusDemand">) {
  const difference = r.reportedSupply === null || r.reportedGrossDemand === null ? null : r.reportedSupply - r.reportedGrossDemand;
  const change = difference === null || r.reportedGapSupplyMinusDemand === null ? null : difference - r.reportedGapSupplyMinusDemand;
  return { difference, change, result: change === null ? "Insufficient source figures" : change === 0 ? "Matches printed gap" : "Differs from printed gap" };
}

export function marketPackCsv(p:MarketPack) {
  const rows: (string | number | null)[][] = [
    ["Market",p.market],["Period start (UTC)",p.start],["Evidence cutoff (UTC)",p.end],["Period",p.provisional?"Open day":"Closed"],
    [],["Lead source records at cutoff","Source-reported status","Records"],
    ...p.statuses.map(r=>[r.system,r.status ?? "No reported status",r.count]),
    [],["Platform binding events during period","First recorded bindings","Later revisions including reactivations"],...p.flows.map(r=>[r.system,r.firstBindings,r.revisions]),
    [],["Coverage exceptions at cutoff","Count"],["Unidentified source records",p.unresolved],["Source records before a certified checkpoint",p.uncertified],["Sites with ambiguous market attribution",p.conflictingMarket],
    [],["Use and transaction pursuits",p.pursuits],["Eligible pursuits",p.eligiblePursuits],["Lead records without a pursuit",p.withoutPursuit],
    [],["Recorded human decisions","Site","Version","Date (UTC)","Decision","Owner","Next action"],...p.decisions.map(d=>[d.siteId,d.name,d.version,d.at,d.decision,d.owner,d.next]),
    [],["Platform capacity requirement","Unit","Need date","Status","Demand","Confirmed by date","Remaining gap"],
    ...p.requirements.map(r=>[r.use,r.unit,r.needBy,r.status,r.quantity,r.confirmed,r.gap]),
    [],["Published planning reference","Unit","Period end","Reported demand","Reported supply","Printed supply minus demand","Calculated supply minus demand","Arithmetic check","Source data as of","Read on","Source"],
    ...p.references.map(r=>{const c=reconcilePlanningReference(r);return [r.metric,r.sourceUnit,r.needBy,r.reportedGrossDemand,r.reportedSupply,r.reportedGapSupplyMinusDemand,c.difference,c.result,r.source.reportDataAsOf,r.source.readOn,r.source.url];}),
  ];
  return "\uFEFF" + rows.map(row=>row.map(csvCell).join(",")).join("\r\n")+"\r\n";
}
