import { randomUUID } from "node:crypto";
import type { Sql } from "../actions/db";
import { InputError } from "../actions/text";
import { withAcquisitionReceipt } from "./serverStore";
import { reportedStatus, sourceLifecycle } from "./serverSummary";
import { calculateCapacity,capacityCommand,capacityQuery,knownMarket,marketKey,
  type AllocationInput,type CapacityCommand,type CapacityQuery,type PursuitRow,type RequirementInput,type UnassignedOpportunity,type PlanningReference } from "./capacity";
import { validateInput } from "./serverInput";

type RequirementKey={id:string;market:string;use:string;unit:string;needBy:string};
const targetColumns='id,market,use_label AS use,unit,to_char(need_by,\'YYYY-MM-DD\') AS "needBy"';
const today=()=>new Date().toISOString().slice(0,10);
const cutoff="(($1::date+1)::timestamp AT TIME ZONE 'UTC')";
type StoredSource={certified:boolean;siteName:string;market:string;recordKind:string;facts:Record<string,string>};
type SiteSnapshot={id:string;payloads:StoredSource[];decision:string|null};

function siteFacts(row:SiteSnapshot) {
  const sources=row.payloads;
  const markets=new Set(sources.filter(s=>knownMarket(s.market)).map(s=>marketKey(s.market)));
  const primary=sources.find(s=>s.recordKind==="lead" && knownMarket(s.market))||sources[0];
  const statuses=sources.map(s=>reportedStatus([s])).filter((s):s is string=>!!s);
  let reason:string|null=null;
  if (!sources.length || sources.some(s=>s.recordKind!=="lead")) reason="No verified lead";
  else if (sources.some(s=>!s.certified)) reason="Source history before first checkpoint";
  else if (markets.size!==1 || sources.some(s=>!knownMarket(s.market))) reason="Unknown or conflicting source market";
  else if (row.decision==="pass" || row.decision==="hold") reason=row.decision==="pass"?"Passed":"On hold";
  else if (statuses.some(s=>sourceLifecycle(s)==="closed" || ["archived","inactive","excluded","cancelled","canceled","off market","off-market"].includes(marketKey(s)))) reason="Closed or excluded source";
  return {siteName:primary?.siteName||"Unidentified opportunity",market:primary?.market||"Unassigned",reason,sourceStatus:sources.every(s=>s.certified)?statuses[0]||null:null};
}
const currentSources=`WITH binding AS (
  SELECT DISTINCT ON(source_system,source_key) source_system,source_key,revision FROM acq_capacity_source_bindings
  WHERE recorded_at<${cutoff} ORDER BY source_system,source_key,recorded_at DESC,sequence DESC
), originals AS (
  SELECT s.site_id,s.source_system,s.source_key,o.payload,o.site_version,true AS certified FROM binding b
  JOIN acq_sources s USING(source_system,source_key)
  JOIN acq_observations o ON o.source_system=b.source_system AND o.source_key=b.source_key AND o.revision=b.revision
  WHERE o.received_at<${cutoff}
  UNION ALL
  SELECT * FROM (
    SELECT DISTINCT ON(s.source_system,s.source_key) s.site_id,s.source_system,s.source_key,o.payload,o.site_version,false AS certified
    FROM acq_sources s JOIN acq_observations o USING(source_system,source_key)
    WHERE o.received_at<${cutoff} AND NOT EXISTS (SELECT 1 FROM binding b WHERE b.source_system=s.source_system AND b.source_key=s.source_key)
    ORDER BY s.source_system,s.source_key,o.site_version DESC
  ) before_checkpoint
) SELECT site_id AS id,jsonb_agg(jsonb_build_object('siteName',payload->'siteName','market',payload->'market','recordKind',payload->'recordKind',
  'certified',certified,'facts',jsonb_strip_nulls(jsonb_build_object('Status',(SELECT value FROM jsonb_each_text(COALESCE(payload->'facts','{}'::jsonb)) WHERE lower(trim(key))='status' LIMIT 1))))
  ORDER BY (source_system='manual'),site_version DESC) AS payloads,
  (SELECT decision FROM acq_decisions d WHERE d.site_id=site_id_table.site_id AND d.decided_at<${cutoff} ORDER BY d.version DESC LIMIT 1) AS decision
  FROM originals site_id_table GROUP BY site_id`;

export async function readCapacityAtCutoff(sql:Sql,q:CapacityQuery) {
  const at=[q.asOf];
  const {rows:sites}=await sql.query<SiteSnapshot>(currentSources,at);
  const siteMap=new Map(sites.map(s=>[s.id,siteFacts(s)]));
  const caseRows=await sql.query<{id:string;site_id:string;name:string;proposed_use:string;transaction_route:string;last_event:string|null}>(`
    SELECT c.id,c.site_id,c.name,c.proposed_use,c.transaction_route,
    (SELECT e.kind FROM acq_case_events e WHERE e.case_id=c.id AND e.recorded_at<${cutoff} AND e.payload->>'date'<=$1::text ORDER BY revision DESC LIMIT 1) AS last_event
    FROM acq_cases c WHERE c.created_at<${cutoff} ORDER BY c.name,c.id`,at);
  const pursuits:PursuitRow[]=caseRows.rows.map(c=>{
    const s=siteMap.get(c.site_id);
    return {caseId:c.id,siteId:c.site_id,caseName:c.name,use:c.proposed_use,route:c.transaction_route,
      siteName:s?.siteName||"Unidentified opportunity",market:s?.market||"Unassigned",eligible:!!s&&!s.reason,
      ineligibleReason:s?s.reason:"No source at this date",lastEvent:c.last_event};
  });
  const hasCase=new Set(pursuits.map(p=>p.siteId));
  const unassigned:UnassignedOpportunity[]=sites.filter(s=>!hasCase.has(s.id)&&s.payloads.some(o=>o.recordKind==="lead")).map(row=>{
    const s=siteMap.get(row.id)!;
    return {siteId:row.id,siteName:s.siteName,market:s.market,sourceStatus:s.sourceStatus,eligibility:s.reason||"No pursuit"};
  }).sort((a,b)=>a.market.localeCompare(b.market)||a.siteName.localeCompare(b.siteName)||a.siteId.localeCompare(b.siteId));
  const rr=await sql.query<{id:string;version:number;payload:RequirementInput}>(`
    SELECT r.id,e.version,e.payload FROM acq_market_requirements r JOIN LATERAL (
      SELECT version,payload FROM acq_market_requirement_events
      WHERE requirement_id=r.id AND recorded_at<${cutoff} AND payload->>'observedOn'<=$1::text
      ORDER BY version DESC LIMIT 1) e ON true ORDER BY r.market_key,r.use_label,r.unit,r.need_by`,at);
  const reqs=rr.rows.map(r=>({...r.payload,id:r.id,version:r.version}));
  const ar=await sql.query<{case_id:string;site_id:string;requirement_id:string;version:number;market:string;use:string;unit:string;payload:AllocationInput}>(`
    SELECT DISTINCT ON(a.case_id,a.use_label,a.unit) a.case_id,c.site_id,a.requirement_id,a.version,r.market,a.use_label AS use,a.unit,a.payload
    FROM acq_pursuit_capacity_events a JOIN acq_cases c ON c.id=a.case_id JOIN acq_market_requirements r ON r.id=a.requirement_id
    WHERE a.recorded_at<${cutoff} AND a.payload->>'observedOn'<=$1::text
    ORDER BY a.case_id,a.use_label,a.unit,a.version DESC`,at);
  const allocations=ar.rows.map(a=>({...a.payload,caseId:a.case_id,siteId:a.site_id,requirementId:a.requirement_id,version:a.version,
    market:a.market,use:a.use,unit:a.unit}));
  const identity=await sql.query<{left:string;right:string}>(`
    SELECT left_site AS "left",right_site AS "right" FROM (
      SELECT DISTINCT ON(left_site,right_site) left_site,right_site,relation FROM acq_identity_reviews
      WHERE recorded_at<${cutoff} ORDER BY left_site,right_site,revision DESC
    ) latest WHERE relation IN ('same_place','possible')`,at);
  const calculated=calculateCapacity(q,reqs,pursuits,allocations,identity.rows,unassigned);
  const historic=await sql.query<{payload:PlanningReference}>(`SELECT payload FROM acq_market_planning_references
    WHERE loaded_at<${cutoff} AND ($2::date IS NULL OR need_by >= $2::date) AND ($3::date IS NULL OR need_by <= $3::date)
    ORDER BY market,need_by,payload->>'metric',id`,[q.asOf,q.start||null,q.end||null]);
  return {...calculated,references:historic.rows.map(row=>row.payload)};
}

export async function marketCapacity(sql:Sql,raw:unknown) {
  const q=validateInput(capacityQuery,raw);
  if(q.asOf>today()) throw new InputError("Choose an evidence date through today.");
  await sql.exec("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  try { const report=await readCapacityAtCutoff(sql,q);await sql.exec("COMMIT");return report; }
  catch(e){await sql.exec("ROLLBACK");throw e;}
}

async function write(sql:Sql,actor:string,c:CapacityCommand) {
  if(c.observedOn>today()) throw new InputError("Evidence cannot be dated in the future.");
  const {observedOn,owner,evidence,source}=c;
  let version:number;
  if(c.action==="requirement") {
    const k=marketKey(c.market);
    if(!c.requirementId) await sql.query(`INSERT INTO acq_market_requirements(id,market,market_key,use_label,unit,need_by)
      VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(market_key,use_label,unit,need_by) DO NOTHING`,[randomUUID(),c.market,k,c.use,c.unit,c.needBy]);
    const target=(await sql.query<RequirementKey>(`SELECT ${targetColumns} FROM acq_market_requirements
      WHERE market_key=$1 AND use_label=$2 AND unit=$3 AND need_by=$4 FOR UPDATE`,[k,c.use,c.unit,c.needBy])).rows[0];
    if(!target || (c.requirementId && target.id!==c.requirementId)) throw new InputError("This requirement no longer matches the chosen market and date.",409);
    version=(await sql.query<{v:number}>("SELECT COALESCE(max(version),0)::int AS v FROM acq_market_requirement_events WHERE requirement_id=$1",[target.id])).rows[0].v;
    if(c.expectedVersion!==version || (!c.requirementId && version>0)) throw new InputError("This market requirement changed. Refresh before saving.",409);
    const payload={market:target.market,use:target.use,unit:target.unit,needBy:target.needBy,quantity:c.quantity,status:c.status,observedOn,owner,evidence,source};
    await sql.query("INSERT INTO acq_market_requirement_events(requirement_id,version,payload,actor) VALUES($1,$2,$3::jsonb,$4)",
      [target.id,version+1,JSON.stringify(payload),actor]);
    return {id:target.id,version:version+1};
  }
  const target=(await sql.query<RequirementKey>(`SELECT ${targetColumns} FROM acq_market_requirements WHERE id=$1`,[c.requirementId])).rows[0];
  const pursuit=(await sql.query<{proposed_use:string;site_id:string}>("SELECT proposed_use,site_id FROM acq_cases WHERE id=$1 FOR UPDATE",[c.caseId])).rows[0];
  if(!target||!pursuit) throw new InputError("Choose an existing pursuit and market requirement.",404);
  if(pursuit.proposed_use!=="Combined use" && pursuit.proposed_use!==target.use) throw new InputError("The pursuit and requirement must have the same use.");
  const siteRows=await sql.query<SiteSnapshot>("SELECT * FROM ("+currentSources+") scoped WHERE id=$2",[today(),pursuit.site_id]);
  const found=siteRows.rows[0]&&siteFacts(siteRows.rows[0]);
  // Retire an existing claim even when its source became closed or lost its market.
  if(c.status!=="withdrawn" && (!found || marketKey(found.market)!==marketKey(target.market))) throw new InputError("The source market does not match the requirement.");
  version=(await sql.query<{v:number}>(`SELECT COALESCE(max(version),0)::int AS v FROM acq_pursuit_capacity_events
    WHERE case_id=$1 AND use_label=$2 AND unit=$3`,[c.caseId,target.use,target.unit])).rows[0].v;
  if(c.expectedVersion!==version) throw new InputError("This pursuit capacity changed. Refresh before saving.",409);
  const payload={role:c.role,status:c.status,quantity:c.quantity,readyOn:c.readyOn,alternativeGroup:c.alternativeGroup,observedOn,owner,evidence,source};
  await sql.query(`INSERT INTO acq_pursuit_capacity_events(case_id,use_label,unit,version,requirement_id,payload,actor)
    VALUES($1,$2,$3,$4,$5,$6::jsonb,$7)`,[c.caseId,target.use,target.unit,version+1,target.id,JSON.stringify(payload),actor]);
  return {id:c.caseId,version:version+1};
}

export function updateCapacity(sql:Sql,actor:string,key:string|null,raw:unknown) {
  const cmd=validateInput(capacityCommand,raw);
  return withAcquisitionReceipt(sql,actor,"market-capacity",key,cmd,tx=>write(tx,actor,cmd));
}
