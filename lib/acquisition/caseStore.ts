import { obligationIssue } from "./contractObligations";
import { approvalHandoffIssue } from "./approvalHandoff";
import { randomUUID } from "node:crypto";
import type { z } from "zod";
import type { Sql } from "@/lib/actions/db";
import { InputError } from "@/lib/actions/text";
import { caseCommand, deliveryIssue, type CaseEvent, type CaseRecord } from "./caseReview";

export async function acquisitionCases(sql: Sql, siteId: string): Promise<CaseRecord[]> {
  const sites = await sql.query("SELECT id FROM acq_sites WHERE id=$1", [siteId]);
  if (!sites.rows.length) throw new InputError("This record could not be found.", 404);
  const { rows } = await sql.query<CaseRecord>(`SELECT c.id,c.name,c.proposed_use AS use,c.transaction_route AS route,c.version,
    COALESCE(jsonb_agg(jsonb_build_object('revision',e.revision,'event',e.payload,'actor',e.recorded_by,'at',e.recorded_at)
    ORDER BY e.revision) FILTER (WHERE e.revision IS NOT NULL),'[]'::jsonb) AS events
    FROM acq_cases c LEFT JOIN acq_case_events e ON e.case_id=c.id
    WHERE c.site_id=$1 GROUP BY c.id ORDER BY c.created_at,c.id`, [siteId]);
  return rows;
}

// Called within the transaction owned by the acquisition write receipt.
export async function applyCaseCommand(sql: Sql, actor: string, command: z.infer<typeof caseCommand>) {
  if (command.action === "create") {
    const id = randomUUID();
    const result = await sql.query(`INSERT INTO acq_cases (id,site_id,name,proposed_use,transaction_route,created_by)
      SELECT $1,id,$3,$4,$5,$6 FROM acq_sites WHERE id=$2 RETURNING id`, [id,command.siteId,command.name,command.use,command.route,actor]);
    if (!result.rows.length) throw new InputError("This record could not be found.", 404);
    return { id, version: 0 };
  }
  const current = await sql.query<{version:number;use:string}>("SELECT version,proposed_use AS use FROM acq_cases WHERE id=$1 AND site_id=$2 FOR UPDATE", [command.caseId, command.siteId]);
  if (!current.rows.length) throw new InputError("This pursuit could not be found.", 404);
  if (current.rows[0].version !== command.version) throw new InputError("This pursuit changed. Reload its evidence before saving.", 409);
  if (command.event.kind === "parking" && current.rows[0].use !== "Employee parking") {
    throw new InputError("Select an employee-parking pursuit for this assessment.");
  }
  if (["review","delivery","obligation"].includes(command.event.kind)) {
    const history = await sql.query<{revision:number;event:CaseEvent}>("SELECT revision,payload AS event FROM acq_case_events WHERE case_id=$1 ORDER BY revision",[command.caseId]);
    const issue = command.event.kind === "obligation" ? obligationIssue(history.rows,command.event,command.version)
      : approvalHandoffIssue(history.rows,command.event,command.version) || deliveryIssue(history.rows.map(r=>r.event),command.event);
    if (issue) throw new InputError(issue);
  }
  const version = command.version + 1;
  await sql.query("INSERT INTO acq_case_events (case_id,revision,kind,payload,recorded_by) VALUES ($1,$2,$3,$4::jsonb,$5)", [command.caseId, version, command.event.kind, JSON.stringify(command.event), actor]);
  await sql.query("UPDATE acq_cases SET version=$2 WHERE id=$1", [command.caseId, version]);
  return { id: command.caseId, version };
}
