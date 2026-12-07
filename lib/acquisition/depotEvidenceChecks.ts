import type { DepotDocumentView, DepotDocumentPage } from "./depotDocuments";

export type EvidencePassage = {page:number; region:number; label:string};
export type DepotEvidenceCheck = {title:string; detail:string; passages:EvidencePassage[]};
type Reading = EvidencePassage & {text:string};
type Count = {value:number; reading:Reading};
type ParkingClass = "regular"|"accessible"|"loading";

const labels:Record<ParkingClass,string> = {
  regular:"(?:regular|standard|ordinary)",
  accessible:"(?:accessible|handicapped|handicap|ADA(?:[- ]accessible)?)",
  loading:"loading(?:[- ]zone)?",
};
const number = String.raw`(?<![\d.,/+–-])(\d{1,3}(?:,\d{3})?|\d{4})(?!\d|[.,]\d|[/%–-])`;
const parkingUnit = String.raw`(?:parking\s+)?(?:spaces?|stalls?|bays?|positions?|zones?)`;
const inexact = /\b(?:up to|approx(?:imately)?|estimated|proposed|future|minimum|maximum|per|required|ratio|incl(?:uding)?\.?|of which)\b|[±~%]|\d\s*(?:–|—|-|to)\s*\d/i;
const pagePlan = /\b(?:survey|site plan|parking (?:schedule|table|count)|parking provided|space tabulation)\b/i;
const mixedPremises = /\b(?:alternate|alternative|phase [A-Z\d]|proposed|future|shared (?:lot|yard|parking)|off[- ]site|by (?:suite|lot))\b/i;
const classNames = Object.keys(labels) as ParkingClass[];

function distinctPassages(readings:EvidencePassage[]) {
  const seen=new Set<string>();
  return readings.filter(r=>{
    const key=r.page+"/"+r.region;
    if (seen.has(key)) return false;
    seen.add(key);return true;
  }).map(({page,region,label})=>({page,region,label}));
}

function countValues(text:string, label:string, schedule:boolean) {
  const unit="\\s+"+parkingUnit;
  const patterns=[
    new RegExp(number+"\\s+"+label+unit+"\\b","gi"),
    new RegExp("\\b"+label+unit+"(?:\\s*[:=–-]\\s*|\\s+)"+number,"gi"),
  ];
  if (schedule) {
    // A table cell may omit "spaces". Loading dock doors are a different measurement.
    const open="(?:^|[;|,+])\\s*",close="(?=\\s*(?:$|[;|,+]))";
    patterns.push(new RegExp(open+number+"\\s+"+label+"(?:\\s+parking)?"+close,"gi"));
    patterns.push(new RegExp(open+label+"(?:\\s+parking)?\\s*[:=–-]?\\s*"+number+close,"gi"));
  }
  return [...new Set(patterns.flatMap(pattern=>Array.from(text.matchAll(pattern),m=>Number(m[1].replaceAll(",","")))))];
}

function exactCount(values:Count[]) {
  return values.length && values.every(v=>v.value===values[0].value) ? values[0].value : null;
}

function parkingChecks(doc:DepotDocumentView, pages:{page:DepotDocumentPage;readings:Reading[]}[]) {
  const checks:DepotEvidenceCheck[]=[];
  const claims:Count[]=[];
  const schedules:{page:number; values:Record<ParkingClass,Count[]>; canTotal:boolean; schedule:boolean}[]=[];
  for (const {page,readings} of pages) {
    const schedule=pagePlan.test(doc.title) || readings.some(r=>pagePlan.test(r.text));
    const values:Record<ParkingClass,Count[]>={regular:[],accessible:[],loading:[]};
    const premisesLabels=new Set(readings.flatMap(r=>Array.from(r.text.matchAll(/\b(?:lot|suite|unit|parcel)\s+(?:no\.?\s*|#\s*)?([a-z]?\d+[a-z]?|[a-z])\b/gi),m=>m[0].toLowerCase())));
    let canTotal=premisesLabels.size<=1 && !readings.some(r=>mixedPremises.test(r.text) || (premises.test(r.text) && boundary.test(r.text)));
    for (const r of readings) {
      const classified=classNames.flatMap(kind=>countValues(r.text,labels[kind],schedule).map(value=>({kind,value})));
      if (classified.length) {
        for (const {kind,value} of classified) values[kind].push({value,reading:r});
        if (inexact.test(r.text)) canTotal=false;
        continue;
      }
      if (/\b(?:per|required|ratio|no parking|parking prohibited)\b|\/\s*\d/i.test(r.text)) continue;
      const generic=[
        new RegExp(number+"\\s+(?:(?:indoor|outdoor|surface|car|vehicle)\\s+)?parking\\s+(?:spaces?|stalls?)\\b","i"),
        new RegExp("\\bparking(?:\\s+(?:spaces?|stalls?))?\\s*(?:[:=–-]|for|up to)\\s*"+number+"\\b","i"),
        new RegExp("\\b(?:parking(?:\\s+(?:spaces?|stalls?))?|space for)\\s+"+number+"\\s+(?:vehicles?|cars?|spaces?|stalls?)\\b","i"),
        new RegExp(number+"\\s+(?:vehicles?|cars?)\\s+(?:can (?:park|fit)|(?:inside|indoors|outside|outdoors))\\b","i"),
      ];
      const m=generic.map(p=>r.text.match(p)).find(Boolean);
      if (m) claims.push({value:Number(m[1].replaceAll(",","")),reading:r});
    }
    if (classNames.some(k=>values[k].length)) schedules.push({page:page.page,values,canTotal,schedule});
  }
  if (claims.length) checks.push({title:"Reported parking",
    detail:"Confirm which vehicles, indoor or outdoor areas, and operating rights the reported figure covers.",
    passages:distinctPassages(claims.map(c=>c.reading))});
  for (const {page,values,canTotal,schedule} of schedules) {
    const regular=exactCount(values.regular), accessible=exactCount(values.accessible), loading=exactCount(values.loading);
    const refs=classNames.flatMap(k=>values[k].map(c=>c.reading));
    const ambiguous=classNames.some(k=>values[k].length>0 && exactCount(values[k])===null);
    let detail="Use the cited classifications separately. Confirm that each count refers to the offered premises before adding them.";
    if (canTotal && !ambiguous && regular!==null && accessible!==null) {
      const marked=regular+accessible;
      detail=regular+" regular + "+accessible+" accessible = "+marked+" labeled parking spaces.";
      if (loading!==null) {
        detail+=" The source separately lists "+loading+" loading "+(loading===1?"position":"positions")+".";
        if (schedule) detail+=" The three schedule categories sum to "+(marked+loading)+" positions.";
      }
      if (claims.length) {
        const advertised=exactCount(claims);
        const qualified=claims.some(c=>inexact.test(c.reading.text) || (c.reading.text.match(/\b\d[\d,]*\b/g)??[]).length!==1);
        detail+=advertised!==null && !qualified
          ? " The document also reports a parking count of "+advertised+". Confirm whether that figure covers the same areas and categories."
          : " Check the reported parking figure and its stated scope against the plan categories.";
        refs.push(...claims.map(c=>c.reading));
      }
    } else if (ambiguous) detail="The source gives multiple counts for at least one category. Confirm the applicable survey, area and date before adding them.";
    checks.push({title:"Parking classifications on page "+page,detail,passages:distinctPassages(refs)});
  }
  return checks;
}

const quantity=/\b\d+(?:[\d,.]*\d)?\s*[- ]?(?:amps?|amperes?|a|kva|kw|mw)\b/i;
const headroom=/\b(?:headroom|(?:available|spare|remaining|unused|excess)\s+(?:(?:electrical|electric|service|power)\s+)?capacity|spare (?:power|service)|capacity available)\b/i;
const rating=/\b(?:nameplate|rated|rating|service|panel|breaker|transformer|switchgear|three[- ]phase|3[- ]phase|supply)\b/i;
const premises=/\b(?:lot|parcel|suite|unit|yard|parking|stall|bay|loading|driveway|aisle|building|premises|area|tenant)s?\b/i;
const boundary=/\b(?:except(?:ing)?|exclud(?:e[ds]?|ing)|not (?:included|available|part of|for lease)|outside (?:the |this )?offer|separately (?:leased|owned)|reserved for|shared with|tenant[- ]only)\b/i;

/** Recalculate from the currently authorized result for one offer and document. */
export function depotEvidenceChecks(doc:DepotDocumentView):DepotEvidenceCheck[] {
  if (doc.status!=="extracted" || !doc.resultId || !doc.rightsBasis?.trim()) return [];
  const pages=doc.pages.filter(p=>p.match==="matched").map(page=>({page,
    readings:page.regions.flatMap((r,region):Reading[]=>{
      const text=r.text.replace(/\s+/g," ").trim();
      return text ? [{page:page.page,region,text,label:text}] : [];
    }),
  }));
  const checks=parkingChecks(doc,pages);
  const readings=pages.flatMap(p=>p.readings);
  const electrical=readings.filter(r=>(quantity.test(r.text) && (rating.test(r.text) || /\b(?:power|electric(?:al)?)\b/i.test(r.text))) || headroom.test(r.text));
  if (electrical.length) {
    const spareWithQuantity=electrical.some(r=>r.text.split(/[;.!?](?:\s+|$)/).some(clause=>
      headroom.test(clause) && quantity.test(clause) &&
      !/\b(?:unknown|unconfirmed|unverified|to be (?:confirmed|determined)|TBD|no data)\b/i.test(clause) &&
      !rating.test(clause.replace(headroom,""))));
    checks.push({title:"Electrical service and spare capacity",detail:spareWithQuantity
      ? "A passage gives a quantity for spare service. Treat it as source-reported until the utility or operator confirms the usable headroom, current load and date."
      : "Service and equipment ratings alone do not establish spare charging capacity. Obtain a dated load measurement or utility confirmation for the offered premises.",
    passages:distinctPassages(electrical)});
  }
  const limits=readings.filter(r=>premises.test(r.text) && boundary.test(r.text));
  if (limits.length) checks.push({title:"Limits on the offered area",
    detail:"Check these restrictions against the offered suite, parcel, parking rights and access before using the affected space.",
    passages:distinctPassages(limits)});
  const easements=readings.filter(r=>/\b(?:(?:reciprocal|shared|vehicular|ingress|egress|access)[ -]+(?:access[ -]+)?easements?|easements?\s+for\s+(?:access|ingress|egress)|rights?[- ]of[- ]way)\b/i.test(r.text));
  if (easements.length) checks.push({title:"Access easement and circulation",
    detail:"Trace the vehicle route across the cited area. Check the recorded width, beneficiaries and use rights before assigning that space to parking, charging or service.",
    passages:distinctPassages(easements)});
  const doors=readings.filter(r=>/\b(?:at[- ]grade|grade(?:[- ]level)?|ground[- ]level|drive[- ](?:in|through)|roll[- ]?up)\s+(?:(?:roll[- ]?up|service|overhead|loading)\s+)?doors?\b/i.test(r.text));
  if (doors.length) checks.push({title:"Service doors and bay fit",
    detail:"Compare the cited opening with the fleet vehicle, then trace its approach, turning space, work bay and exit. Use the interior layout and operating hours to establish service capacity.",
    passages:distinctPassages(doors)});
  for (const {page,readings:pageReadings} of pages) {
    const availability=pageReadings.filter(r=>/\b(?:lots?|suites?|units?|parcels?)\b/i.test(r.text) &&
      /\b(?:available|availability|leased|offered)\b/i.test(r.text));
    const disagreement=pageReadings.filter(r=>/\b(?:conflict(?:s|ing)?|contradict(?:s|ory|ing)?|disagree(?:s|ment)?|inconsistent)\b/i.test(r.text) &&
      /\b(?:(?:lot|suite|unit|parcel) (?:boundar(?:y|ies)|availability|designation|identity)|offered (?:lot|unit|suite|area|premises)|demised (?:area|premises)|availability)\b/i.test(r.text));
    if (availability.length && disagreement.length) checks.push({title:"Offered premises on page "+page.page,
      detail:"The cited material flags conflicting information about the offered premises. Confirm the current lot or suite and its boundary before assigning capacity to the offer.",
      passages:distinctPassages([...availability,...disagreement])});
  }
  return checks;
}
