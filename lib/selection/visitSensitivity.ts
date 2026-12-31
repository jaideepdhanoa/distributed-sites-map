import { costPerCompletedCharge } from "../charging/costPerCharge";
import { illustrativeConversion, screenLedger, type Changes, type LedgerBasis } from "../charging/screenLedger";
import { currentUtilityRates, defaultUtilityTrial, priceLayout, profiles, type UtilityEvidence } from "../charging/utility";

export type VisitTrial = {
  stalls:number; posts:number; loadKw:number; baseUtility:number; highUtility:number;
  base:number|null; high:number|null; stress:number|null; extraPost:number|null; annualRoom:number|null;
};
type TrialInput = {
  ledger:LedgerBasis; grid?:Pick<UtilityEvidence,"spare"|"frontage"|"nearby"|"conflict">;
  baseUtility:number; highUtility:number; conversion:number|null; displaced:number|null;
  utilityQuote?:number; posts?:number;
};

export { illustrativeConversion };
const kwPerStall = profiles[defaultUtilityTrial.profile];

function trialSizes({ledger:{inputs:{stalls,perPost}},grid}:TrialInput) {
  if (!Number.isSafeInteger(stalls) || stalls<1 || !Number.isSafeInteger(perPost) || perPost<1) return [];
  const sizes = new Set([stalls,stalls-1,stalls-2]);
  const thresholds = new Set([10,20]);
  for (let edge=perPost;edge<=stalls;edge+=perPost) thresholds.add(edge);
  for (const edge of thresholds) {
    sizes.add(edge-1); sizes.add(edge); sizes.add(edge+1);
  }
  if (grid) {
    const atLimit = (kw:number) => {
      const edge = Math.floor(kw/kwPerStall);
      sizes.add(edge); sizes.add(edge+1);
    };
    atLimit(currentUtilityRates.largeServiceThresholdKW);
    if (grid.spare!=null) atLimit(grid.spare);
    if (!grid.conflict && grid.frontage!=null && grid.nearby!=null)
      atLimit((grid.spare ?? 0)+1000*Math.max(grid.frontage,grid.nearby));
  }
  return [...sizes].filter(n=>n===stalls || (n>=4 && n<stalls)).sort((a,b)=>b-a);
}

/** Reduced counts are cost tests only. No new geometry, control rights or utility commitments are implied. */
export function visitSensitivities(input:TrialInput):VisitTrial[] {
  const {ledger,grid,conversion,displaced,utilityQuote} = input;
  const v = ledger.inputs;
  const changes:Changes = {};
  if (conversion!=null) changes.conversion = conversion;
  // Supplying an assumed zero here would release withheld business cash in screenLedger.
  if (displaced!=null) changes.displaced = displaced;
  const unknownWorks = conversion==null && !ledger.conversionRecorded && v.conversion===0;
  const unallocated = ledger.allocationNeeded?.some(field=>changes[field]==null);
  // Legacy screens left an unknown works amount at zero. Apply the same labeled
  // sensitivity on BOTH sides. Never assign missing costs to a subset.
  if (unknownWorks && !unallocated) changes.conversion = illustrativeConversion;
  return trialSizes(input).map(stalls=>{
    const drawn = stalls===v.stalls;
    const beforeUtility = screenLedger(ledger,{...changes,stalls,upgrade:0});
    const posts = Math.max(beforeUtility.posts,drawn ? input.posts ?? 0 : 0);
    const addedStaff = (posts-beforeUtility.posts)*v.postCost;
    const {sessions,recovery} = beforeUtility;
    let {baseUtility,highUtility} = input;
    if (drawn && utilityQuote!=null) {
      baseUtility = highUtility = utilityQuote;
    } else if (grid) {
      const priced = priceLayout({
        key:"trial", mix:ledger.mixId, drawn, assumed:!drawn, stalls, sessions,
        name:ledger.condition, condition:ledger.condition, terms:ledger.terms, areas:undefined,
        price:v.price, priceBasis:ledger.priceBasis, priceSource:ledger.source, priceDate:ledger.date,
        cashBasis:ledger.cashBasis, validation:ledger.validation, target:ledger.proxy ?? null,
        annualFactor:recovery+v.tax/100, annualWithoutUtility:beforeUtility.annualCost+addedStaff,
      },grid,defaultUtilityTrial);
      baseUtility = priced.central;
      highUtility = priced.high;
    }
    const annual = (upgrade:number) => screenLedger(ledger,{...changes,stalls,upgrade}).annualCost + addedStaff;
    const perCharge = (amount:number) => beforeUtility.perCharge!=null && Number.isFinite(amount) && Number.isFinite(sessions)
      ? costPerCompletedCharge(amount,sessions) : null;
    const stressed = annual(highUtility);
    const stress = perCharge(stressed);
    return {
      stalls, posts, loadKw:stalls*kwPerStall, baseUtility, highUtility,
      base:perCharge(annual(baseUtility)), high:perCharge(annual(highUtility)), stress,
      extraPost:perCharge(stressed+v.postCost),
      annualRoom:stress!=null && ledger.proxy!=null && Number.isFinite(ledger.proxy) ? ledger.proxy*sessions-stressed : null,
    };
  });
}
