import { createHash } from "node:crypto";
import { z } from "zod";
import type { Sql } from "../actions/db";
import { InputError } from "../actions/text";
import { validateInput } from "./serverInput";
import { withAcquisitionReceipt } from "./serverStore";

const cell = (max: number) => z.string().min(1).max(max).refine(value => !value.includes("\0"));
const minute = z.string().regex(/^\d{4}-\d{2}-\d{2} (?:[01]\d|2[0-3]):[0-5]\d$/)
  .refine(value => z.iso.date().safeParse(value.slice(0, 10)).success);
const rowUrl = /^https:\/\/docs\.google\.com\/spreadsheets\/d\/[a-zA-Z0-9_-]+\/edit#gid=(?:0|[1-9]\d*)&range=A([1-9]\d{0,9})$/;
const sourceRecord = z.strictObject({
  eventType: z.literal("reported-field-change"),
  sourceUrl: z.string().max(2000).regex(rowUrl),
  revision: z.string().regex(/^[0-9a-f]{64}$/),
  fields: z.strictObject({
    "Changed At (PT)": minute,
    Site: cell(400),
    Column: cell(200),
    "Old Value": cell(4000).nullable(),
    "New Value": cell(4000),
  }),
});

function validatedRows(input: unknown) {
  const rows = validateInput(z.array(sourceRecord).min(1).max(25), input).map(row => {
    const sourceRow = Number(rowUrl.exec(row.sourceUrl)![1]);
    if (sourceRow < 2 || sourceRow > 2147483647) throw new InputError("Invalid historical source row.");
    const f = row.fields;
    const cells = [f["Changed At (PT)"], f.Site, f.Column, f["Old Value"], f["New Value"]];
    if (createHash("sha256").update(JSON.stringify(cells)).digest("hex") !== row.revision)
      throw new InputError("The historical revision does not match the source fields.");
    return {sourceRow, sourceUrl: row.sourceUrl, revision: row.revision, fields: f};
  });
  if (new Set(rows.map(r => r.sourceRow)).size !== rows.length) throw new InputError("Repeated source row in historical batch.");
  return rows;
}

const countExact = `SELECT count(*)::int AS n FROM jsonb_array_elements($1::jsonb) r
  JOIN acq_rag_history h ON h.source_row=(r->>'sourceRow')::int AND h.source_url=r->>'sourceUrl'
    AND h.revision=r->>'revision' AND h.fields=r->'fields'`;

export async function verifyRag(sql: Sql, input: unknown) {
  const rows = validatedRows(input);
  const {rows: counts} = await sql.query<{n:number}>(countExact, [JSON.stringify(rows)]);
  return {verified: counts[0].n};
}

export async function importRag(sql: Sql, key: string | null, input: unknown) {
  const rows = validatedRows(input);
  return withAcquisitionReceipt(sql, "acquisition-import", "rag-history", key, rows, async tx => {
    const packed = JSON.stringify(rows);
    await tx.query(`INSERT INTO acq_rag_history(source_row,source_url,revision,fields)
      SELECT (r->>'sourceRow')::int,r->>'sourceUrl',r->>'revision',r->'fields'
      FROM jsonb_array_elements($1::jsonb) r ORDER BY (r->>'sourceRow')::int
      ON CONFLICT (source_row) DO NOTHING`, [packed]);
    const {rows: counts} = await tx.query<{n:number}>(countExact, [packed]);
    if (counts[0].n !== rows.length) throw new InputError("A source row already holds different historical evidence.",409);
    return {processed: rows.length};
  });
}
