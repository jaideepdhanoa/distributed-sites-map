import {ledgerFields, screenLedger, validChange, type LedgerBasis, type LedgerKey} from "../charging/screenLedger";
import {isHistoricalCapture} from "./angleCoverage";
import {buildCombinationCatalog, combinationChoices, combinationIds, resolveCombination, type CombinationComponent} from "./areaCombination";
import {areaCounts, assessedParcel, geometryKey, type AssessedParcel} from "./assessedMix";
import {currentAreaEvidence, groundCheckedZones, groundRouteIds, groundRowRules, reconcileGroundEvidence} from "./groundEvidence";
import {kinds, type Aerial, type Assessment, type Zone} from "./options";
import {adjacentObstacles, containsPolygon, sketchCase, sketchRow, sliceDrawnRow, type Angle, type ParcelCase} from "./parcelLayout";
import {currentPhotoChecks} from "./photoChecks";

type Study = {
  site: {zones:Zone[]; frame:Pick<Aerial,"id"|"width"|"height"|"metersPerPixel"|"bounds">; revision?:string;
    inspectionPaused?:boolean; browserReview?:{status:string}|null};
  assessment:Assessment; cases:ParcelCase[]; groups?:AssessedParcel["groups"]; selected?:ParcelCase;
  ledger?:LedgerBasis; baseUtility?:number|null; higherUtility?:number|null; workingCondition?:string;
};
export type LayoutTrial = {
  id:string; label:string; layout:ParcelCase; stalls:number; delta:number; check:string;
  kind:"reference"|"alternative"|"fallback"|"conversion"|"orientation"; angle:Angle|null;
  base:number|null; high:number|null; change:number|null; highChange:number|null; annualRoom:number|null;
};

function matches(basis:LedgerBasis, selected:ParcelCase, count:number) {
  const parts=areaCounts(selected.rows);
  return !!selected.mixId && basis.mixId===selected.mixId && basis.inputs.stalls===count &&
    !basis.allocationNeeded?.length && basis.inputs.price>0 &&
    (!basis.parts || (basis.parts.length===parts.length && parts.every(p=>
      basis.parts!.some(b=>p.area===b.area && p.stalls===b.stalls)))) &&
    (!basis.componentIds || parts.every(p=>basis.componentIds![p.area]===selected.componentIds?.[p.area])) &&
    (Object.keys(ledgerFields) as LedgerKey[]).every(k=>validChange(k,basis.inputs[k]));
}

// A marginal test holds property terms, utility budgets, conversion works and operating cash fixed.
// The ledger re-computes demand, construction, whole chargers and staffed posts for every count.
function prices({site,selected,ledger,baseUtility,higherUtility}:Study, count:number) {
  const uncertain=site.inspectionPaused || ["needs-location","identity-uncertain"].includes(site.browserReview?.status ?? "");
  const basis=!uncertain && selected && ledger && matches(ledger,selected,count) ? ledger : undefined;
  const central=baseUtility ?? basis?.inputs.upgrade ?? 0;
  const high=higherUtility ?? central*1.5;
  function at(stalls:number, upgrade:number) {
    if (!basis || !validChange("stalls",stalls) || !validChange("upgrade",upgrade)) return null;
    const result=screenLedger(basis,{stalls,upgrade});
    return result.perCharge!=null && Number.isFinite(result.perCharge) ? result : null;
  }
  const reference=at(count,central)?.perCharge;
  const downside=high>=central ? at(count,high)?.perCharge : null;
  return (stalls:number) => {
    const result=reference==null ? null : at(stalls,central);
    const base=result?.perCharge ?? null;
    const upper=downside==null ? null : at(stalls,high)?.perCharge ?? null;
    return {base,high:upper,change:base!=null && reference!=null ? base-reference : null,
      highChange:upper!=null && downside!=null ? upper-downside : null,
      annualRoom:result && reference!=null && stalls>count ? result.sessions*reference-result.annualCost : null};
  };
}

// The system generator tests shared aisles at 90°. For this study, also test angled
// entries on the same mapped corridors. The catalog rejects any lane beyond their edges.
function studyGroups({site:{zones,frame},assessment,cases,groups}:Study) {
  const checked=groundCheckedZones(assessment,zones);
  const rules=groundRowRules(assessment,zones);
  const excluded=checked.filter(z=>z.kind==="clear").map(z=>z.points);
  const angled:AssessedParcel["groups"][number]=[];
  for (const z of checked) {
    if (z.kind==="bay" || z.kind==="clear" || z.fitHold || z.useRight?.status==="unavailable") continue;
    const edges=new Set(cases.flatMap(c=>c.rows.filter(r=>r.sharedAisle && r.area===z.label).map(r=>r.edge)));
    const rule=rules.get(z.label);
    for (const edge of edges) {
      if (rule?.blockedEdges.has(edge)) continue;
      for (const angle of [60,45] as const) {
        const sketch=sketchRow(z,frame,edge,angle,rule?.limit??100,excluded,true,adjacentObstacles(z,checked));
        if (sketch?.stalls.length) angled.push({sketch,flags:0,
          rows:[{area:z.label,edge,angle,count:sketch.stalls.length,sharedAisle:true}]});
      }
    }
  }
  return [...(groups ?? assessedParcel(zones,frame,assessment).groups),angled];
}

/** Read-only comparisons against one current drawing. Every alternative is resolved separately,
 * retaining the original access, time window and operating exclusions. No trial is a filed mix. */
export function layoutStudy(input:Study):LayoutTrial[] {
  const {site,assessment,cases,selected,workingCondition}=input;
  const {frame,zones}=site;
  const source=selected ?? cases[0];
  const image=assessment.image;
  if (!source || !cases.includes(source) || !source.rows.length || assessment.status!=="reviewed" ||
      assessment.browserFindingsOnly || !image || image.kind==="site-photo" || image.id!==frame.id ||
      (site.revision!=null && assessment.revision!==site.revision) ||
      frame.width!==image.width || frame.height!==image.height || frame.metersPerPixel!==image.metersPerPixel ||
      JSON.stringify(frame.bounds)!==JSON.stringify(image.bounds) ||
      !(frame.width>0 && frame.height>0 && (frame.bounds ? frame.bounds[2]>frame.bounds[0] && frame.bounds[1]>frame.bounds[3] :
        Number.isFinite(frame.metersPerPixel) && frame.metersPerPixel!>0))) return [];
  const catalog=buildCombinationCatalog(zones,frame,assessment,cases,studyGroups(input));
  const ids=combinationIds(source);
  const start=resolveCombination(catalog,ids,source);
  if (!start.valid || !start.stalls || start.stalls!==source.rows.reduce((n,r)=>n+r.count,0)) return [];
  const byArea=new Map(zones.map(z=>[z.label,z]));
  // Generated mixes can assume an adjoining aisle. Only reuse a lane actually drawn
  // on the reference or a filed case when the zone has no mapped access polygon.
  const drawn=new Set(cases.filter(c=>!c.system || c===source).flatMap(combinationIds));
  for (const area of catalog.areas) {
    if (byArea.get(area.area)?.driveAisle) continue;
    const lanes=area.options.filter(p=>drawn.has(p.id)).flatMap(p=>p.sketch.aisles);
    area.options=area.options.filter(p=>drawn.has(p.id) || !p.rows.some(r=>r.sharedAisle) ||
      p.sketch.aisles.every(lane=>lanes.some(corridor=>containsPolygon(corridor,lane))));
  }
  const cost=prices(input,start.stalls);
  const trials:LayoutTrial[]=[];
  const checks=currentPhotoChecks(assessment,zones).filter(c=>c.anchored && !c.referenceOnly &&
    !isHistoricalCapture(c.date) && (c.effect==="constraint" || c.proposed));

  function add(next:string[],kind:LayoutTrial["kind"],label:string,check:string,angle:Angle|null=null,area?:string) {
    const result=kind==="reference" ? start : resolveCombination(catalog,next,source);
    if (!result.valid || !result.layout || !result.stalls) return false;
    const layout=kind==="reference" ? source : {...result.layout,name:label,condition:check};
    const id=geometryKey([source.mixId,assessment.revision,result.components.map(p=>p.id).sort()]);
    if (trials.some(t=>t.id===id)) return false;
    const ground=reconcileGroundEvidence(assessment,zones,[layout])?.cases[0];
    if (ground && (ground.status==="hold" || ground.high<result.stalls)) return false;
    const photo=checks.find(c=>layout.rows.some(r=>{
      if (area && r.area!==area) return false;
      const zone=byArea.get(r.area)!;
      return c.route ? (r.sharedAisle || zone.driveAisle) && groundRouteIds(assessment,zone,r.edge,zones).includes(c.route)
        : r.area===c.area;
    }));
    if (photo) check+=" "+photo.nextCheck;
    const economics=cost(result.stalls);
    if (kind==="conversion" && !source.rows.some(r=>r.area===area)) {
      // Only the break-even budget is knowable for newly displaced operations.
      economics.base=economics.high=economics.change=economics.highChange=null;
    }
    trials.push({id,label,layout,kind,angle,check,stalls:result.stalls,delta:result.stalls-start.stalls,...economics});
    return true;
  }
  if (!add(ids,"reference",selected ? "Selected layout" : "Comparison only",source.condition)) return [];

  // Compare individual substitutions. The engine can trim a new row to keep prior aisles open.
  const choices=combinationChoices(catalog,ids,source);
  const priority=(area:string)=>byArea.get(area)?.kind==="vacuum" ? 2 : byArea.get(area)?.kind==="bay" ? 1 : 0;
  const changes=choices.flatMap(c=>{
    const included=c.state==="included";
    const next=included ? c.upgrade?.nextIds : c.nextIds;
    if (!next) return [];
    const loss=start.components.filter(p=>!next.includes(p.id)).reduce((n,p)=>n+p.stalls,0);
    const gain=(c.upgrade?.stalls ?? c.stalls)-loss;
    return [{...c,next,gain,included}];
  }).sort((a,b)=>priority(b.area)-priority(a.area) || b.gain-a.gain);
  let additions=0;
  for (const {next,area,conflicts,included} of changes) {
    const zone=byArea.get(area)!;
    const conversion=["vacuum","storage","apron","bay"].includes(zone.kind);
    const replacement=included && catalog.index.get(next[next.length-1]);
    if (replacement && replacement.rows.some(r=>!source.rows.some(o=>o.area===area && o.angle===r.angle))) continue;
    // A working case may reserve other operations in its written terms. A free
    // rectangle alone cannot release them or reclaim an entrance for charging.
    if (conversion && !included && (workingCondition!=null || zone.kind==="apron") &&
        !currentAreaEvidence(assessment,zone,zones).some(n=>n.finding==="supports" &&
          ["lease","operator"].includes(n.source.kind) && n.operations==="released" && n.control==="confirmed" &&
          (n.period==="all-hours" || n.period===(source.period ?? "all-hours")))) continue;
    const verb=included ? "Expand" : conversion ? "Convert" : "Add";
    const removed=conflicts.length ? " Remove the conflicting rows in "+conflicts.join(", ")+"." : "";
    const verify=conversion ? " Confirm release and reprice works and lost income." : "";
    if (add(next,conversion ? "conversion" : "alternative",verb+" "+area,
        (zone.check || kinds[zone.kind].check)+removed+verify,null,area) &&
        ++additions===2) break;
  }

  // Try different curb edges as well as angles. Do not count an end trim as a rotation.
  for (const angle of [90,60,45] as const) {
    const rotations=start.components.flatMap(part=>{
      const options=catalog.areas.find(a=>a.area===part.area)!.options;
      return options.filter(p=>p.rows.every(r=>r.angle===angle) &&
        p.rows.some(r=>!part.rows.some(o=>o.edge===r.edge && o.angle===r.angle && !!o.sharedAisle===!!r.sharedAisle)))
        .map(p=>({part,p,gain:p.stalls-part.stalls}));
    }).sort((a,b)=>b.gain-a.gain);
    for (const {part,p} of rotations) {
      const check=angle===90 ? "Check backing clearance, cross traffic and the exit turn." :
        "Verify one-way circulation, entry direction and exit turns.";
      if (add(ids.map(id=>id===part.id ? p.id : id),"orientation",angle+"° · "+part.area,check,angle,part.area)) break;
    }
  }

  // No income is credited for a vacated area. A removed row does not establish operating access.
  const removal=choices.filter(c=>c.state==="included" && c.nextIds?.length)
    .sort((a,b)=>priority(b.area)-priority(a.area) || a.stalls-b.stalls);
  for (const c of removal) {
    if (add(c.nextIds!,"fallback","Leave out "+c.area,
      "Check whether the remaining circulation lets this area operate. Reprice any restored income and avoided works.",null,c.area)) break;
  }
  // Draw a contiguous subset of the actual stalls, including its original offset after an island.
  // Use a temporary component so the same route and overlap checks also apply to multi-row areas.
  const rows=start.components.flatMap(p=>p.rows.map((row,index)=>({p,row,index}))).sort((a,b)=>b.row.count-a.row.count);
  function trim(n:number,front:number,description:string) {
    for (const {p,row,index} of rows) {
      if (row.count<=n) break;
      const single=catalog.areas.find(a=>a.area===p.area)!.options.find(o=>
        o.rows.length===1 && o.rows[0].edge===row.edge && o.rows[0].angle===row.angle &&
        !!o.rows[0].sharedAisle===!!row.sharedAisle && o.rows[0].offset===row.offset && o.stalls===row.count);
      if (!single) continue;
      const sliced=sliceDrawnRow(row,single.sketch,front,row.count-n);
      const changed=p.rows.map((r,i)=>i===index ? sliced.rows[0] : r);
      const sketch=sketchCase({...source,rows:changed},catalog.zones,frame);
      if (!sketch) continue;
      const id=geometryKey(["trim",p.id,index,n,front]);
      const subset:CombinationComponent={...p,id,rows:changed,sketch,stalls:p.stalls-n,trial:true};
      catalog.index.set(id,subset);
      if (add(ids.map(x=>x===p.id ? subset.id : x),"fallback",description+" · "+p.area,
        "Trace the turn past the shortened row. Check the bypass and queue at peak demand.",null,p.area)) break;
    }
  }
  trim(1,0,"Clear the last stall");
  trim(1,1,"Clear the first stall");
  const perPost=trials[0].base!=null && input.ledger?.inputs.perPost;
  const excess=perPost && start.stalls>perPost ? (start.stalls-1)%perPost+1 : 0;
  if (excess>1) {
    trim(excess,excess,"Clear the first "+excess+" stalls");
    trim(excess,0,"Clear the last "+excess+" stalls");
    trim(excess,Math.floor(excess/2),"Clear both ends");
    trim(excess+1,Math.ceil((excess+1)/2),"One below the staffing threshold");
  } else trim(2,1,"Clear both ends");
  return trials;
}
