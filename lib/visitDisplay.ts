type VisitLine = { at?: string; summary?: string; person?: string; type?: string };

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

export function contactFromComms(rows: VisitLine[]): { name: string; email: string } | null {
  const named = rows.find((row) => (row.person || "").trim());
  if (!named?.person) return null;
  const email = rows.map((row) => row.summary || "").join(" ").match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0] || "";
  return { name: named.person.trim(), email };
}
