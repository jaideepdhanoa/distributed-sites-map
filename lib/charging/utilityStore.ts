import { createHash } from "node:crypto";
import { z } from "zod";
import type { Sql } from "../actions/db";
import { InputError } from "../actions/text";
import { compareUtility, currentUtilityRates, profiles, type UtilityRates, type UtilityEvidence, type UtilityLayout, type UtilityTrial } from "./utility";

const number=z.number().finite().min(0).max(1e10).optional();
const note=z.string().max(500).optional(), date=z.iso.date().optional();
const profile=z.enum(Object.keys(profiles) as [keyof typeof profiles,...(keyof typeof profiles)[]]);
const costEvidence=z.strictObject({status:z.enum(["assumed","quoted","measured"]),source:note,date}).refine(
  e=>e.status==="assumed" || !!(e.source?.trim() && e.date),"A measured or quoted cost requires a dated source.");
const override=z.strictObject({controlsEvidence:costEvidence.optional(),conversionEvidence:costEvidence.optional(),lostEvidence:costEvidence.optional(),profile:profile.optional(),cap:z.number().positive().max(1e7).optional(),
  controls:number,fees:number,conversion:number,lost:number,method:z.enum(["quote","route"]).optional(),
  minKW:number,maxKW:number,source:note,date,scope:note,quoteLow:number,quoteHigh:number,
  overhead:number,underground:number,equipmentLow:number,equipmentHigh:number,share:z.number().min(0).max(100).optional(),
  credit:number,otherLow:number,otherHigh:number});
export const utilitySaveSchema=z.strictObject({kind:z.literal("utility"),id:z.uuid(),name:z.string().trim().min(1).max(80),
  sourceRevision:z.string().regex(/^[a-f0-9]{24}$/), trial:z.strictObject({profile,controlsEvidence:costEvidence.optional(),spare:number,spareSource:note,spareDate:date,controls:number,fees:number,
    overrides:z.record(z.string().regex(/^\d{1,4}$/),override)})});
export type UtilitySnapshot={layouts:UtilityLayout[];evidence:UtilityEvidence;rates?:UtilityRates};
export type SavedUtility={id:string;name:string;author:string;at:string;sourceRevision:string;inputs:UtilitySnapshot & {trial:UtilityTrial}};
export const utilityVersion="utility-layout/1";
export const utilityRevision=(snapshot:UtilitySnapshot)=>createHash("sha256").update(JSON.stringify({...snapshot,rates:snapshot.rates??currentUtilityRates})).digest("hex").slice(0,24);
const projection='case_id AS id,name,author,saved_at AS at,source_revision AS "sourceRevision"';
export async function utilityHistory(sql:Sql,site:string,selected:string|null) {
  const history=(await sql.query<Omit<SavedUtility,"inputs">>("SELECT "+projection+" FROM charging_case_revisions WHERE site_id=$1 AND model_version=$2 ORDER BY saved_at DESC",[site,utilityVersion])).rows;
  const saved=history.some(row=>row.id===selected)?(await sql.query<SavedUtility>("SELECT "+projection+",inputs FROM charging_case_revisions WHERE site_id=$1 AND case_id=$2 AND model_version=$3",[site,selected,utilityVersion])).rows[0]:undefined;
  return {history,saved};
}
export async function saveUtility(sql:Sql,site:string,author:string,d:z.infer<typeof utilitySaveSchema>,snapshot:UtilitySnapshot) {
  if(utilityRevision(snapshot)!==d.sourceRevision) throw new InputError("Layout or power evidence changed. Reload before saving.",409);
  if(!snapshot.layouts.length || Object.keys(d.trial.overrides).some(k=>!snapshot.layouts.some(l=>l.key===k)))
    throw new InputError("Choose a current priced layout.",400);
  const rates = snapshot.rates ?? currentUtilityRates;
  const comparison=compareUtility(snapshot.layouts,snapshot.evidence,d.trial,rates);
  const result={central:comparison.central?.layout.key??null,higher:comparison.higher?.layout.key??null,rows:comparison.rows.map(r=>({key:r.layout.key,central:r.priceCentral,higher:r.priceHigh,peak:r.peak}))};
  const inputs=JSON.stringify({...snapshot,rates,trial:d.trial});
  const values=[site,d.id,d.name,author,utilityVersion,d.sourceRevision,inputs,JSON.stringify(result)];
  await sql.query(`INSERT INTO charging_case_revisions(site_id,case_id,revision,request_id,name,author,model_version,source_revision,inputs,result,selection_intent)
    VALUES($1,$2,1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,false) ON CONFLICT DO NOTHING`,values);
  const {rows}=await sql.query("SELECT case_id AS id FROM charging_case_revisions WHERE site_id=$1 AND case_id=$2 AND name=$3 AND author=$4 AND model_version=$5 AND source_revision=$6 AND inputs=$7::jsonb",values.slice(0,7));
  if(!rows.length) throw new InputError("This save identifier belongs to another trial.",409);
  return rows[0];
}
