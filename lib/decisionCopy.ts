import type { DealProps } from "./types";

const LAYOUT_RESTATEMENT = /per charge|\$\s?\d|stalls?|utility|saved (?:working )?layout|higher power|base\s*\/|conditional fit/i;
const PLACE_FACT = /location|corridor|frontage|acre|parcel|operator|lease|traffic|highway|corner lot|lot size|open land|tenant|owner/i;

/** A filed reason the site is attractive. Layout and cost restatements are left out. */
export function attractivenessLine(...candidates: Array<string | null | undefined>) {
  for (const candidate of candidates) {
    const text = (candidate || "").replace(/\s+/g, " ").trim();
    if (!text) continue;
    const layoutHits = text.match(new RegExp(LAYOUT_RESTATEMENT, "gi"))?.length ?? 0;
    if (layoutHits >= 2 && !PLACE_FACT.test(text)) continue;
    if (layoutHits >= 1 && /per charge/i.test(text) && !PLACE_FACT.test(text)) continue;
    return text;
  }
  return "";
}

export function decisionRisk(deal: DealProps) {
  const chip = deal.chips?.find((item) => item.family === "biggest_gap");
  return (chip?.note || deal.charging?.fitReview?.next || chip?.label || "").replace(/\s+/g, " ").trim();
}

export function decisionNext(deal: DealProps) {
  return (deal.opportunityReview?.primary.next || deal.next_step || "").replace(/\s+/g, " ").trim();
}

export function layoutLabel(stalls: number, title: string) {
  const clean = title.replace(/\s+/g, " ").trim();
  const withoutCount = clean.replace(new RegExp("^" + stalls + "\\s*(?:stalls?)?\\s*[·.\\-:]\\s*", "i"), "");
  return stalls + " stalls · " + (withoutCount || clean);
}

export function depotComparison(base: number | null, high: number | null, depot: number | null, money: (value: number) => string) {
  if (depot == null) return "—";
  if (base == null && high == null) return "Unpriced";
  const side = (value: number | null, label: string) => value == null ? "" : (value < depot ? "Below" : "At or above") + " " + label;
  return [side(base, "base"), side(high, "higher"), money(depot)].filter(Boolean).join(" · ");
}

export function sourceDate(date?: string | null) {
  const text = (date || "").trim();
  return text || "date not recorded";
}

/** Show a saved-layout note once when the review reason already repeats the condition. */
export function savedLayoutNote(condition: string, reason: string, priced: boolean) {
  const note = condition.trim();
  const review = reason.trim();
  if (priced) return note;
  if (review && note && review.includes(note)) return review;
  return [note, review].filter(Boolean).join(" ");
}
