import {createHash,randomUUID} from "node:crypto";
import {getUsers} from "../users";
import {canReadPrivateAcquisitionSources} from "./serverMembership";
import type {Sql} from "../actions/db";
import {InputError} from "../actions/text";
import type {DeskAssessment,DeskBinding,DeskCommand} from "./depotDeskTypes";

const actor="depot-desk-recheck";
const day=86400000;
const invalid=()=>new InputError("The source check no longer matches the approved evidence or time window.",409);
const hash=(value:string)=>createHash("sha256").update(value).digest("hex");

type PublicCheck=NonNullable<NonNullable<DeskAssessment["independent"]>["recheck"]>;
type Grant=Extract<DeskCommand,{action:"deskReader"}>;
type Check=({kind:"publisher"} & PublicCheck) | ({kind:"owner";approvedAt:string} & NonNullable<Grant["ownerCheck"]>);

export function deskReaderEmails():Record<string,string> {
  const entries=getUsers().filter(u=>u.email && canReadPrivateAcquisitionSources({...u,actionRole:u.actionRole??"viewer"}));
  return Object.fromEntries(entries.map(u=>[hash(JSON.stringify(u.u)),hash(u.email)]));
}

function bounded(until:string,start:number,maxDays:number) {
  const end=Date.parse(until);
  if(end<=Date.now() || end>start+maxDays*day || end>Date.now()+30*day) throw invalid();
}

async function save(sql:Sql,key:string,binding:string,check:Check) {
  await sql.query(`INSERT INTO acq_receipts(actor,operation,request_key,request_hash,result)
    VALUES($1,$2,$3,$4,jsonb_build_object('check',$5::jsonb,'state','pending','dueAt',now()))
    ON CONFLICT(actor,operation,request_key) DO UPDATE SET request_hash=excluded.request_hash,
      result=excluded.result,created_at=now()
    WHERE acq_receipts.request_hash<>excluded.request_hash OR acq_receipts.result->'check'<>excluded.result->'check'`,
    [actor,check.kind,key,binding,JSON.stringify(check)]);
}

export async function enrollDeskEditions(sql:Sql,assessmentId:string,binding:string,a:NonNullable<DeskAssessment["independent"]>) {
  if(!a.recheck) return;
  const asOf=Date.parse(a.asOf+"T00:00:00Z");
  if(asOf>Date.now() || Date.now()-asOf>30*day) throw invalid();
  bounded(a.recheck.until,asOf,60);
  await save(sql,assessmentId,binding,{kind:"publisher",...a.recheck});
}

// An additive edit keeps every previously enrolled publisher and its observation
// window. Move the live watch, including an in-flight lease or withdrawn state.
export async function moveDeskEditionCheck(sql:Sql,oldId:string,oldHash:string,newId:string,newHash:string) {
  await sql.query(`UPDATE acq_receipts SET request_key=$4,request_hash=$5
    WHERE actor=$1 AND operation='publisher' AND request_key=$2 AND request_hash=$3`,
    [actor,oldId,oldHash,newId,newHash]);
}

export async function enrollDeskOwner(sql:Sql,c:Grant,readerHash:string) {
  const key=c.resourceHash+":"+readerHash;
  if(!c.ownerCheck) {
    await sql.query(`DELETE FROM acq_receipts WHERE actor=$1 AND operation='owner' AND request_key=$2
      AND (result->'check'->>'approvedAt')::timestamptz < $3::timestamptz`,[actor,key,c.checkedAt]);
    return;
  }
  // Only the exact native workbook and the same manually verified owner can be enrolled.
  if(!c.allowed || hash(c.ownerCheck.fileId)!==c.resourceHash || deskReaderEmails()[readerHash]!==c.ownerCheck.emailSha256) throw invalid();
  bounded(c.ownerCheck.until,Date.parse(c.checkedAt),30);
  await save(sql,key,c.permissionSnapshotHash,{kind:"owner",...c.ownerCheck,approvedAt:c.checkedAt});
}

// A watch is an additional gate immediately, including on failure. Only an
// unchanged edition or named ownership observation can keep the old finding visible.
const fresh="r.result->>'state'='verified' AND (r.result->>'checkedAt')::timestamptz>now()-interval '24 hours' AND (r.result->'check'->>'until')::timestamptz>now()";
export const currentOwnerGrant=(emailParameter:"$3"|"$6")=>`g.allowed AND CASE WHEN EXISTS (SELECT FROM acq_receipts r WHERE
  r.actor='${actor}' AND r.operation='owner' AND r.request_key=g.resource_hash||':'||g.reader_hash) THEN
  EXISTS (SELECT FROM acq_receipts r WHERE r.actor='${actor}' AND r.operation='owner'
    AND r.request_key=g.resource_hash||':'||g.reader_hash AND r.request_hash=g.permission_snapshot_hash AND r.result->'check'->>'emailSha256'=${emailParameter}::text AND ${fresh})
  ELSE g.checked_at>=now()-interval '24 hours' END`;
export const ownerCurrent=currentOwnerGrant("$6");
export const editionCurrent=`CASE WHEN part.key='independent' AND part.value ? 'recheck' THEN
  EXISTS (SELECT FROM acq_receipts r WHERE r.actor='${actor}' AND r.operation='publisher' AND r.request_key=a.id::text
    AND r.request_hash=a.record_hash AND ${fresh})
  ELSE (part.value->>'asOf')::date BETWEEN CURRENT_DATE-30 AND CURRENT_DATE+1 END`;

const liveAssessment=`FROM acq_depot_desk_assessments a
  JOIN acq_sites p ON (p.id,p.version)=(a.site_id,a.site_version)
  JOIN acq_sources s ON (s.site_id,s.source_system,s.source_key,s.current_revision,s.photo_binding_epoch)=
    (a.site_id,a.source_system,a.source_key,a.source_revision,a.source_epoch)
  WHERE NOT EXISTS (SELECT FROM acq_depot_desk_assessments newer WHERE
    (newer.site_id,newer.site_version,newer.source_system,newer.source_key,newer.source_revision,newer.source_epoch)=
    (a.site_id,a.site_version,a.source_system,a.source_key,a.source_revision,a.source_epoch) AND newer.id>a.id)`;

export async function claimDeskCheck(sql:Sql) {
  const lease=randomUUID();
  const {rows}=await sql.query(`WITH due AS (SELECT r.operation,r.request_key FROM acq_receipts r WHERE r.actor=$1
    AND r.result->>'state'<>'changed' AND (r.result->'check'->>'until')::timestamptz>now()
    AND (r.result->>'dueAt')::timestamptz<=now()
    AND (r.operation='publisher' AND EXISTS(SELECT ${liveAssessment} AND a.id::text=r.request_key AND a.record_hash=r.request_hash)
      OR r.operation='owner' AND EXISTS(SELECT FROM acq_depot_desk_readers g WHERE
        g.resource_hash||':'||g.reader_hash=r.request_key AND g.allowed AND g.permission_snapshot_hash=r.request_hash
        AND ($3::jsonb->>g.reader_hash)=r.result->'check'->>'emailSha256'
        AND EXISTS(SELECT ${liveAssessment} AND a.assessment->'privateWorkOrder'->>'resourceHash'=g.resource_hash)))
    ORDER BY (r.result->>'dueAt')::timestamptz,r.request_key FOR UPDATE OF r SKIP LOCKED LIMIT 1)
    UPDATE acq_receipts r SET result=r.result||jsonb_build_object('lease',$2::text,'dueAt',now()+interval '10 minutes')
    FROM due WHERE r.actor=$1 AND (r.operation,r.request_key)=(due.operation,due.request_key)
    RETURNING r.result->'check' AS check,r.result->>'lease' AS lease`,[actor,lease,JSON.stringify(deskReaderEmails())]);
  return rows;
}

export async function finishDeskCheck(sql:Sql,c:Extract<DeskCommand,{action:"finishDeskCheck"}>) {
  const {rows:[row]}=await sql.query<{key:string;check:Check}>(`SELECT request_key AS key,result->'check' AS check
    FROM acq_receipts WHERE actor=$1 AND result->>'lease'=$2 AND (result->>'dueAt')::timestamptz>now()
    AND (result->'check'->>'until')::timestamptz>now() FOR UPDATE`,[actor,c.lease]);
  if(!row) return [{recorded:0}];
  const check=row.check,obs=c.observed;
  const matches=check.kind==="publisher" && obs.kind==="publisher" && check.editions.length===obs.hashes.length
    && check.editions.every((e,i)=>e.sha256===obs.hashes[i])
    || check.kind==="owner" && obs.kind==="owner" && check.fileId===obs.fileId
    && check.permissionId===obs.permissionId && check.emailSha256===obs.emailSha256;
  const state=matches?"verified":obs.kind==="unavailable"?"unavailable":"changed";
  await sql.query(`UPDATE acq_receipts SET result=(result-'lease')||jsonb_build_object('state',$4::text,'checkedAt',now(),'dueAt',
    now()+CASE WHEN $4='verified' THEN interval '12 hours' ELSE interval '6 hours' END)
    WHERE actor=$1 AND operation=$2 AND request_key=$3`,[actor,check.kind,row.key,state]);
  return [{recorded:1,state}];
}

export async function inspectDeskChecks(sql:Sql,b:DeskBinding,readerHash:string) {
  const {rows}=await sql.query(`WITH bound AS (SELECT a.id,a.assessment ${liveAssessment} AND
    (a.site_id,a.source_system,a.source_key,a.source_revision)=($1::uuid,$2,$3,$4))
    SELECT r.operation AS kind,CASE WHEN (r.result->'check'->>'until')::timestamptz<=now() THEN 'expired'
      WHEN r.operation='owner' AND (r.result->'check'->>'emailSha256') IS DISTINCT FROM $7::text THEN 'changed'
      WHEN r.result->>'state'='verified' AND (r.result->>'checkedAt')::timestamptz<=now()-interval '24 hours' THEN 'stale'
      ELSE r.result->>'state' END AS state,r.result->>'checkedAt' AS "checkedAt",r.result->'check'->>'until' AS "until"
    FROM bound b JOIN acq_receipts r ON r.actor=$6 AND (r.operation='publisher' AND r.request_key=b.id::text
      OR r.operation='owner' AND r.request_key=(b.assessment->'privateWorkOrder'->>'resourceHash')||':'||$5)
    ORDER BY r.operation`,[b.siteId,b.sourceSystem,b.sourceKey,b.revision,readerHash,actor,deskReaderEmails()[readerHash]??null]);
  return rows;
}
