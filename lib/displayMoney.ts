/**
 * One display rule for dollar totals.
 * Compact figures use $2.1M / $2.95M / $699K. Full figures use $2,100,000.
 * Totals never show cents. Per-charge rates keep their own formatter.
 */

export function plainDollars(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "";
  const sign = value < 0 ? "-" : "";
  return `${sign}$${Math.round(Math.abs(value)).toLocaleString("en-US")}`;
}

export function compactDollars(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "";
  const sign = value < 0 ? "-" : "";
  const number = Math.abs(value);
  if (number >= 1_000_000) {
    const shown = number / 1_000_000;
    const digits = shown >= 10 ? 1 : 2;
    const text = shown.toFixed(digits).replace(/\.0+$/, "").replace(/(\.\d)0$/, "$1");
    return `${sign}$${text}M`;
  }
  if (number >= 10_000) {
    const thousands = Math.round(number / 1000);
    if (Math.abs(number - thousands * 1000) <= 500) return `${sign}$${thousands.toLocaleString("en-US")}K`;
  }
  return plainDollars(value);
}

const COMPACT_MILLIONS = /\$(\d+(?:\.\d+)?)M\b/g;
const DOLLAR_AMOUNT = /\$(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?/g;

/** Drop cents from a dollar string and trim trailing zeros on millions. */
export function normalizeMoneyText(text: string): string {
  if (!text || !text.includes("$")) return text;
  const millions = text.replace(COMPACT_MILLIONS, (_, raw: string) => compactDollars(Number(raw) * 1_000_000));
  return millions.replace(DOLLAR_AMOUNT, (match, whole: string, fraction: string | undefined, offset: number, source: string) => {
    if (source.slice(offset + match.length, offset + match.length + 1) === "M") return match;
    const amount = Number(whole.replace(/,/g, "")) + (fraction ? Number(fraction) : 0);
    if (!Number.isFinite(amount)) return match;
    if (Math.abs(amount) < 1000 && fraction) return match;
    return plainDollars(amount);
  });
}

export const EMPTY_PHRASE = "Not on file";

const EMPTY_ALIASES = new Set([
  "",
  "—",
  "-",
  "–",
  "Current ask unknown",
  "Not estimated",
  "No reading on file",
  "No count on file",
  "Not on file",
]);

export function isEmptyPhrase(value: unknown): boolean {
  return EMPTY_ALIASES.has(String(value ?? "").trim());
}
