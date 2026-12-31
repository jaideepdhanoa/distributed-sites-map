import { createHash } from "node:crypto";
import { publishedCost } from "../charging/costPerCharge";
import { currentUtilityRates, defaultUtilityTrial, profiles } from "../charging/utility";
import type { SelectionRow } from "./screen";
import type { VisitAlternative } from "./visitRecommendations";
import { visitSensitivities, type VisitTrial } from "./visitSensitivity";

type State = "open" | "clear" | "blocked";
export type VisitCheck = {
  id:"access"|"staffing"|"power"|"rights"|"condition"; label:string; state:State; detail:string;
};
export type VisitScreen = {
  scopeKey:string; state:State; checks:VisitCheck[]; trials:VisitTrial[]; stalls:number;
  stale:boolean; reviewed:boolean; stressAssumed:boolean;
};

// Stable across JSON serialization, alternative reordering and coordination edits.
// A site or layout identifier alone cannot distinguish two operating cases.
function scope(row:SelectionRow, a:VisitAlternative) {
  const grid=row.charging?.grid;
  return createHash("sha256").update(JSON.stringify([
    "visit-v1",row.id,row.chargingSpace?.revision,row.charging?.sourceRevision,
    a.key,a.condition,a.stalls,a.support,a.supportedStalls,a.checks,a.areas,a.price,a.baseUtility,a.highUtility,
    a.baseCost,a.highCost,a.benchmark,a.conversionCost,a.displacedIncome,
    row.visitFacts?.comparableAsk,row.charging?.selected,grid?.spare,grid?.frontage,grid?.nearby,
    grid?.conflict,grid?.power?.differing,currentUtilityRates.version,profiles[defaultUtilityTrial.profile],
  ])).digest("hex");
}

/** Only the reviewed drawing may clear the screen. A smaller count is a question for design. */
export function visitScreen(row:SelectionRow, a:VisitAlternative):VisitScreen {
  const scopeKey=scope(row,a);
  const e=row.visitEvidence?.scopeKey===scopeKey ? row.visitEvidence : undefined;
  const model=row.charging?.preliminary;
  const ledger=a.working ? row.charging?.workingLayout?.ledger
    : model && "layouts" in model && a.screenIndex!=null ? model.layouts[a.screenIndex]?.ledger : undefined;
  const grid=row.charging?.grid;
  // Signed findings are evidence for revising the working record. Until it is
  // reconciled, retain its exact pair and prevent booking on a different scope.
  const signedCosts=!a.working && e?.rights==="verified";
  const conversion=signedCosts ? e.conversion ?? null : a.conversionCost;
  const displaced=signedCosts ? e.displaced ?? null : a.displacedIncome;
  const trials=ledger && ledger.inputs.stalls===a.stalls && a.baseUtility!=null && a.highUtility!=null
    ? visitSensitivities({ledger,grid:a.working ? undefined : grid,baseUtility:a.baseUtility,highUtility:a.highUtility,
      conversion,displaced,utilityQuote:!a.working && e?.power==="verified"?e.utilityQuote:undefined,
      posts:!a.working && e?.staffing==="verified"?e.posts:undefined}) : [];
  const current=trials[0];
  const checks:VisitCheck[]=[];
  function check(id:VisitCheck["id"],label:string,missing:string,verified:string,problem?:string) {
    if (a.working && e?.[id]==="verified" &&
        ((id==="rights" && (e.conversion!==a.conversionCost || e.displaced!==a.displacedIncome)) ||
         (id==="staffing" && e.posts!==current?.posts) || (id==="power" && e.utilityQuote!==a.baseUtility)))
      problem ??= "Reconcile the verified "+label.toLowerCase()+" with the saved working case before booking.";
    const blocked=e?.[id]==="blocked";
    const state=blocked || problem ? "blocked" : e?.[id]==="verified" ? "clear" : "open";
    checks.push({id,label,state,detail:problem || (blocked ? "Reviewer recorded a constraint. See the dated finding." :
      state==="clear" ? verified : missing)});
  }
  const load=a.stalls*profiles[defaultUtilityTrial.profile];
  const powerIssue=e?.power==="verified" && e.availableKw!=null && e.availableOn && e.neededOn
    ? e.availableKw<load ? "Committed power falls short by "+(load-e.availableKw)+" kW after retained loads."
      : e.availableOn>e.neededOn ? "Delivery on "+e.availableOn+" misses the required date "+e.neededOn+"." : undefined
    : undefined;
  const smaller=trials.slice(1).filter(t=>t.stress!=null && current?.stress!=null && t.stress<current.stress)
    .sort((u,v)=>u.stress!-v.stress!)[0];
  const posts=ledger ? Math.ceil(a.stalls/ledger.inputs.perPost) : 0;
  const existing=grid?.power?.differing ? "Service records disagree. " :
    grid?.spare!=null ? "Spare power on file · "+grid.spare+" kW. " : "";
  check("access","Access and hours",
    "Check rights to the aisle and gate, turns, peak queues and overnight entry.",
    "Reviewer confirmed the vehicle route and overnight operation.");
  check("staffing","Staffing",
    (current ? "Verify "+current.posts+" staffed "+(current.posts===1?"post":"posts")+". " : "Price the drawn layout. ")+
    (smaller ? "Test "+smaller.stalls+" stalls at $"+publishedCost(smaller.stress)+" per charge on a new drawing." :
      "Check coverage at peak use and after hours."),
    "Confirmed "+e?.posts+" staffed "+(e?.posts===1?"post.":"posts."),
    e?.staffing==="verified" && (e.posts ?? 0)<posts ? "Staffing is below the modeled minimum of "+posts+"." : undefined);
  check("power","Power and timing",
    existing+"Verify "+load+" kW net of other loads, the utility cost and delivery date.",
    e?.availableKw+" kW net available on "+e?.availableOn+" for "+load+" kW needed by "+e?.neededOn+".",powerIssue);
  check("rights","Control and cost",
    "Verify possession, tenant release, installation rights, conversion cost and annual income displaced.",
    "Control confirmed. Reviewed work and displaced income are included.");
  check("condition","Property constraints",
    "Check environmental and structural condition, drainage, nearby homes, lighting and noise limits.",
    "Reviewer checked environmental, structural and neighboring uses.");
  const priced=current?.stress!=null && a.benchmark!=null && a.baseCost!=null && a.highCost!=null;
  const state=checks.some(c=>c.state==="blocked") ? "blocked"
    : priced && current.stress!<=a.benchmark! && checks.every(c=>c.state==="clear") ? "clear" : "open";
  const stressAssumed=conversion==null || (!signedCosts && ledger?.conversionRecorded===false);
  return {scopeKey,state,checks,trials,stalls:a.stalls,stale:false,reviewed:!!e,stressAssumed};
}
