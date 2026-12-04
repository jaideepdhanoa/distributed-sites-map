import type { Sql } from "../actions/db";
import { InputError } from "../actions/text";
import { boundedPage } from "./serverRead";

export type RagChange = {
  sourceRow: number;
  sourceUrl: string;
  fields: {
    "Changed At (PT)": string;
    Site: string;
    Column: string;
    "Old Value": string | null;
    "New Value": string;
  };
};
export type RagHistoryPage = { changes: RagChange[]; nextCursor: number | null };

export async function readRagHistory(sql: Sql, params: URLSearchParams): Promise<RagHistoryPage> {
  const cursor = params.get("cursor");
  const pageSize = params.get("pageSize") ?? "25";
  if (cursor !== null && (!/^[1-9]\d{0,9}$/.test(cursor) || Number(cursor) < 2 || Number(cursor) > 2147483647))
    throw new InputError("Invalid history cursor.");
  if (!/^[1-9]\d?$/.test(pageSize) || Number(pageSize) > 50)
    throw new InputError("Use a page size from 1 to 50.");

  const limit = Number(pageSize);
  const {rows} = await sql.query<RagChange>(
    `SELECT source_row AS "sourceRow", source_url AS "sourceUrl", fields FROM acq_rag_history
     WHERE ($1::int IS NULL OR source_row < $1) ORDER BY source_row DESC LIMIT $2`,
    [cursor, limit + 1]);
  const {items, hasMore} = boundedPage(rows, limit);
  return {changes: items, nextCursor: hasMore ? items[items.length - 1].sourceRow : null};
}
