import type { DealProps } from "./types";

const LAYOUT_RESTATEMENT = /per charge|\$\s?\d|stalls?|utility|saved (?:working )?layout|higher power|base\s*\/|conditional fit/i;
const SCREENING_ONLY = /^(?:not screened yet\.?|county check confirmed\b.*)$/i;
const MEASUREMENT_ONLY = /\b\d+(?:\.\d+)?\s*(?:ac|acre|acres|sq\.?\s*ft)\b/i;

/** A filed reason the site is attractive. Layout, cost, and screening restatements are left out. */
export function attractivenessLine(...candidates: Array<string | null | undefined>) {
  for (const candidate of candidates) {
    const text = (candidate || "").replace(/\s+/g, " ").trim();
    if (!text || SCREENING_ONLY.test(text)) continue;
    const layoutHits = text.match(new RegExp(LAYOUT_RESTATEMENT, "gi"))?.length ?? 0;
    if (layoutHits >= 1) continue;
    if (MEASUREMENT_ONLY.test(text) && text.length < 80) continue;
    return text;
  }
  return "";
}

function filedText(value?: string | null) {
  const text = (value || "").replace(/\s+/g, " ").trim();
  if (!text || text === "—" || text === "-" || /^not on file$/i.test(text)) return "";
  return text;
}

const NEXT_ACTION_BLOCKER = /^(?:we owe a reply|awaiting (?:a )?reply|our-side diligence|nda execution|awaiting package)$/i;

export function decisionRisk(deal: DealProps & { biggest_gap?: string }) {
  const chip = deal.chips?.find((item) => item.family === "biggest_gap");
  const blocker = filedText(deal.stage_blocker);
  const filed = [
    chip?.note,
    deal.biggest_gap,
    deal.charging?.fitReview?.next,
    NEXT_ACTION_BLOCKER.test(blocker) ? "" : blocker,
    deal.charging?.decisionLayouts?.preferred?.condition,
    chip?.label,
  ].map(filedText).find(Boolean);
  return filed || "";
}

export function earningsConflictNote(figures: Array<{ label: string; value: string }>) {
  const known = figures.filter((item) => {
    const value = item.value.replace(/\s+/g, " ").trim();
    if (!value) return false;
    const amount = Number(value.replace(/[^\d.-]/g, ""));
    return Number.isFinite(amount) && amount !== 0;
  });
  const distinct = new Set(known.map((item) => item.value.replace(/[^\d.-]/g, "")));
  if (distinct.size < 2) return "";
  const parts = known.map((item) => item.label + " " + item.value);
  const joined = parts.length === 2 ? parts.join(" and ") : parts.join("; ");
  const stay = parts.length === 2 ? "Both stay on file with their sources." : "Each stays on file with its source.";
  return joined + " disagree. " + stay;
}

export function decisionNext(deal: DealProps) {
  return (deal.opportunityReview?.primary.next || deal.next_step || "").replace(/\s+/g, " ").trim();
}

export function layoutTitle(stalls: number, title: string) {
  const clean = title.replace(/\s+/g, " ").trim();
  const withoutCount = clean
    .replace(new RegExp("^" + stalls + "\\s*(?:stalls?)?\\s*[·.\\-:]\\s*", "i"), "")
    .replace(new RegExp("^" + stalls + "\\s+", "i"), "")
    .replace(/^in\s+/i, "");
  return withoutCount || clean;
}

export function layoutLabel(stalls: number, title: string) {
  return stalls + " stalls · " + layoutTitle(stalls, title);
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
function collapseRepeats(text: string) {
  const seen = new Set<string>();
  return text.split(/(?<=[.!?])\s+/).filter((part) => {
    const key = part.replace(/\s+/g, " ").trim().toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  }).join(" ");
}

export function savedLayoutNote(condition: string, reason: string, priced: boolean) {
  const note = condition.trim();
  const review = reason.trim();
  if (priced) return collapseRepeats(note);
  if (review && note && review.toLowerCase().includes(note.toLowerCase())) return collapseRepeats(review);
  return collapseRepeats([note, review].filter(Boolean).join(" "));
}
