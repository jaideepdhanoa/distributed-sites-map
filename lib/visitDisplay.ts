type VisitLine = { at?: string; summary?: string; person?: string; type?: string; email?: string };

/** The activity sentence that best records a visit. Display only. */
export function visitDisplayNote(activity: VisitLine[] = [], comms: VisitLine[] = []): string {
  const lines = [
    ...activity.map((item) => ({
      at: item.at || "",
      person: item.person || "",
      text: item.summary || "",
      visit: item.type === "visit" || /\bvisit\b/i.test(item.summary || ""),
    })),
    ...comms.map((item) => ({
      at: item.at || "",
      person: item.person || "",
      text: item.summary || "",
      visit: /\bvisit\b/i.test(item.summary || ""),
    })),
  ].filter((line) => line.visit && line.text.trim());
  if (!lines.length) return "";
  const strength = (text: string) =>
    (/\bconfirm/i.test(text) ? 4 : 0)
    + (/\b\d{1,2}:\d{2}\b|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{1,2}\b/i.test(text) ? 2 : 0);
  lines.sort((left, right) => strength(right.text) - strength(left.text) || right.at.localeCompare(left.at));
  const best = lines[0];
  const sentence = best.text.split(/(?<=[.!?])\s+/).find((part) => /\bvisit\b/i.test(part)) || best.text;
  const clipped = sentence.length > 240 ? `${sentence.slice(0, 237).trim()}…` : sentence.trim();
  return [best.person, clipped].filter(Boolean).join(" · ");
}

export function contactFromComms(rows: VisitLine[]): { name: string; email: string; phone: string } | null {
  const named = rows.find((row) => (row.person || "").trim());
  const text = rows.map((row) => [row.summary, row.person].filter(Boolean).join(" ")).join(" ");
  const stored = rows.map((row) => row.email || "").find((value) => /@/.test(value)) || "";
  const email = stored || text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0] || "";
  const phone = text.match(/(?:\+?1[\s.-]?)?(?:\(?\d{3}\)?[\s.-]?)\d{3}[\s.-]?\d{4}/)?.[0] || "";
  if (!named?.person && !email && !phone) return null;
  return { name: named?.person?.trim() || "", email, phone };
}

function askAmount(text: string) {
  const patterns = [
    /(?:asking(?:\s+price)?|ask(?:ing)?|listed(?:\s+at)?|priced(?:\s+at)?|offer(?:ed)?(?:\s+at)?)\s*(?:is|of|at|to)?\s*\$\s?([\d,]+(?:\.\d+)?)\s*(million|m\b)?/i,
    /(?:price|priced)\s*(?:is|of|at|to|reduced to|now)?\s*\$\s?([\d,]+(?:\.\d+)?)\s*(million|m\b)?/i,
    /\$\s?([\d,]+(?:\.\d+)?)\s*(million|m\b)?\s*(?:asking|ask|asking price|flyer price|price)\b/i,
  ];
  for (const sentence of text.split(/(?<=[.!?])\s+/)) {
    if (/\b(upgrade|utility|construction|build cost|power quote|price reduction|reduced by)\b/i.test(sentence) && !/\basking\b/i.test(sentence)) continue;
    if (/\b(?:price|asking|ask|flyer|package)\b/i.test(sentence)) {
      const loose = sentence.match(/\$\s?([\d,]+(?:\.\d+)?)\s*(million|m\b)\b/i);
      if (loose) {
        const raw = Number(loose[1].replace(/,/g, ""));
        if (Number.isFinite(raw) && raw > 0) return raw * 1_000_000;
      }
    }
    for (const pattern of patterns) {
      const match = sentence.match(pattern);
      if (!match) continue;
      const raw = Number(match[1].replace(/,/g, ""));
      if (!Number.isFinite(raw) || raw <= 0) continue;
      const million = /million|^m$/i.test(match[2] || "");
      if (!million && raw < 100_000) continue;
      return million ? raw * 1_000_000 : raw;
    }
  }
  return null;
}

function namedDate(text: string, fallbackYear = "") {
  const iso = text.match(/(\d{4}-\d{2}-\d{2})/);
  if (iso) return iso[1];
  const named = text.match(/\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+(\d{1,2})(?:,?\s+(\d{4}))?/i);
  if (!named) return "";
  const months: Record<string, string> = { jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06", jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12" };
  const month = months[named[1].slice(0, 3).toLowerCase()];
  const year = named[3] || fallbackYear;
  if (!month || !/^\d{4}$/.test(year)) return "";
  return year + "-" + month + "-" + named[2].padStart(2, "0");
}

function commsDate(row: { at?: string; at_iso?: string; at_text?: string; summary?: string }) {
  for (const stamp of [row.at_iso, row.at, row.at_text]) {
    const found = namedDate(stamp || "");
    if (found) return found;
  }
  return namedDate(row.summary || "", (row.at || row.at_iso || "").slice(0, 4));
}

type CommsAskRow = VisitLine & { asks_made?: string; at?: string; at_iso?: string; at_text?: string };

/** Every distinct broker-stated ask named beside asking language. Other dollar figures stay out. */
export function brokerAsksFromComms(rows: CommsAskRow[]): { amount: number; source: string; date: string }[] {
  const found: { amount: number; source: string; date: string }[] = [];
  for (const row of rows) {
    const text = [row.summary, row.asks_made].filter(Boolean).join(" ");
    const amount = askAmount(text);
    if (amount == null || amount < 100_000) continue;
    if (found.some((item) => item.amount === amount)) continue;
    const flyer = /\bflyer\b|\bdata sheet\b/i.test(text);
    found.push({ amount, source: [flyer ? "Flyer data-sheet price" : "", row.person, "broker email"].filter(Boolean).join(" · ") || "Broker email", date: commsDate(row) });
  }
  return found;
}

/** A broker-stated ask named beside asking language. Other dollar figures in the same note stay out. */
export function brokerAskFromComms(rows: CommsAskRow[]): { amount: number; source: string; date: string } | null {
  return brokerAsksFromComms(rows)[0] || null;
}

/** Date of the activity row that names this amount, when the quote itself has no date. */
export function commsDateForAmount(rows: CommsAskRow[], amount: number): string {
  const plain = String(Math.round(amount));
  const grouped = Math.round(amount).toLocaleString("en-US");
  const millions = amount >= 1_000_000 && amount % 100_000 === 0 ? String(amount / 1_000_000).replace(/\.0$/, "") : "";
  for (const row of rows) {
    const text = [row.summary, row.asks_made].filter(Boolean).join(" ");
    const named = text.includes(plain) || text.includes(grouped) || (millions && new RegExp("\\$\\s?" + millions + "\\s*(?:million|m)\\b", "i").test(text));
    if (!named) continue;
    const date = commsDate(row);
    if (date) return date;
  }
  return "";
}
