import type { Sql } from "@/lib/actions/db";
import { feedBacklog, syncEventFeed } from "./eventFeed";
import { EVENT_FEED_LIMIT } from "./feedKeys";
import { insertFeedRow } from "./inbox";

/** A release may precede its production migration. Until then the scheduler is idle. */
export async function feedCutover(sql: Sql): Promise<string | null> {
  const relation = await sql.query<{ name: string | null }>("SELECT to_regclass('agent_feed_cutover')::text AS name");
  if (!relation.rows[0]?.name) return null;
  const time = await sql.query<{ at: string }>("SELECT starts_at::text AS at FROM agent_feed_cutover WHERE singleton");
  return time.rows[0]?.at ?? null;
}

export async function projectProspectiveFeed(sql: Sql, now = new Date()) {
  const from = await feedCutover(sql);
  if (!from) return { enabled: false } as const;
  const window = { from };
  const batch = await syncEventFeed(sql, EVENT_FEED_LIMIT, window);
  const backlog = await feedBacklog(sql, window);
  const threshold = backlog.count >= EVENT_FEED_LIMIT || backlog.oldestSeconds >= 3600;
  if (threshold) {
    const day = now.toISOString().slice(0, 10);
    await insertFeedRow(sql, {
      kind: "check_failed", subtype: "feed_backlog", siteId: "portfolio", actor: "system",
      refId: "prospective-feed", threadKey: "health:prospective-feed", audience: "both",
      text: "Agent feed updates are delayed. Check the scheduled projection.",
      after: `${backlog.count} pending events, oldest ${Math.floor(backlog.oldestSeconds / 60)} minutes.`,
      idempotencyKey: `health:prospective-feed:${day}`,
    });
  }
  return { enabled: true, from, ...batch, backlog, threshold } as const;
}
