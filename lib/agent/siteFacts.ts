import type { Sql } from "@/lib/actions/db";
import { canCapture, canMaintainSites, isWriteAgent } from "./identity";
import { isExcludedSite } from "../alerts/excluded";
import { SITE_ID } from "../changes/vocab";
import { parseMeasure, TRADE_FIELDS } from "../changes/site";
import { readPackageTags } from "../tags/package";

type CurrentSite = {
  version: number | string;
  name: string; address: string; market: string; category: string;
  universe_id: string; listing_id: string | null;
  asking_price: string; photo_status: string;
  facts: Record<string, string> | null;
  fact_sources: Record<string, string> | null;
};

/** Read only the fields this agent can act on. Never return the raw facts or sheet. */
export async function agentSiteFacts(sql: Sql, actor: string, id: string, snapshotPackage: string) {
  if (!isWriteAgent(actor) || !SITE_ID.test(id) || isExcludedSite(id)) return null;
  const { rows } = await sql.query<CurrentSite>(
    `SELECT s.version, s.name, s.address, s.market, s.category, s.universe_id, m.listing_id,
            s.asking_price, s.photo_status, s.facts, s.fact_sources
       FROM sites s LEFT JOIN site_mints m ON s.site_id = m.site_id
      WHERE s.site_id = $1`, [id],
  );
  const row = rows[0];
  if (!row) return null;
  const facts = row.facts ?? {};
  const trade = Object.fromEntries(TRADE_FIELDS.flatMap(key =>
    facts[key] != null && facts[key] !== "" ? [[key, facts[key]]] : []));
  const item: Record<string, unknown> = {
    version: Number(row.version), universe_id: row.universe_id, trade,
  };
  if (canMaintainSites(actor)) item.photo_status = row.photo_status;
  if (canCapture(actor)) {
    item.listing_id = row.listing_id;
    item.asking_price = parseMeasure(row.asking_price || "");
    item.asking_price_source = row.fact_sources?.asking_price || facts.asking_price_source || "";
    item.asking_price_scope = facts.asking_price_scope || "";
    item.asking_price_as_of = facts.asking_price_as_of || "";
    if (id.startsWith("PIPE-")) {
      const tag = (await readPackageTags(sql, id)).get(id);
      item.package_status = tag?.status || snapshotPackage;
      item.package_version = tag?.version ?? 0;
      item.package_since = tag?.since || "";
    }
  }
  return { name: row.name, address: row.address, city: row.market, category: row.category, ...item };
}
