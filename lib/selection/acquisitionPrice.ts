import { headlineLayout } from "../charging/headlineLayout.ts";
import { sourceDate } from "../decisionCopy.ts";
import { shownPriceSource, listingHref } from "../format.ts";
import type { DealProps } from "../types";

export type PriceKind = "property" | "restricted" | "package" | "historical" | "withdrawn" | "scenario";
export type PriceFact = {
  value: number; kind: PriceKind; label: string; source: string | null; date: string | null;
  validation: string; origin: "record" | "workbook" | "research" | "planning";
};
type PriceSite = Partial<Pick<DealProps, "selectionResearch" | "opportunityReview" | "purchase" | "charging" |
  "asking_price_scope" | "asking_price_as_of" | "asking_price_previous" |
  "listing_removed" | "asking_price" | "asking_price_display" | "asking_price_source" | "listing_url" | "source_line" | "broker" | "firm">>
  & {stage?:string | null; stage_group?:string | null; brokerAsk?: { amount: number; source: string; date: string } | null; brokerAsks?: { amount: number; source: string; date: string }[]};

function planningKind(label: string): PriceKind {
  if (/illustrative|allocation|assum|hypothetical/i.test(label)) return "scenario";
  if (/recorded sale|historical|proxy/i.test(label)) return "historical";
  if (/withdrawn|escrow/i.test(label)) return "withdrawn";
  if (/package|portfolio/i.test(label)) return "package";
  if (/investment real estate/i.test(label)) return "restricted";
  if (/broker flyer|asking price for the property|whole.property ask/i.test(label)) return "property";
  return "scenario";
}

function researchKind(scope: string): PriceKind {
  if (/bundle|portfolio/i.test(scope)) return "package";
  if (/archived/i.test(scope)) return "withdrawn";
  if (/business only|leasehold|tenant|investment|limited unit|scope restricted/i.test(scope)) return "restricted";
  return "property";
}

export function acquisitionPrice(d: PriceSite) {
  const research = d.selectionResearch;
  const option = d.opportunityReview?.primary;
  const unavailable = d.listing_removed || d.stage_group === "dropped" || /^dropped\b/i.test(d.stage || "") ||
    ["Watch availability","Archive listing","Off-market prospect","Dropped"].includes(option?.disposition ?? "");
  const facts: PriceFact[] = [];
  const recordedScope = d.asking_price_scope;
  const quoteDate = d.asking_price_as_of;
  const prior = Number(String(d.asking_price_previous ?? "").replace(/[$,]/g, ""));
  // Only the two derived copies of the prior Pipeline value can be stale.
  // Other research, reviewed inputs and saved cases retain independent meaning.
  function superseded(value?: number | null, date?: string | null) {
    return !!quoteDate && !!recordedScope && d.asking_price != null && prior > 0 &&
      value === prior && value !== d.asking_price && (!date || (/^\d{4}-\d{2}-\d{2}$/.test(date) && date < quoteDate));
  }
  function add(value: number | null | undefined, kind: PriceKind, label: string, origin: PriceFact["origin"],
    url?: string | null, date?: string | null, validation = "") {
    if (value == null || !Number.isFinite(value) || value < 0) return;
    // A workbook may repeat the modeled share of a package in an asking-price cell.
    // Keep the reviewed meaning of that amount when the same site row is mirrored.
    if (origin === "workbook" || origin === "record" || (origin === "research" && research?.basis === "Workbook asking price")) {
      const reviewed = facts.find(f => f.origin === "planning" && f.value === value);
      if (reviewed) kind = reviewed.kind;
    }
    if (unavailable && (kind === "property" || kind === "restricted" || kind === "package")) kind = "withdrawn";
    facts.push({value, kind, label, origin, source: listingHref(url) || null, date:date || null, validation});
  }
  const scope = research?.scope ?? "";
  const kind = research?.basis === "Public whole-property ask" ? "property" : researchKind(scope);
  for (const input of d.opportunityReview?.planningInputs ?? []) {
    if (input.kind === "Price") {
      const datedMatch = research?.quote === input.value && research.source === input.source;
      add(input.value, input.priceKind ?? planningKind(input.label), input.label, "planning", input.source,
        input.asOf ?? (datedMatch ? research.reviewedOn : null), input.validation);
    }
  }
  if (research?.quote != null && !(research.basis === "Workbook asking price" && superseded(research.quote, research.reviewedOn))) {
    const type = research.basis === "Public quote; scope restricted or unresolved" && kind === "property" ? "restricted" : kind;
    const label = research.basis === "Public whole-property ask" ? "Property asking price" :
      research.basis === "Workbook asking price" ? "Workbook asking price" : scope || research.basis;
    add(research.quote, type, label, "research", research.source, research.reviewedOn, research.check);
  }
  const recordedSource = shownPriceSource(d as DealProps);
  const recordedKind: PriceKind = recordedScope === "package" ? "package"
    : recordedScope && recordedScope !== "property" ? "restricted"
    : recordedScope === "property" && quoteDate && research?.quote == null && kind !== "withdrawn" ? "property"
    : research && research.quote == null ? "scenario" : kind;
  add(d.asking_price, recordedKind, recordedSource || "Pipeline asking price", "record", d.listing_url, quoteDate);
  const brokerAsks = d.brokerAsks?.length ? d.brokerAsks : d.brokerAsk?.amount ? [d.brokerAsk] : [];
  for (const ask of brokerAsks) add(ask.amount, "property", ["Broker-stated ask", ask.source].filter(Boolean).join(" · "), "research", null, ask.date);
  if (!superseded(d.purchase?.inputs?.ask, d.purchase?.inputs?.checked)) {
    add(d.purchase?.inputs?.ask, recordedKind, "Workbook asking price", "workbook", option?.evidence, d.purchase?.inputs?.checked);
  }
  const quotes = facts.filter(f => f.kind === "property" || f.kind === "restricted" || f.kind === "package");
  const unique = quotes.filter((f,i) => quotes.findIndex(other => other.value === f.value) === i);
  const conflict = unique.length > 1;
  // A matching amount alone cannot turn a leasehold into a property purchase.
  const restricted = recordedScope && recordedScope !== "property"
    ? quotes.find(f => f.origin === "record" && f.value === d.asking_price) : undefined;
  const selected = restricted && !conflict ? { ...restricted, kind: recordedKind } : unique[0];
  const primary = (selected?.label === "Workbook asking price" && recordedSource && selected.value === d.asking_price
    ? {...selected,label:recordedSource,source:selected.source || listingHref(d.listing_url) || null} : selected) ?? facts.find(f => f.kind === "withdrawn") ?? facts.find(f => f.kind === "historical");
  const comparable = primary?.kind === "property" && !conflict ? primary.value : null;
  return { facts, primary, comparable, conflict, unique };
}

const money = (value: number) => value.toLocaleString("en-US",{style:"currency",currency:"USD",maximumFractionDigits:0});

function sourceName(source: string | null) {
  if (!source) return "";
  try {
    const host = new URL(source).hostname.replace(/^www\./, "");
    return host || source;
  } catch {
    return source;
  }
}

function factsHaveNoScope(d: PriceSite) {
  return Boolean(d.selectionResearch && d.selectionResearch.quote == null);
}

export function askingView(d: PriceSite) {
  const {primary, comparable, conflict, unique} = acquisitionPrice(d);
  const modeled = d.charging?.workingLayout ? d.charging.workingLayout.ledger :
    headlineLayout(d.charging?.preliminary,d.charging?.utility?.key)?.ledger;
  const modelNote = modeled?.terms === "purchase" && (conflict || modeled.inputs.price !== primary?.value)
    ? "Model uses " + money(modeled.inputs.price) + " · " + modeled.priceBasis : "";
  if (conflict) {
    const label = ["Conflicting quotes", modelNote].filter(Boolean).join(" · ");
    const amount = unique.map(f => money(f.value)).join(" / ");
    const sourced = unique.map(f => [money(f.value), f.label, sourceName(f.source), sourceDate(f.date)].filter(Boolean).join(" · ")).join(" / ");
    return {amount, label, text: amount + " · " + label, url: null, comparable, detail: sourced};
  }
  if (!primary) {
    if (d.brokerAsk?.amount) {
      const amount = money(d.brokerAsk.amount);
      const label = ["Broker-stated ask", d.brokerAsk.source, sourceDate(d.brokerAsk.date), modelNote].filter(Boolean).join(" · ");
      return {amount, label, text: amount + " · " + label, url:null, comparable, detail:label};
    }
    const raw = factsHaveNoScope(d) ? null : d.asking_price_display?.trim();
    const amount = raw && raw !== "—" ? raw : "Current ask unknown";
    const text = [amount,modelNote].filter(Boolean).join(" · ");
    return {amount, label:modelNote, text, url:null, comparable, detail:text};
  }
  const historical = primary.kind === "historical";
  const amount = historical ? "Current ask unknown" : money(primary.value);
  const qualifiers: Partial<Record<PriceKind,string>> = {withdrawn:"Last advertised",historical:"Last sale",package:"Package price",restricted:"Restricted offer"};
  const qualifier = qualifiers[primary.kind];
  const label = [historical ? "Last sale " + money(primary.value) : qualifier, primary.label, sourceDate(primary.date), modelNote].filter(Boolean).join(" · ");
  const text = [amount, label].filter(Boolean).join(" · ");
  const detail = [text, sourceDate(primary.date), primary.validation].filter(Boolean).join(" · ");
  return {amount, label, text, url:primary.source, comparable, detail};
}
