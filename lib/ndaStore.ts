import { actionsEnabled, withSql, type Sql } from "@/lib/actions/db";
import { presentQueue, stageLabel, type NdaAgreement, type NdaQueueItem, type NdaStateRow } from "@/lib/nda";

function missingRelation(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && (error as { code?: string }).code === "42P01");
}

/**
 * The signed-in session and the agent bearer both read through this.
 * A document clear does not drop contact fields, and a clear stays on the history.
 */
export async function overlayNdaRegister(sql: Sql, register: NdaAgreement[], includeClosed = false): Promise<NdaQueueItem[]> {
  const states = await sql.query<NdaStateRow>(
    `SELECT nda_id, status, waiting_on, owner, next_step, last_action, last_action_date, version,
            stage, court, court_detail,
            to_char(court_since AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS court_since,
            to_char(next_step_due, 'YYYY-MM-DD') AS next_step_due,
            document_url, document_kind, contact_name, contact_email, contact_phone,
            gmail_thread_ids, covered_refs, source_ref
     FROM nda_state`,
  );
  const history = await sql.query<{ nda_id: string; status: string; note: string; actor: string; at: string }>(
    `SELECT nda_id, status, note, actor, to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS at
     FROM nda_history ORDER BY at ASC, id ASC`,
  );
  const created = await sql.query<{
    nda_id: string; firm: string; scope: string; status: string; stage: string; at: string; source: string;
  }>(
    `SELECT entity_id AS nda_id, payload->>'counterparty_firm' AS firm, payload->>'scope' AS scope,
            payload->>'status' AS status, payload->>'stage' AS stage, payload->>'at' AS at, source
     FROM events WHERE entity_type = 'nda' AND payload->>'action' = 'create' ORDER BY entity_id`,
  );
  const known = new Set(register.map(row => row.nda_id));
  const agreements = register.slice();
  for (const row of created.rows) {
    if (known.has(row.nda_id)) continue;
    const day = row.at.slice(0, 10);
    agreements.push({
      nda_id: row.nda_id, counterparty_firm: row.firm, scope: row.scope, counterparty_person: "", site_ids: "",
      nda_status: row.status || stageLabel(row.stage), nda_form: "", nda_waiting_on: "",
      nda_opened_date: row.stage === "requested" ? day : "", nda_sent_date: "", nda_last_action_date: day,
      nda_waiting_on_since: "", nda_executed_date: row.stage === "executed" ? day : "",
      nda_gates: "", nda_days_open: null, nda_days_in_court: null, source: row.source, notes: "",
    });
  }
  return presentQueue(agreements, states.rows, history.rows, new Date().toISOString().slice(0, 10), includeClosed);
}

/** Overlay saved NDA writes onto the register. A database without the table keeps the snapshot. */
export async function loadNdaQueue(register: NdaAgreement[], includeClosed = false): Promise<NdaQueueItem[]> {
  const snapshotOnly = () => presentQueue(register, [], [], new Date().toISOString().slice(0, 10), includeClosed);
  if (!actionsEnabled()) return snapshotOnly();
  try {
    return await withSql((sql) => overlayNdaRegister(sql, register, includeClosed));
  } catch (error) {
    if (!missingRelation(error)) {
      console.error(JSON.stringify({ event: "nda_overlay_error", name: error instanceof Error ? error.name : "error" }));
    }
    return snapshotOnly();
  }
}
