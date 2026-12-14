import { isExcludedSite } from "../alerts/excluded";
import { canReadFinancials } from "../agent/access";
import { assertClean } from "../policy/banned";
import { nativeVisitAccess, type NativeVisit, type NativeVisitCommand } from "../selection/nativeVisit";
import { audit } from "./audit";
import { createWithReceipt } from "./createReceipt";
import type { Sql } from "./db";
import type { ActionRole } from "./roles";
import { InputError } from "./text";

type SiteAvailability = {
  eligible:boolean;
  hold?:string;
  scopeKeys?:string[];
  clearedScopeKey?:string;
  evidenceVersion?:number;
};

/** A complete site snapshot preserves authorship when the other decision is updated. */
export async function readNativeVisits(sql:Sql, siteId?:string):Promise<Record<string,NativeVisit>> {
  const result = await sql.query<{target_id:string; after_json:NativeVisit}>(
    `SELECT DISTINCT ON (target_id) target_id, after_json FROM audit_log
     WHERE target_kind='deal' AND action='field.visit' ${siteId ? "AND target_id=$1" : ""}
     ORDER BY target_id, id DESC`, siteId ? [siteId] : []);
  return Object.fromEntries(result.rows.filter(item => !isExcludedSite(item.target_id))
    .map(item => [item.target_id,item.after_json]));
}

export async function saveNativeVisit(sql:Sql, request:Request, actor:string, role:ActionRole,
  command:NativeVisitCommand, site:SiteAvailability) {
  const {canChoose,canCoordinate} = nativeVisitAccess(role);
  if (!canReadFinancials(role) || !canChoose || (!("choice" in command) && !canCoordinate)) {
    throw new InputError("You do not have permission for that.",403);
  }
  if (!request.headers.get("Idempotency-Key")) throw new InputError("A save reference is required.");
  return createWithReceipt(sql,request,actor,command,async tx => {
    if (!site.eligible || isExcludedSite(command.siteId)) throw new InputError("This pipeline site is unavailable.",404);
    // Serialize the first save as well as updates. A new site has no row to lock yet.
    await tx.query("SELECT pg_advisory_xact_lock(hashtext($1))",["field.visit/"+command.siteId]);
    const previous = (await readNativeVisits(tx,command.siteId))[command.siteId];
    if ((previous?.version ?? 0) !== command.expectedVersion) {
      throw new InputError("Another visit edit was saved. Reload the current decision before saving.",409);
    }
    if ("evidence" in command) {
      if (!site.scopeKeys?.includes(command.evidence.scopeKey)) {
        throw new InputError("That layout or its inputs changed. Reload the screening before recording evidence.",409);
      }
      assertClean(command.evidence.source);
      assertClean(command.evidence.note);
    } else if ("choice" in command) {
      assertClean(command.choice.note || "");
    } else {
      if (command.booking.status === "Ready to arrange") {
        if (site.hold || previous?.choice?.decision === "Pass") {
          throw new InputError(site.hold || "The reviewer passed on this stop.",409);
        }
        // Compare the screened snapshot against the locked record, including changes on the same layout.
        if (!previous?.evidence || !site.scopeKeys?.includes(previous.evidence.scopeKey) ||
            previous.evidence.scopeKey !== site.clearedScopeKey || previous.evidence.version !== site.evidenceVersion) {
          throw new InputError("Verify the current layout and review all open checks before recording clearance.",409);
        }
      }
      assertClean(command.booking.condition);
      assertClean(command.booking.sourceRef || "");
    }
    const attribution = {actor,updatedAt:new Date().toISOString().replace(/Z$/,"+00:00")};
    const version = command.expectedVersion+1;
    const evidence = "evidence" in command ? {...command.evidence,...attribution,version} : previous?.evidence;
    const next:NativeVisit = {
      siteId:command.siteId, version,
      choice:"choice" in command ? {...command.choice,...attribution} : previous?.choice ?? null,
      booking:"booking" in command ? {...command.booking,...attribution,
        ...(command.booking.status === "Ready to arrange" && evidence && {evidenceVersion:evidence.version})} : previous?.booking ?? null,
      ...(evidence && {evidence}),
    };
    await audit(tx,{actorId:actor, action:"field.visit", targetKind:"deal", targetId:command.siteId, after:next});
    return next;
  });
}
