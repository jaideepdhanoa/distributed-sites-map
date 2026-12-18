import type { Sql } from "@/lib/actions/db";
import { courtFromWaiting, NO_VALUE, stageLabel, suggestStage } from "../nda";
import { PROTECTED_SITE_ID, type MirrorPlan, type SheetTable } from "./mirror";
import { sameWorkbookCell } from "./site";
import { NDA_ID } from "./vocab";

export const NDA_REGISTER = "NDA Register";
// Load the complete register, including formula and notes columns, so that a new
// agreement can never land on a partly occupied or pre-filled row.
export const NDA_HEADERS = [
  "NDA ID", "Counterparty firm", "Counterparty person", "Scope", "Site IDs",
  "NDA status", "NDA form", "NDA waiting on", "NDA opened date", "NDA sent date",
  "NDA last action date", "NDA waiting-on since date", "NDA executed date",
  "NDA gates", "Days open", "Days in current court", "Source", "Notes",
] as const;

type Header = typeof NDA_HEADERS[number];

export type NdaMirrorRow = {
  nda_id: string;
  stage: string;
  status: string;
  waiting_on: string;
  court: string;
  since_day: string | null;
  last_action_date: string | null;
  covered_refs: string[];
  firm: string | null;
  scope: string | null;
  opened_day: string | null;
  executed_day: string | null;
};

/** Same state and create-event identity as the register API, including closed agreements.
 * Never infer a signature date from a subsequent edit or owner assignment. */
export async function loadNdaMirrorRows(sql: Sql): Promise<NdaMirrorRow[]> {
  const result = await sql.query<NdaMirrorRow>(
    `SELECT n.nda_id, n.stage, n.status, n.waiting_on, n.court,
            to_char(n.court_since AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS since_day,
            n.last_action_date, n.covered_refs,
            c.payload->>'counterparty_firm' AS firm, c.payload->>'scope' AS scope,
            CASE WHEN c.payload->>'stage' = 'requested' THEN left(c.payload->>'at', 10) END AS opened_day,
            e.executed_day
     FROM nda_state n
     LEFT JOIN events c ON c.entity_type = 'nda' AND c.entity_id = n.nda_id AND c.payload->>'action' = 'create'
     LEFT JOIN (
       SELECT entity_id, min(left(payload->>'at', 10)) AS executed_day
       FROM events WHERE entity_type = 'nda' AND payload->>'stage' = 'executed'
         AND (payload->>'action' = 'create' OR payload->>'last_action' = 'Status set to executed')
       GROUP BY entity_id
     ) e ON e.entity_id = n.nda_id
     ORDER BY n.nda_id`,
  );
  return result.rows;
}

const waitingLabels: Record<string, string> = { us: "Moove", them: "Counterparty", seller: "Seller", none: NO_VALUE };

/** Sheets returns calendar dates as unformatted serials or literal ISO dates.
 * Keep the tracker's source day. A later ingestion or court change is not an action date. */
function actionDay(raw: string | null): string | null {
  const value = raw?.trim() || "";
  if (/^\d{5}(?:\.\d+)?$/.test(value)) {
    const day = Math.floor(Number(value));
    if (day > 20000 && day < 80000) {
      return new Date(Date.UTC(1899, 11, 30) + day * 86400000).toISOString().slice(0, 10);
    }
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const time = Date.parse(value + "T00:00:00Z");
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? value : null;
}

export function planNdaMirror(table: SheetTable, records: NdaMirrorRow[]): MirrorPlan {
  if (table.title !== NDA_REGISTER) throw new Error("Wrong NDA mirror destination.");
  const plan: MirrorPlan = { changes: [], skippedProtected: 0, unmatched: [], appended: 0, refused: [], held: [] };
  const headers = table.headers.map(h => h.trim().toLowerCase());
  const column = (name: Header) => {
    const key = name.toLowerCase();
    const index = headers.indexOf(key);
    if (index < 0 || index !== headers.lastIndexOf(key)) throw new Error("Missing or ambiguous NDA header: " + name);
    return index;
  };
  NDA_HEADERS.forEach(column);
  const existing = new Map<string, SheetTable["rows"][number]>();
  let lastRow = table.headerRow;
  for (const row of table.rows) {
    lastRow = Math.max(lastRow, row.row);
    const id = row.cells[column("NDA ID")]?.trim().toUpperCase();
    if (!id) continue;
    if (existing.has(id)) throw new Error("Duplicate agreement ID in NDA Register.");
    existing.set(id, row);
  }
  const seen = new Set<string>();
  for (const state of records) {
    const id = state.nda_id;
    if (!NDA_ID.test(id) || seen.has(id)) throw new Error("Invalid or duplicate agreement in tracker.");
    seen.add(id);
    const prior = existing.get(id);
    const cell = (h: Header) => prior?.cells[column(h)]?.trim() || "";
    const refs = state.covered_refs.join(", ");
    if ([cell("Site IDs"), cell("Scope"), refs, state.scope || ""].some(v => v.toUpperCase().includes(PROTECTED_SITE_ID))) {
      plan.skippedProtected++;
      continue;
    }
    // A dossier edit with no corresponding baseline is not evidence of a mint.
    if (!prior && !(state.firm && state.scope)) throw new Error("Tracker entry has no register row or create event.");
    // Hold the whole agreement before planning any fields. A stale overlay
    // could otherwise clear a newer waiting party while preserving its date.
    const trackerDay = actionDay(state.last_action_date);
    const current = cell("NDA last action date");
    const registerDay = actionDay(current);
    if (!trackerDay || (current && (!registerDay || registerDay > trackerDay))) {
      plan.held.push({ id, header: "NDA last action date" });
      continue;
    }
    const row = prior?.row ?? ++lastRow;
    const put = (header: Header, after: string, clear = false) => {
      const index = column(header);
      if (!after && !clear) return;
      if (prior?.formulas?.[index]?.trim().startsWith("=")) return;
      const before = cell(header);
      if (sameWorkbookCell(before, after)) return;
      plan.changes.push({ sheet: NDA_REGISTER, row, column: index + 1, header, id, before, after });
    };
    if (!prior) {
      plan.appended++;
      put("NDA ID", id);
      put("Counterparty firm", state.firm!);
      put("Scope", state.scope!);
      put("NDA opened date", state.opened_day || "");
    }
    if (!cell("Site IDs")) put("Site IDs", refs);
    // An explicit structured stage/court takes precedence over an older free-text
    // label. Preserve explanatory labels when they describe the same state.
    const status = state.status || cell("NDA status");
    if (state.stage && (!status || suggestStage(status) !== state.stage)) put("NDA status", stageLabel(state.stage));
    else put("NDA status", state.status);
    const waiting = state.waiting_on || cell("NDA waiting on");
    if (state.court === "none") put("NDA waiting on", NO_VALUE);
    else if (state.court && (!waiting || courtFromWaiting(waiting) !== state.court)) put("NDA waiting on", waitingLabels[state.court]);
    else put("NDA waiting on", state.waiting_on);
    put("NDA last action date", trackerDay);
    put("NDA waiting-on since date", state.court === "none" ? "" : state.since_day || "", state.court === "none");
    if (!cell("NDA executed date")) put("NDA executed date", state.executed_day || "");
  }
  return plan;
}
