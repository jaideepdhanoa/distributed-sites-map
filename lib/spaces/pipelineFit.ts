import { applyPhotoChecks, currentPhotoChecks, type PhotoCheck } from "./photoChecks";
import { groundRouteIds, independentAreaFit, reconcileGroundEvidence, type GroundFit } from "./groundEvidence";
import { areaCounts, assessedCases, layoutRights, rightsSummary } from "./assessedMix";
import { checkSpaceFit } from "./fitCheck";
import type { MapSpaceSite } from "./mapCatalog";
import { kinds, type Assessment } from "./options";

export type ChargingFootprint = { accessConflict?:true; retainedAreas?:string[]; approachesByArea?:Record<string,string[]>; groundFit?:GroundFit; mixId?:string; componentIds?:Record<string,string>; operatingScope?:string; areaKinds?:Record<string,string>; stalls: number; condition: string; rights?:ReturnType<typeof layoutRights>; rightsByArea?:Record<string,boolean>; parcel?:boolean; conversionCost?:number; lostAnnualCash?:number; system?:boolean; operatingConversion?:boolean; parts?:{area:string;stalls:number}[] };
export type PipelineFit = { photoRecommendationLimited?:true; browserReview?:import("./browserGround").BrowserGroundSummary; photoChecks?:PhotoCheck[]; groundFit?:GroundFit; revision?:string; value: string; basis: string; count: number | null; layouts?: ChargingFootprint[] };

function rangeText([low, high]: readonly number[]) {
  return (low === high ? String(low) : low + "–" + high) + (high === 1 && low === 1 ? " space" : " spaces");
}

/** Compare alternative footprints separately. They can occupy the same ground. */
export function pipelineFit(site: MapSpaceSite | undefined, assessment: Assessment | undefined, current: boolean,
  recorded: number | null | undefined, onApproaches?: (layout: string, ids: string[]) => void,
  onBrowserBaseline?: (fit:PipelineFit)=>void): PipelineFit {
  const checks=currentPhotoChecks(assessment,site?.zones,current);
  const base=physicalFit(site,assessment?.browserFindingsOnly ? undefined : assessment,current,recorded,checks,onApproaches);
  if (onBrowserBaseline && checks.some(check=>check.browserViewKey && !check.referenceOnly))
    onBrowserBaseline(applyPhotoChecks(base,checks.filter(check=>!check.browserViewKey)));
  return applyPhotoChecks(base,checks);
}
function physicalFit(site: MapSpaceSite | undefined, assessment: Assessment | undefined, current: boolean,
  recorded: number | null | undefined, checks:PhotoCheck[], onApproaches?: (layout: string, ids: string[]) => void): PipelineFit {
  const initialGround = assessment && reconcileGroundEvidence(assessment,site?.zones);
  const pending = (basis: string): PipelineFit => ({ value: "Needs measurement", basis, count: null,
    ...(initialGround ? {groundFit:initialGround.summary} : {}) });
  if (site && !current) return pending("Check the latest outline");
  if (assessment?.status === "hold") return pending(assessment.inventory ? assessment.summary : "Confirm the parcel and image");
  if (site) {
    const options = site.zones.filter(zone => zone.kind !== "clear" && zone.useRight?.status !== "unavailable");
    if (!options.length && site.zones.some(zone=>zone.useRight?.status==="unavailable"))
      return {...pending("Reviewed rights exclude the mapped areas. Their physical outlines remain in Spaces."),value:"Use unavailable"};
    if (assessment?.status === "reviewed") {
      const cases = assessedCases(site.zones,site.frame,assessment);
      const ground = assessment && reconcileGroundEvidence(assessment,site.zones,cases);
      const needsPhotoRoutes=checks.some(check=>check.route && !check.referenceOnly);
      const assessed = cases.map((c,index) => {
        const parts=areaCounts(c.rows);
        const approachesByArea=(needsPhotoRoutes || onApproaches) ? Object.fromEntries(parts.map(part=>{
          const z=site.zones.find(zone=>zone.label===part.area)!;
          return [part.area,c.rows.filter(r=>r.area===part.area && (r.sharedAisle || z.driveAisle)).flatMap(r=>groundRouteIds(assessment,z,r.edge,site.zones))];
        })) : undefined;
        if (onApproaches && approachesByArea && c.mixId) onApproaches(c.mixId, [...new Set(Object.values(approachesByArea).flat())]);
        const groundFit = ground?.cases[index] ?? independentAreaFit(c);
        return {...(c.mixId && assessment?.blockedMixes?.includes(c.mixId) ? {accessConflict:true as const} : {}),...(c.retainedAreas ? {retainedAreas:c.retainedAreas} : {}),...(needsPhotoRoutes && approachesByArea ? {approachesByArea} : {}),...(groundFit ? {groundFit} : {}),areaKinds:Object.fromEntries(parts.map(p=>[p.area,site.zones.find(z=>z.label===p.area)!.kind])),mixId:c.mixId,componentIds:c.componentIds,operatingScope:c.operatingScope,stalls:parts.reduce((total,p)=>total+p.stalls,0),condition:c.name+". "+c.condition,
          rights:layoutRights(c.rows,site.zones),rightsByArea:Object.fromEntries(parts.map(p=>[p.area,site.zones.find(z=>z.label===p.area)?.useRight?.status==="documented"])),system:!!c.system,parcel:true,parts,operatingConversion:parts.some(p=>site.zones.some(z=>z.label===p.area && ["bay","vacuum","apron","storage"].includes(z.kind))),conversionCost:c.conversionCost,lostAnnualCash:c.lostAnnualCash};
      });
      if (ground) {
        const {low,high,checks} = ground.summary;
        const basis = high ? (low === high ? low + " stalls verified for the measured layout and its operating access" : low + " verified · up to " + high + " in one compatible layout if the outstanding checks clear")
          : checks[0] || "Check the footprint and operating access.";
        return {value:high ? rangeText([low,high]) : "Needs measurement", basis, count: low || null,
          layouts: assessed, groundFit:ground.summary};
      }
      if (assessed.length) {
        const first=assessed[0];
        return {value:rangeText([first.stalls,first.stalls]),basis:"System estimate · "+cases[0].name+" · "+rightsSummary(first.rights),
          count:first.stalls,layouts:assessed};
      }
      if (options.length && options.every(zone=>zone.fitHold || zone.driveAisle))
        return pending("No stall and usable aisle fit the tested outlines");
      if (assessment.parcelCases?.length) return pending("Recheck the filed rows and their aisles against the latest outlines");
    }
    const layouts = options.filter(zone=>zone.kind!=="ground").map(zone => ({ zone, fit: checkSpaceFit(zone, site.frame) }))
      .filter(layout => layout.fit.inside != null)
      .sort((a, b) => b.fit.inside![0] - a.fit.inside![0] || b.fit.inside![1] - a.fit.inside![1]
        || (b.fit.adjacent?.[1] ?? 0) - (a.fit.adjacent?.[1] ?? 0));
    const best = layouts[0];
    if (best?.fit.inside) {
      const {inside,adjacent} = best.fit;
      if (inside[1]===0 && !(adjacent && adjacent[1]>0) && (options.some(z=>z.kind==="bay" || z.kind==="ground" || z.fitHold) || assessment?.inventory)) {
        return pending("Zero on the tested outline. Review the remaining areas and access");
      }
      const basis = [kinds[best.zone.kind].label + " outline estimate"];
      if (adjacent && adjacent[1] > inside[1]) basis.push("up to " + adjacent[1] + " with a shared aisle");
      if (best.zone.fitHold === "aisle") basis.push("check aisle access");
      const label = kinds[best.zone.kind].label;
      const layouts: ChargingFootprint[] = [];
      if (inside[0] > 0) layouts.push({ stalls: inside[0], condition: label + (best.zone.fitHold === "aisle" ? " if aisle access is confirmed" : " inside the outline") });
      if (inside[1] > inside[0]) layouts.push({ stalls: inside[1], condition: label + " if clearance and aisle access are confirmed" });
      if (adjacent && adjacent[1] > inside[1]) {
        layouts.push({ stalls: adjacent[1], condition: label + " with shared aisle access" });
      }
      // This fallback represents a single measured outline, even when a registered multi-area case does not exist.
      if (checks.some(c=>c.browserViewKey && c.anchored && c.effect==="constraint" && !c.route && c.area===best.zone.label))
        for (const layout of layouts) layout.parts=[{area:best.zone.label,stalls:layout.stalls}];
      return { value: rangeText(inside), basis: basis.join(" · "), count: inside[0], layouts };
    }
    if (options.some(zone => zone.kind === "bay")) return pending("Measure the inside of the service bays");
    return pending("Measure the candidate area and its aisle");
  }
  if (initialGround) return pending(initialGround.summary.checks[0] || "Match the ground evidence to a calibrated parcel drawing.");
  const count = assessment?.recorded ?? recorded;
  if (count != null && count >= 0 && (count > 0 || assessment?.baseline === "recorded")) {
    return { value: rangeText([count, count]), basis: "Earlier workbook estimate", count };
  }
  return pending(assessment?.status === "needs-image" ? "A site plan or aerial is needed" : "No measured layout on file");
}
