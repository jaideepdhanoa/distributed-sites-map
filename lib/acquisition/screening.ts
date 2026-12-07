import type { AcquisitionSite, AcquisitionSource } from "./serverTypes";

import { assessmentUse, useChecks, type AssessmentUse } from "./useAssessment";

type Use = "charging" | "service" | "offhail" | "defleet" | "distributed" | "employee";

export type ScreeningFact = {
  field: string;
  value: string;
  sourceUrl: string;
  sourceKey: string;
  revision: string;
  observedAt: string;
  sourceUpdatedAt: string | null;
  sourceSystem: AcquisitionSource["sourceSystem"];
  currency: string | null;
};

type Requirement = {
  id: string;
  label: string;
  question: string;
  fields: string[];
  uses?: Use[];
};

const requirements: Requirement[] = [
  { id: "purpose", label: "Intended use", question: "Which operating need would this property serve?", fields: ["Site Type", "Intended Use", "Asset Type", "Use"] },
  { id: "location", label: "Location", question: "What is the site address or confirmed location?", fields: ["Address", "Site Address", "Property Address", "Site location"] },
  { id: "availability", label: "Property availability", question: "Has the owner or authorized representative confirmed availability for the proposed use?", fields: ["Offered terms", "Sale or lease availability", "Seller availability", "Property availability", "Move-In / Availability Date", "Availability date", "Availability confirmation"] },
  { id: "walk", label: "Travel to the worksite", question: "Which worksite would staff reach, and how long is the walk or shuttle trip?", uses: ["employee"], fields: ["Walking distance", "Walking time", "Walk time", "Shuttle time", "Distance to worksite", "Distance to depot", "Pedestrian access", "Shuttle route", "Walking route"] },
  { id: "staff-hours", label: "Shift access", question: "Can staff enter and leave when shifts start and end?", uses: ["employee"], fields: ["Shift access", "Shift coverage", "Operating hours", "Hours of access", "Hours of operation", "24/7 access", "Available hours"] },
  { id: "emergency", label: "Emergency availability", question: "How quickly can the lot open, and are there blackout or event dates?", uses: ["defleet"], fields: ["Activation notice", "Notice period", "Blackout dates", "Event day restrictions", "Availability on notice", "Emergency access"] },
  { id: "daily", label: "Daily fleet access", question: "Can vehicles use the site around the clock within the operating area?", uses: ["offhail"], fields: ["24/7 access", "ODD status", "Within ODD", "Operating hours", "Hours of access", "Hours of operation", "Drive time to pit stop"] },
  { id: "parking", label: "Parking capacity", question: "How many spaces are available for the proposed use?", uses: ["employee", "offhail", "defleet"], fields: ["Parking Stall Qty", "Parking Qty", "Parking spaces", "Available parking spaces", "Parking capacity", "Number of stalls", "Parking Space", "Available stalls", "Parking stalls"] },
  { id: "charging", label: "Charging layout", question: "How many charging positions fit with access and circulation maintained?", uses: ["charging", "distributed"], fields: ["Charging Stall Qty", "Charging Qty", "Charger Count", "Charging stalls", "Usable stalls", "Spare parking stalls", "Layout assessment", "Charging layout"] },
  { id: "power", label: "Power path", question: "What power is available, and what evidence supports the utility timeline?", uses: ["charging", "distributed"], fields: ["Utility capacity letter", "Power availability", "Phase 1 Power (MW)", "Phase 2 Power (MW)", "Power (Avail / Req)", "Power", "Utility timeline", "Interconnection date", "Grid capacity"] },
  { id: "service", label: "Service space and bays", question: "Can the indoor space, bays and lifts support the maintenance operation?", uses: ["service"], fields: ["FD&R Stall Qty", "FDR Stall Qty", "Service Bays Qty", "Service bays", "Lifts", "Building SF", "Indoor area", "Warehouse area", "Clear height"] },
  { id: "entitlement", label: "Permitted use", question: "Does the existing permission cover the intended use or is there a documented approval path?", uses: ["charging", "service", "distributed"], fields: ["Zoning", "Entitlement path", "Permitting / Entitlement Status", "Permitted use", "Land use", "Land use status"] },
  { id: "cashflow", label: "Retained business income", question: "What income can the existing business retain after allocating space?", uses: ["distributed"], fields: ["Operating income", "Retained business income", "Business cash flow", "Net operating income", "Verified earnings", "Business financials", "Cash flow", "Cashflow"] },
  { id: "access", label: "Access and security", question: "Who controls the entrance and parking area, and what access is available?", fields: ["Site access", "Ingress/egress", "Security", "Access rights", "Public access", "Fencing", "Parking allowed?", "Shared access", "Site security"] },
  { id: "environment", label: "Flood exposure", question: "What does the flood check show for this location?", uses: ["charging", "service", "offhail", "defleet", "distributed"], fields: ["100-year flood zone", "Flood risk", "Flood zone", "Flood exposure", "Flood map determination"] },
  { id: "terms", label: "Commercial terms", question: "What price, rent or lease terms has the owner or provider supplied?", fields: ["Asking Price (Sale)", "Monthly Rent (Lease)", "Monthly rent", "Quoted rent", "Asking rent", "Asking price", "Rent per stall", "Asking Price per Sq Ft (Lease)", "All-in $/Charging Stall/Month", "Lease term", "Proposed cost"] },
  { id: "followup", label: "Open source question", question: "What verification did the source request?", fields: ["Outstanding verification", "Critical uncertainty", "Unresolved question", "Open verification"] },
  { id: "context", label: "Source observations", question: "What observations did the submitter or reviewer record?", fields: ["Source review disposition", "Handoff evidence", "Why you like the site / site details", "Reason for Status", "Additional Site Details", "Site Notes", "Review Notes", "Source observations"] },
  { id: "risk", label: "Recorded concern", question: "Which issue has the source identified for follow-up?", fields: ["Potential Concerns", "Risk", "Key Risk Flag", "Key issues / concerns", "Material blocker"] }
];

const usePatterns: [Use, RegExp][] = [
  ["employee", /\b(employee|staff|workforce|commuter)\b/],
  ["defleet", /\b(defleet|de fleet|emergency parking|emergency overflow)\b/],
  ["offhail", /\b(offhail|off hail|staging|daily parking)\b/],
  ["distributed", /\b(distributed|car wash|carwash|gas station|quick lube)\b/],
  ["charging", /\b(pit stop|pitstop|charging|dcfc)\b/],
  ["service", /\b(service center|service centre|service depot|maintenance|fd r|fdr)\b|^service$/]
];

export const screeningUseLabels: Record<Use,string> = {
  charging: "Charging pit stop", service: "Service center", offhail: "Daily off-hail parking",
  defleet: "Emergency defleet parking", distributed: "Distributed charging", employee: "Employee parking",
};

export function screeningUses(labels: string[]) {
  const useText = normalize(labels.join(" "));
  return usePatterns.filter(([,pattern]) => pattern.test(useText)).map(([use]) => use);
}

function normalize(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function usable(value: string) {
  return !!value.trim() && !/^(?:unknown|tbd|tbc|n\/?a|none supplied|not provided|not available yet|not recorded|not on file|pending confirmation|not started|[-—?]+)$/i.test(value.trim());
}

// Examine explicit rent labels in a property's retained excerpt. An omitted label
// provides no evidence that the original had a rent field or an unreadable image.
function hasRentGap(text: string) {
  const parts = text.split(/[\r\n;|]+/).map(part => part.trim()).filter(Boolean);
  const rentLabel = /^(?:(?:asking|base|monthly|annual|quoted)\s+)?rent(?:\s*\(lease\))?\s*:\s*(.*)$/i;
  const nextField = /^[a-z][\w /#&().-]{0,48}\s*:/i;
  const placeholder = /^(?:[-–—?]+|[$£€]|tbd|unknown|illegible|unreadable|not (?:legible|provided)|(?:see\s+)?(?:image|scan)(?:[- ]only)?)\.?$/i;
  return parts.some((part, index) => {
    const match = rentLabel.exec(part);
    if (!match) return false;
    const value = (match[1] || parts[index + 1] || "").trim();
    // A suite breakdown can itself be the continuation of a multiline quote.
    if (/^(suite|unit|option)\s+[\w-]+\s*:/i.test(value)) return false;
    return !value || (!match[1] && nextField.test(value))
      || placeholder.test(value.replace(/^\[|\]$|^\(|\)$/g, "").trim());
  });
}

export function rentExcerptsForReview(sources: AcquisitionSource[]) {
  return sources.filter(source => source.isCurrent && source.sourceSystem === "gmail"
    && source.recordKind === "lead" && hasRentGap(source.sourceText));
}

function asFact(source: AcquisitionSource, field: string, value: string): ScreeningFact {
  return {
    field, value: value.trim(), sourceKey: source.sourceKey, sourceUrl: source.sourceUrl,
    revision: source.revision, observedAt: source.observedAt, sourceUpdatedAt: source.sourceUpdatedAt,
    sourceSystem: source.sourceSystem, currency: source.facts.Currency?.trim().toUpperCase() || null
  };
}

function evidenceFor(rule: Requirement, sources: AcquisitionSource[]) {
  const aliases = rule.fields.map(normalize);
  const facts: ScreeningFact[] = [];
  for (const source of sources) {
    const fields = new Map(Object.entries(source.facts));
    if (rule.id === "location" && source.address) fields.set("Address", source.address);
    if (rule.id === "purpose" && !Array.from(fields.keys()).some(k => aliases.includes(normalize(k))) && source.uses.length) {
      fields.set("Intended Use", source.uses.join(", "));
    }
    for (const [field, value] of fields) {
      if (!aliases.includes(normalize(field)) || !usable(value)) continue;
      // Some imported price columns display zero for an empty input.
      if (rule.id === "terms" && source.sourceSystem === "sheets" && /^[$£€¥]?\s*0(?:[.,]0+)?$/.test(value.trim())) continue;
      facts.push(asFact(source, field, value));
    }
  }
  return facts.sort((a, b) => aliases.indexOf(normalize(a.field)) - aliases.indexOf(normalize(b.field)) || (b.sourceUpdatedAt ?? b.observedAt).localeCompare(a.sourceUpdatedAt ?? a.observedAt));
}

function issue(id: string, fact: ScreeningFact) {
  const value = fact.value.trim().toLowerCase();
  if (id === "risk") return !/^(none(?: flagged| identified| known| reported| noted)?|no(?: known)? (?:risks?|issues?|concerns?)(?: (?:currently|identified|noted|reported|at this time))?|low|no|green|clear)[.!]?$/.test(value);
  if (id === "availability") return /^(?:unavailable|withdrawn|sold|not (?:available|for sale|for lease))\b/.test(value);
  if (id === "entitlement") return /^(?:denied|prohibited|not permitted|not allowed|zoning denied)\b/.test(value);
  if (id === "environment") return /^(?:high(?: flood)? risk|high|floodway)$/i.test(value) || (normalize(fact.field) === "100 year flood zone" && /^(?:yes|inside|confirmed)$/.test(value));
  if (id === "charging" || id === "parking") return /^0(?:\.0+)?(?:\s+(?:stalls?|spaces?|chargers?))?$/.test(value);
  return ["access", "staff-hours", "daily", "emergency"].includes(id) && /^(?:prohibited|no access|not allowed|access denied)$/i.test(value);
}

function differs(facts: ScreeningFact[]) {
  // Only compare the same numeric field with the same explicit units. Two descriptions
  // of the same site or a first- and second-phase power figure can both be correct.
  const seen = new Map<string, { source: string; magnitude: number }>();
  for (const fact of facts) {
    const number = fact.value.trim().toLowerCase().match(/^([$£€¥]?)\s*(\d[\d,]*(?:\.\d+)?)\s*(mw|kw|amps?|stalls?|spaces?|sq\.?\s*ft|sf|m²|acres?|minutes?|min|days?)?$/);
    if (!number) continue;
    const isPrice = Boolean(number[1]) || /price|rent|cost/.test(normalize(fact.field));
    const key = [normalize(fact.field), number[1], number[3] || "", isPrice ? fact.currency : ""].join("|");
    const source = `${fact.sourceSystem}/${fact.sourceKey}`;
    const magnitude = Number(number[2].replaceAll(",", ""));
    const previous = seen.get(key);
    if (previous && previous.source !== source && previous.magnitude !== magnitude) return true;
    seen.set(key, { source, magnitude });
  }
  return false;
}

function isoDay(value?: string | null) {
  if (!value) return null;
  const match = value.trim().match(/^(\d{4}-\d\d-\d\d)(?:$|T\d\d:\d\d)/);
  if (!match) return null;
  const day = match[1];
  const parsed = new Date(day + "T00:00:00Z");
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day ? day : null;
}

function fifthBusinessDay(submission: string) {
  const due = new Date(submission + "T00:00:00Z");
  for (let count = 0; count < 5;) {
    due.setUTCDate(due.getUTCDate() + 1);
    if (due.getUTCDay() !== 0 && due.getUTCDay() !== 6) count++;
  }
  return due.toISOString().slice(0, 10);
}

type SlaStatus = "awaiting" | "due-today" | "overdue" | "reviewed" | "unknown" | "no-target" | "not-applicable";
type ReviewSla = { status: SlaStatus; submittedAt: string | null; dueDate: string | null; reviewedAt: string | null; activityAt: string | null; activity: string | null };

function reviewSla(site: AcquisitionSite, sources: AcquisitionSource[], asOf: string | Date): ReviewSla {
  // Import timestamps and regional "Date Shared" are not an intake submission.
  const qualified = sources.filter(s => s.recordKind === "lead" && s.reviewProgram === "us-internal-referral" && (s.sourceSystem === "asana" || s.sourceSystem === "manual"));
  const findDates = (rows: AcquisitionSource[], labels: string[]) => rows.flatMap(source => Object.entries(source.facts)
    .filter(([key]) => labels.includes(normalize(key)))
    .map(([, value]) => isoDay(value)).filter((v): v is string => !!v));
  const dates = ["submission date", "intake submission date", "submitted at"];
  const qualifiedAt = findDates(qualified, dates).sort()[0] ?? null;
  const submittedAt = qualifiedAt ?? findDates(sources, dates).sort()[0] ?? null;
  const reviewedAt = [...findDates(qualified.length ? qualified : sources, ["first review date", "first reviewed at"]),
    ...site.history.map(event => isoDay(event.at)).filter((v): v is string => !!v)]
    .filter(day => !submittedAt || day >= submittedAt).sort()[0] ?? null;
  const activities = sources.flatMap(source => {
    const activityAt = isoDay(source.facts["Handoff date"]);
    const activity = source.facts["Initial review activity"]?.trim();
    return activityAt && activity ? [{ activityAt, activity }] : [];
  }).sort((a, b) => a.activityAt.localeCompare(b.activityAt));
  const { activityAt, activity } = activities[0] ?? { activityAt: null, activity: null };
  const dueDate = site.recordKind === "lead" && qualifiedAt ? fifthBusinessDay(qualifiedAt) : null;
  const today = isoDay(typeof asOf === "string" ? asOf : Number.isFinite(asOf.getTime()) ? asOf.toISOString() : null);
  let status: SlaStatus;
  if (site.recordKind !== "lead") status = "not-applicable";
  else if (!qualified.length) status = "no-target";
  else if (reviewedAt) status = "reviewed";
  else if (!dueDate || !today) status = "unknown";
  else if (today > dueDate) status = "overdue";
  else if (today === dueDate) status = "due-today";
  else status = "awaiting";
  return { status, submittedAt, dueDate, reviewedAt, activityAt, activity };
}

export type ScreeningCriterion = { id: string; label: string; question: string; state: "missing" | "reported" | "flagged" | "conflicting"; evidence: ScreeningFact[] };

function assessRule(rule:Requirement,sources:AcquisitionSource[]):ScreeningCriterion {
  const evidence = evidenceFor(rule, sources);
  const state = differs(evidence) ? "conflicting" : evidence.some(f => issue(rule.id, f)) ? "flagged" : evidence.length ? "reported" : "missing";
  return { id: rule.id, label: rule.label, question: rule.question, state, evidence };
}

export function reportedOfferTerms(sources:AcquisitionSource[]) {
  return evidenceFor(requirements.find(rule => rule.id === "terms")!, sources);
}

// Physical observations can be useful before a reviewer chooses an operating use.
export function propertyResearchCriteria(site:AcquisitionSite):ScreeningCriterion[] {
  const sources=site.sources.filter(s=>s.isCurrent && s.recordKind!=="example");
  const uses=new Set(screeningUses([...site.uses,...sources.flatMap(s=>s.uses)]));
  const physical=new Set(["charging","power","service","entitlement","access","environment","parking","walk","staff-hours","emergency","daily"]);
  return requirements.filter(rule=>physical.has(rule.id)).flatMap(rule=>{
    const criterion=assessRule(rule,sources);
    const applicable=!rule.uses || rule.uses.some(use=>uses.has(use));
    return applicable || criterion.evidence.length ? [criterion] : [];
  });
}

export function screenAcquisition(site: AcquisitionSite, asOf: string | Date = new Date()) {
  const sources = site.sources.filter(s => s.isCurrent && s.recordKind !== "example");
  const uses = new Set(screeningUses([...site.uses, ...sources.flatMap(s => s.uses)]));
  const rules = requirements.filter(rule => !rule.uses || rule.uses.some(use => uses.has(use)));
  const criteria = rules.map(rule => assessRule(rule,sources));
  const conflict = criteria.find(c => c.state === "conflicting");
  const flag = criteria.find(c => c.state === "flagged");
  const optional = new Set(["risk", "context", "followup"]);
  const openQuestion = criteria.find(c => c.id === "followup")?.evidence[0]?.value;
  const gap = criteria.find(c => c.state === "missing" && !optional.has(c.id));
  const flaggedFact = flag?.evidence.find(f => issue(flag.id, f));
  const strongestFact = flaggedFact ??
    criteria.find(c => c.state === "reported" && !["purpose", "location", "risk", "context", "followup"].includes(c.id))?.evidence[0] ??
    criteria.find(c => c.id === "context")?.evidence[0] ?? criteria.find(c => c.id === "location")?.evidence[0] ?? criteria.find(c => c.state === "reported")?.evidence[0] ?? null;
  const uncertainty = conflict ? `Reconcile the source values for ${conflict.label.toLowerCase()}.` :
    openQuestion ? openQuestion :
    flag && flaggedFact ? `Verify the reported concern “${flaggedFact.value}” and whether it affects this use.` :
    uses.size === 0 ? "Clarify the intended operating use before applying asset-specific checks." :
    gap?.question ?? "Confirm the reported facts and their suitability for this use.";
  // An optional risk note isn't required evidence. A conflict still has sources to inspect.
  const applicable = criteria.filter(c => !optional.has(c.id));
  return { criteria, strongestFact, uncertainty, coverage: { reported: applicable.filter(c => c.evidence.length > 0).length, total: applicable.length }, sla: reviewSla(site, sources, asOf) };
}

export type ScreeningUse = Use;

// These sources guide the next research step. They do not change suitability or
// imply that the property meets a criterion.
const verificationSources: Record<string,string> = {
  location:"Assessor parcel record or a dated site survey",
  availability:"Written confirmation from the owner or authorized representative",
  walk:"A measured pedestrian route or a documented shuttle timetable",
  "staff-hours":"Operator access agreement and the applicable shift schedule",
  emergency:"Operator agreement showing activation notice and blackout dates",
  daily:"Access agreement and operating-area map for the relevant hours",
  parking:"Measured parking plan and written rights for the required spaces and hours",
  charging:"Measured layout with circulation paths and the rights to use each area",
  power:"Utility service letter stating capacity, scope and delivery date",
  service:"Dated floor plan or tour measurements of service bays, lifts and clearances",
  entitlement:"Planning authority record for the proposed operating use",
  cashflow:"Dated operating statements and the effect of the proposed conversion",
  access:"Recorded access rights and a site walk covering entrances and alternate routes",
  environment:"Flood mapping and a survey of exposed access routes and equipment",
  terms:"Dated offer or term sheet from the owner or authorized representative",
};

export function referralUseAssessment(site: AcquisitionSite, use: AssessmentUse) {
  const sources = site.sources.filter(source => source.isCurrent && source.recordKind === "lead");
  return useChecks[use].map(check => ({ ...check, ...assessRule(check,sources) }));
}

export function verificationChecklist(use: Use) {
  const original = requirements.filter(rule=>verificationSources[rule.id] && (!rule.uses || rule.uses.includes(use)))
    .map(rule=>({id:rule.id,label:rule.label,question:rule.question,nextSource:verificationSources[rule.id]}));
  const byId = new Map(original.map(check => [check.id, check]));
  for (const {id,label,question,nextSource} of useChecks[assessmentUse(use)]) {
    if (!byId.has(id)) byId.set(id,{id,label,question,nextSource});
  }
  return [...byId.values()];
}
