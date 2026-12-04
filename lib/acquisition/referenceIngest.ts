import { createHash } from "node:crypto";
import { z } from "zod";
import type { Sql } from "@/lib/actions/db";
import { InputError } from "@/lib/actions/text";
import { validateInput } from "./serverInput";
import { withAcquisitionReceipt } from "./serverStore";

const envelope = z.strictObject({
  action:z.enum(["referenceImport","referenceVerify"]), kind:z.enum(["rag","planning"]),
  packet:z.string().min(2).max(2*1024*1024),
});
const hash = (value:string) => createHash("sha256").update(value,"utf8").digest("hex");
export function approvedReferencePacket(input:unknown, rawPolicy = process.env.ACQUISITION_REFERENCE_BATCHES) {
  const request=validateInput(envelope,input);
  let policy:unknown;
  try { policy = JSON.parse(rawPolicy || "null"); } catch { /* No authorized packets. */ }
  const allowed=policy && typeof policy==="object" ? (policy as Record<string,unknown>)[request.kind] : null;
  if (!Array.isArray(allowed) || !allowed.includes(hash(request.packet)))
    throw new InputError("This reference packet has not been approved for this deployment.",403);
  let records:unknown;
  try { records=JSON.parse(request.packet); } catch { throw new InputError("Invalid reference packet."); }
  if (!Array.isArray(records) || records.length<1 || records.length>25) throw new InputError("Invalid reference batch size.");
  return {kind:request.kind,action:request.action,records};
}

const label=z.string().trim().min(1).max(1200);
const number=z.number().int().safe().nullable();
const slideUrl=z.string().max(2000).regex(/^https:\/\/docs\.google\.com\/presentation\/d\/[A-Za-z0-9_-]+\/edit#slide=id\.[A-Za-z0-9_.-]+$/);
const planningRow=z.strictObject({
  market:label,metric:label,sourceUnit:label,sourceUse:label,needBy:z.iso.date(),periodBasis:label,
  reportedGrossDemand:number,reportedSupply:number,reportedSupplyLabel:label,reportedGapSupplyMinusDemand:number,
  coverage:label,limitations:z.array(label).max(20),
  source:z.strictObject({title:label,url:slideUrl,slide:z.number().int().positive(),lastModified:z.iso.datetime({offset:true}),
    readOn:z.iso.date(),reportDataAsOf:z.iso.date().nullable()}),
});
function planningRecords(input:unknown) {
  const rows=validateInput(z.array(planningRow).min(1).max(25),input).map(payload=>({payload,
    id:hash(JSON.stringify([payload.source.url,payload.market,payload.metric,payload.needBy])),
    market:payload.market,needBy:payload.needBy}));
  if(new Set(rows.map(r=>r.id)).size!==rows.length) throw new InputError("Repeated planning reference in batch.");
  return rows;
}
const selectExact=`SELECT count(*)::int AS n FROM jsonb_array_elements($1::jsonb) r
  JOIN acq_market_planning_references t ON t.id=r->>'id' AND t.market=r->>'market'
    AND t.need_by=(r->>'needBy')::date AND t.payload=r->'payload'`;
export async function verifyPlanningReferences(sql:Sql,input:unknown) {
  const rows=planningRecords(input);
  return {verified:(await sql.query<{n:number}>(selectExact,[JSON.stringify(rows)])).rows[0].n};
}
export async function importPlanningReferences(sql:Sql,key:string|null,input:unknown) {
  const rows=planningRecords(input);
  return withAcquisitionReceipt(sql,"acquisition-import","planning-reference",key,rows,async tx=>{
    const packed=JSON.stringify(rows);
    await tx.query(`INSERT INTO acq_market_planning_references(id,market,need_by,payload)
      SELECT r->>'id',r->>'market',(r->>'needBy')::date,r->'payload' FROM jsonb_array_elements($1::jsonb) r
      ORDER BY r->>'id' ON CONFLICT(id) DO NOTHING`,[packed]);
    const exact=(await tx.query<{n:number}>(selectExact,[packed])).rows[0].n;
    if(exact!==rows.length) throw new InputError("An existing planning reference has different evidence.",409);
    return {processed:exact};
  });
}
