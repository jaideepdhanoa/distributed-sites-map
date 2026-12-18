import { agentSiteFacts } from "@/lib/agent/siteFacts";
import { canCapture } from "@/lib/agent/identity";
import { canonicalUrl } from "@/lib/agent/links";
import { agentOk, isAgentCaller, requireAgent, withAgentDb } from "@/lib/agent/http";
import { isResponse, jsonError } from "@/lib/actions/http";
import { isProtectedId } from "@/lib/protectedSite";
import { readGenerated } from "@/lib/guard";

type Feature = { properties?: Record<string, unknown> };

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : value == null ? "" : String(value).trim();
}

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const caller = requireAgent(request);
  if (!isAgentCaller(caller)) return caller;
  const { id } = await context.params;
  const siteId = decodeURIComponent(id || "").trim();
  if (!siteId || isProtectedId(siteId)) return jsonError("Not found", 404);
  const commsId = new URL(request.url).searchParams.get("comms_id")?.trim() || "";
  if (commsId && caller.id === "shared") return jsonError("Use a named agent for ID lookup.", 403);
  if (commsId && !/^CM-\d{4,12}$/.test(commsId)) return jsonError("Invalid communication ID", 400);
  const sites = (readGenerated("sites.geojson") as { features?: Feature[] }).features || [];
  const deals = (readGenerated("deals.geojson") as { features?: Feature[] }).features || [];
  const site = sites.find((feature) => text(feature.properties?.site_id) === siteId)?.properties;
  const deal = deals.find((feature) => text(feature.properties?.deal_id) === siteId)?.properties;
  const props = deal || site;
  if (props && (isProtectedId(text(props.site_id)) || isProtectedId(text(props.deal_id)) ||
      isProtectedId(text(props.linked_deal_id)) ||
      (Array.isArray(props.linked_deal_ids) && props.linked_deal_ids.some(id => isProtectedId(text(id)))))) {
    return jsonError("Not found", 404);
  }
  const result = await withAgentDb(async (sql) => {
    const current = await agentSiteFacts(sql, caller.id, siteId, text(props?.package_status));
    if (!props && !current) return null;
    const snapshot = props ?? {};
    const stageRow = await sql.query<{ stage: string }>(`SELECT stage FROM site_stages WHERE site_id = $1`, [siteId]);
    const stage = text(stageRow.rows[0]?.stage) || text(snapshot.pipeline_stage) || text(snapshot.stage) || text(snapshot.stage_group);
    const comms = await sql.query<{ entity_id: string; direction: string; at: string }>(
      `SELECT entity_id, coalesce(payload->>'direction', '') AS direction, coalesce(payload->>'at', '') AS at
       FROM comms_entries
       WHERE upper(site_id) = upper($1) AND ($2::text = '' OR entity_id = $2)
       ORDER BY updated_at DESC
       LIMIT 5`,
      [siteId, commsId],
    );
    const chips = [text(current?.city) || text(snapshot.city), stage].filter(Boolean);
    const body: Record<string, unknown> = {
      id: siteId,
      site: {
        id: siteId,
        name: text(snapshot.name),
        address: text(snapshot.address),
        city: text(snapshot.city),
        category: text(snapshot.business_type) || text(snapshot.category),
        ...current,
      },
      stage,
      comms: comms.rows.map((row) => ({
        id: row.entity_id,
        direction: row.direction,
        at: row.at,
        url: canonicalUrl({ siteId, panel: "activity", msg: row.entity_id }),
      })),
      url: canonicalUrl({ siteId }),
    };
    if (chips.length) body.chips = chips;
    if (canCapture(caller.id) || caller.id === "shared") {
      const lines = await sql.query<{ n: string }>(`SELECT count(*)::text AS n FROM pnl_lines WHERE site_id = $1 AND deleted_at IS NULL AND status <> 'missing'`, [siteId]);
      const count = Number(lines.rows[0]?.n || 0);
      body.financials = {
        ...(canCapture(caller.id) ? { line_count: count } : {}),
        summary: count ? "Financial lines are on file." : "No financial summary on file.",
        url: canonicalUrl({ siteId, panel: "financials" }),
      };
    }
    return body;
  });
  if (!result) return jsonError("Not found", 404);
  if (isResponse(result)) return result;
  return agentOk(result);
}
