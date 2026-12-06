import { createHash } from "node:crypto";
import { InputError } from "../actions/text";
import type { SurveyPreviewRow } from "./surveyRevisions";

const pageBudget = 768 * 1024;
const byteSize = (value:unknown) => Buffer.byteLength(JSON.stringify(value));

// Whole-packet comparisons run before pagination. Only the duplicated fact dictionaries
// on very large rows can be omitted: every changed field, excerpt and native source link remains.
export function previewPageRow(row:SurveyPreviewRow):SurveyPreviewRow {
  if (byteSize(row)<=pageBudget) return row;
  return {...row, incoming:{...row.incoming,facts:{}}, candidates:row.candidates.map(candidate=>({
    ...candidate, primary:{...candidate.primary,facts:{}}, predecessor:{...candidate.predecessor,facts:{}},
  }))};
}
export function surveyReadPage<T>(rows:T[],scope:string,cursor:string|null,pageSize:string|null) {
  if (pageSize!==null && !/^(?:[1-9]|1[0-9]|2[0-5])$/.test(pageSize)) throw new InputError("Invalid survey page size.");
  const limit=pageSize===null ? 25 : Number(pageSize);
  // Hash one row at a time rather than serializing the complete survey into a second large buffer.
  const hash=createHash("sha256").update(scope);
  for (const row of rows) hash.update("\0").update(JSON.stringify(row));
  const fingerprint=hash.digest("hex");
  let offset=0;
  if (cursor!==null) {
    const parsed=/^([1-9]\d{0,9})\.([a-f0-9]{64})$/.exec(cursor);
    if (!parsed) throw new InputError("Invalid survey cursor.");
    if (parsed[2]!==fingerprint) throw new InputError("The survey changed while loading. Refresh the comparison.",409);
    offset=Number(parsed[1]);
    if (offset>=rows.length) throw new InputError("Invalid survey cursor.");
  }
  const items:T[]=[];
  let bytes=0;
  for (const row of rows.slice(offset,offset+limit)) {
    const size=byteSize(row);
    // A single row can contain full before/after values for every legal source field.
    // The importer limits each observation; the preview removes duplicate fact copies above.
    if (items.length && bytes+size>pageBudget) break;
    items.push(row); bytes+=size;
  }
  const end=offset+items.length;
  return {items,total:rows.length,nextCursor:end<rows.length ? end+"."+fingerprint : null};
}
