import { type AllocationRow, type CapacityReport, requirementMatches } from "./capacity";
import { csvCell } from "./periodReport";

const columns=["Record","Evidence cutoff","Market","Use","Unit","Need date","Demand","Confirmed by date","Gap","Site ID","Property",
  "Pursuit ID","Pursuit","Transaction route","Latest case event","Requirement ID","Capacity quantity","Ready date","Role","Evidence status","Alternative group",
  "Credit","Credited at this horizon","Evidence date","Evidence owner","Evidence description","Evidence source","Version"] as const;
type Row=Partial<Record<typeof columns[number],string|number|null>>;
const serialize=(r:Row)=>columns.map(k=>csvCell(r[k]??null)).join(",")+"\r\n";

// Targets are separate cumulative horizons. An allocation appears once under each
// matching target, with an explicit outcome, never as an incremental target.
export function* capacityCsvLines(report:CapacityReport):Generator<string> {
  yield "\uFEFF"+columns.map(csvCell).join(",")+"\r\n";
  const cases=new Map(report.pursuits.map(p=>[p.caseId,p]));
  const emitted=new Set<AllocationRow>();
  function allocationRow(a:AllocationRow):Row {
    const p=cases.get(a.caseId);
    return {Record:"Capacity claim","Evidence cutoff":report.asOf,Market:a.market,Use:a.use,Unit:a.unit,"Site ID":a.siteId,Property:p?.siteName,
      "Pursuit ID":a.caseId,Pursuit:p?.caseName,"Transaction route":p?.route,"Latest case event":p?.lastEvent,
      "Capacity quantity":a.quantity,"Ready date":a.readyOn,Role:a.role,"Evidence status":a.status,"Alternative group":a.alternativeGroup,
      Credit:a.credit,"Evidence date":a.observedOn,"Evidence owner":a.owner,"Evidence description":a.evidence,"Evidence source":a.source,Version:a.version};
  }
  for(const r of report.requirements) {
    yield serialize({Record:"Requirement","Evidence cutoff":report.asOf,Market:r.market,Use:r.use,Unit:r.unit,"Need date":r.needBy,
      Demand:r.quantity,"Confirmed by date":r.confirmed,Gap:r.gap,"Requirement ID":r.id,"Evidence status":r.status,
      "Evidence date":r.observedOn,"Evidence owner":r.owner,"Evidence description":r.evidence,"Evidence source":r.source,Version:r.version});
    for(const a of report.allocations.filter(a=>requirementMatches(r,a))) {
      emitted.add(a);
      const counted=r.countedCaseIds.includes(a.caseId);
      const reason=r.status==="withdrawn"?"Withdrawn requirement":a.credit==="Confirmed lead" && a.readyOn && a.readyOn>r.needBy?"Ready after need date":a.credit;
      yield serialize({...allocationRow(a),"Requirement ID":r.id,"Need date":r.needBy,Credit:reason,"Credited at this horizon":counted?a.quantity:0});
    }
  }
  for(const a of report.allocations) if(!emitted.has(a))
    yield serialize({...allocationRow(a),"Requirement ID":a.requirementId,Credit:"No matching in-period requirement: "+a.credit});
  const allocated=new Set(report.allocations.map(a=>a.caseId));
  for(const p of report.pursuits) if(!allocated.has(p.caseId)) yield serialize({Record:"Pursuit without capacity evidence","Evidence cutoff":report.asOf,
    Market:p.market,Use:p.use,"Site ID":p.siteId,Property:p.siteName,"Pursuit ID":p.caseId,Pursuit:p.caseName,
    "Latest case event":p.lastEvent,"Transaction route":p.route,Credit:p.ineligibleReason||"No capacity claim"});
  for(const s of report.unassigned) yield serialize({Record:"Opportunity without pursuit","Evidence cutoff":report.asOf,Market:s.market,
    "Site ID":s.siteId,Property:s.siteName,"Evidence status":s.sourceStatus,Credit:s.eligibility});
}

function* referenceLines(report:CapacityReport) {
  const heading=["Market","Source metric","Source use","Source unit","Period end","Period basis","Reported gross demand","Reported supply","Supply label","Printed supply minus demand",
    "Coverage","Limitations","Source title","Slide","Source data as of","Source last modified","Read on","Source link"];
  yield "\uFEFF"+heading.map(csvCell).join(",")+"\r\n";
  for(const r of report.references) yield [r.market,r.metric,r.sourceUse,r.sourceUnit,r.needBy,r.periodBasis,r.reportedGrossDemand,r.reportedSupply,
    r.reportedSupplyLabel,r.reportedGapSupplyMinusDemand,r.coverage,r.limitations.join(" "),r.source.title,r.source.slide,r.source.reportDataAsOf,
    r.source.lastModified,r.source.readOn,r.source.url].map(csvCell).join(",")+"\r\n";
}

export function capacityCsvStream(report:CapacityReport,referencesOnly=false) {
  const lines=referencesOnly?referenceLines(report):capacityCsvLines(report);
  const encode=new TextEncoder();
  return new ReadableStream<Uint8Array>({pull(controller){
    let block="";
    for(let i=0;i<128;i++){const next=lines.next();if(next.done){if(block)controller.enqueue(encode.encode(block));controller.close();return;}block+=next.value;}
    controller.enqueue(encode.encode(block));
  }});
}
