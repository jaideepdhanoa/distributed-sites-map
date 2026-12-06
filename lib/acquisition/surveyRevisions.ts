import { z } from "zod";
import type { Sql } from "../actions/db";
import { InputError } from "../actions/text";

const id = z.uuid().transform(value => value.toLowerCase());
const version = z.number().int().positive().max(2147483647);
const token = z.string().min(1).max(500);
const reason = z.string().trim().min(1).max(2000).refine(value=>!value.includes("\0"));
const mapping = z.strictObject({
  primaryId:id, incomingId:id, predecessorId:id, primaryVersion:version, incomingVersion:version, predecessorVersion:version,
  primaryKey:token, incomingKey:token, predecessorKey:token, primaryRevision:token, incomingRevision:token, predecessorRevision:token,
  sameOffer:z.literal(true), sameSuite:z.literal(true), reason,
});
const withdrawal = z.strictObject({primaryId:id, incomingId:id, reviewId:version, primaryVersion:version, incomingVersion:version, reason});
export const surveyCommand = z.union([
  z.strictObject({options:z.array(mapping).min(1).max(100)}), z.strictObject({withdraw:withdrawal}),
]);
type Mapping = z.infer<typeof mapping>;
export type SurveyOption = {
  siteId:string; key:string; revision:string; version:number; name:string; address:string|null; market:string;
  sourceUrl:string; sourceText:string; facts:Record<string,string>; sourceAt:string; uses:string[];
};
export type SurveyChange = {field:string; before:string|null; after:string|null};
type Kind = "repeat"|"correction";
export type SurveyPreviewRow = {incoming:SurveyOption; candidates:{
  primary:SurveyOption; predecessor:SurveyOption; kind:Kind; changes:SurveyChange[];
}[]; issue:string|null};
export type SurveyHistoryEntry = {
  siteId:string; key:string; revision:string; version:number; name:string; address:string|null;
  kind:Kind|"original"; sourceUrl:string; sourceAt:string; changes:SurveyChange[]; actor:string|null; reason:string|null;
  reviewId:number|null; active:boolean; recordedAt:string|null;
  predecessor:{siteId:string;key:string;revision:string;sourceUrl:string}|null;
  withdrawal:{actor:string;reason:string;at:string}|null;
};

const conflict = (message:string):never => { throw new InputError(message,409); };
const nativeKey = /^[a-f\d]{64}\/[^/]+\/[a-f\d]{24}(?:\/option\/[a-f\d]{24})?$/;
const messagePrefix = (key:string) => key.split("/")[0];
const normalize = (s:string) => s.normalize("NFKC").trim().replace(/\s+/g," ").toLowerCase();
const transportFields = new Set(["email subject","source correspondent","submission date","email date","message identifier",
  "thread identifier","source location","intake channel","reviewed by","option identifier","review source item","review reason"]);
function offerFacts(s:SurveyOption) {
  const fields = new Map<string,string>();
  fields.set("Offered name",s.name);
  fields.set("Offered address",s.address ?? "");
  fields.set("Market",s.market);
  fields.set("Proposed uses",[...s.uses].sort().join(", "));
  fields.set("Property excerpt",s.sourceText);
  // The relay carries only an approved excerpt. Preserve explicitly labelled quoted
  // terms verbatim, including unit and period; unlabelled prose remains an excerpt.
  const terms=new Map<string,string[]>();
  for (const line of s.sourceText.split(/\r?\n/)) {
    const quoted=/^\s*(rent|quoted rent|asking rent|monthly rent|asking price|sale price)\s*:\s*(\S.*?)\s*$/i.exec(line);
    if (!quoted) continue;
    const label=normalize(quoted[1]);
    terms.set(label,[...(terms.get(label) ?? []),quoted[2]]);
  }
  for (const [label,values] of terms) fields.set("Quoted " + label,values.join("\n"));
  for (const [key,value] of Object.entries(s.facts)) {
    if (!transportFields.has(normalize(key))) fields.set("Source field · " + key,value);
  }
  return fields;
}
function changesBetween(a:SurveyOption,b:SurveyOption):SurveyChange[] {
  const before=offerFacts(a), after=offerFacts(b);
  return [...new Set([...before.keys(),...after.keys()])].sort().flatMap(field=>{
    const left=before.get(field) ?? null, right=after.get(field) ?? null;
    return left?.trim()===right?.trim() ? [] : [{field,before:left,after:right}];
  });
}

type Native = SurveyOption & {otherSources:boolean; work:boolean; kind:string; related:boolean; original:boolean; latestId:string|null; unsafe:boolean};
const projection = `s.site_id AS "siteId",s.source_key AS key,s.current_revision AS revision,v.version,
  o.payload->>'siteName' AS name,o.payload->>'address' AS address,o.payload->>'market' AS market,
  o.payload->>'sourceUrl' AS "sourceUrl",o.payload->>'sourceText' AS "sourceText",o.payload->'facts' AS facts,
  o.payload->'uses' AS uses,COALESCE(o.payload->'facts'->>'Submission date',o.payload->>'sourceUpdatedAt',o.payload->>'observedAt') AS "sourceAt",
  o.payload->>'recordKind' AS kind,
  EXISTS(SELECT 1 FROM acq_sources s2 WHERE s2.site_id=v.id AND (s2.source_system,s2.source_key)<>(s.source_system,s.source_key)) AS "otherSources",
  EXISTS(SELECT 1 FROM acq_survey_independent_work w WHERE w.site_id=v.id) AS work,
  EXISTS(SELECT 1 FROM acq_survey_links l WHERE l.incoming_id=v.id) AS related,
  EXISTS(SELECT 1 FROM acq_survey_links l WHERE l.primary_id=v.id) AS original,
  (SELECT l.incoming_id FROM acq_survey_links l WHERE l.primary_id=v.id ORDER BY l.id DESC LIMIT 1) AS "latestId",
  EXISTS(SELECT 1 FROM acq_survey_links l WHERE l.primary_id=v.id AND NOT EXISTS
    (SELECT 1 FROM acq_survey_safe_links safe WHERE safe.id=l.id)) AS unsafe`;
const fromSource = `FROM acq_sources s JOIN acq_sites v ON v.id=s.site_id
  JOIN acq_observations o ON (o.source_system,o.source_key,o.revision)=(s.source_system,s.source_key,s.current_revision)
  WHERE s.source_system='gmail' AND o.payload->>'visibility'='restricted'`;
async function nativeRows(sql:Sql,predicate:string,values:unknown[]) {
  return (await sql.query<Native>(`SELECT ${projection} ${fromSource} AND ${predicate} ORDER BY s.source_key LIMIT 301`,values)).rows;
}
function packetEmail(s:SurveyOption) {
  try {
    const u=new URL(s.sourceUrl);
    return u.origin==="https://mail.google.com" && !u.search && !u.username && !u.password && /^#all\/[\w-]+$/.test(u.hash) &&
      /^\/mail\/u\/[^/]+\/$/.test(u.pathname) ? u.pathname : null;
  } catch { return null; }
}
function comparable(s:Native) {
  if (s.kind!=="lead" || !packetEmail(s) || !nativeKey.test(s.key) || !Number.isFinite(Date.parse(s.sourceAt)) ||
      !/(?:Z|[+-]\d{2}:\d{2})$/.test(s.sourceAt) || (s.facts["Review source item"] && !s.facts["Submission date"])) return null;
  const market=normalize(s.market), address=normalize(s.address ?? ""), parcel=normalize(s.facts["Property reference"] ?? "");
  if (!market || market==="unassigned" || !(address || parcel)) return null;
  const explicit = Object.entries(s.facts).filter(([k])=>/^(suite|unit|building|parcel|parcel id|apn|offer id|listing id|transaction route|deal type|offering type|property reference|proposed use)$/i.test(k))
    .map(([k,v])=>[normalize(k),normalize(v)]).sort();
  // Distinguish a suite mentioned only in the approved excerpt as well as one in the address.
  const suites=[...s.sourceText.matchAll(/\b(suite|ste\.?|unit|bldg\.?)(?:\s*[:#]\s*|\s+)([\p{L}\d]+(?:[-/]([\p{L}\d]+))*)/giu)]
    .map(m=>normalize(m[1]).replace(/^ste\.?$/,"suite").replace(/^bldg\.?$/,"building")+":"+normalize(m[2]));
  const labelledIds=s.sourceText.split(/\r?\n/).flatMap(line=>{
    const match=/^\s*(offer(?: id)?|listing id|parcel id|apn|transaction route|deal type|offering type|proposed use)\s*:\s*(\S.*?)\s*$/i.exec(line);
    return match ? [[normalize(match[1]),normalize(match[2])]] : [];
  }).sort();
  return JSON.stringify([packetEmail(s),market,address,parcel,explicit,labelledIds,[...new Set(suites)].sort(),s.uses.map(normalize).sort()]);
}
function publicOption(s:Native):SurveyOption {
  const {siteId,key,revision,version,name,address,market,sourceUrl,sourceText,facts,sourceAt,uses}=s;
  return {siteId,key,revision,version,name,address,market,sourceUrl,sourceText,facts,sourceAt,uses};
}
async function packetPrefix(sql:Sql,siteId:string) {
  const rows=(await sql.query<{key:string}>(`SELECT s.source_key AS key ${fromSource} AND s.site_id=$1`,[siteId])).rows;
  if (rows.length!==1 || !nativeKey.test(rows[0].key)) {
    throw new InputError("Choose one native Gmail survey option.",404);
  }
  return messagePrefix(rows[0].key);
}
export async function previewSurveyOptions(sql:Sql,primaryId:string,incomingId:string):Promise<{options:SurveyPreviewRow[]}> {
  const first=await packetPrefix(sql,primaryId), next=await packetPrefix(sql,incomingId);
  if (first===next) conflict("Choose options from two different received messages.");
  const findPacket=(prefix:string)=>nativeRows(sql,"left(s.source_key,65)=$1",[prefix+"/"]);
  const originals=await findPacket(first), arrivals=await findPacket(next);
  if (originals.length>300 || arrivals.length>300) conflict("This packet exceeds the survey review limit.");
  const latestIds=originals.flatMap(s=>s.latestId ? [s.latestId] : []);
  const latest=latestIds.length ? await nativeRows(sql,"s.site_id=ANY($1::uuid[])",[latestIds]) : [];
  const predecessors=new Map(latest.map(s=>[s.siteId,s]));
  function indexPacket(packet:Native[]) {
    const byIdentity=new Map<string,Native[]>();
    for (const option of packet) {
      const identity=comparable(option);
      if (identity) byIdentity.set(identity,[...(byIdentity.get(identity) ?? []),option]);
    }
    return byIdentity;
  }
  const firstByIdentity=indexPacket(originals), incomingByIdentity=indexPacket(arrivals);
  const options:SurveyPreviewRow[]=arrivals.map(incoming=>{
    const identity=comparable(incoming);
    const raw=identity ? firstByIdentity.get(identity) ?? [] : [];
    const overlapping=identity && (incomingByIdentity.get(identity)?.length ?? 0)>1;
    const base={incoming:publicOption(incoming),candidates:[]};
    if (incoming.work || incoming.otherSources || incoming.related || incoming.original) {
      return {...base,issue:"This incoming referral already has independent work, evidence or a survey review."};
    }
    if (!identity || overlapping || raw.length!==1) return {...base,issue:"No unique offer and suite match across both packets. Review separately."};
    const primary=raw[0], predecessor=primary.latestId ? predecessors.get(primary.latestId) : primary;
    if (!predecessor || primary.related || primary.unsafe || comparable(predecessor)!==identity ||
        Date.parse(incoming.sourceAt)<=Date.parse(predecessor.sourceAt)) {
      return {...base,issue:"This option has a different or newer evidence history. Review separately."};
    }
    const changes=changesBetween(predecessor,incoming);
    return {...base,issue:null,candidates:[{primary:publicOption(primary),predecessor:publicOption(predecessor),
      kind:changes.length ? "correction" : "repeat",changes}]};
  });
  return {options};
}

function verify(option:SurveyOption,id:string,key:string,revision:string,version:number) {
  if (option.siteId!==id || option.key!==key || option.revision!==revision || option.version!==version) {
    conflict("The selected source or its predecessor changed. Refresh the comparison.");
  }
}
async function lockSites(sql:Sql,ids:string[]) {
  // Serialize receipt batches across reviewers and with both intake paths. All ordinary
  // site writes/child FK inserts then take a conflicting row lock on the touched sites.
  await sql.query("SELECT pg_advisory_xact_lock(hashtext('acquisition-source-bindings'))");
  await sql.query("SELECT id FROM acq_sites WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE",[[...new Set(ids)].sort()]);
}
export async function reviewSurveyBatch(sql:Sql,actor:string,commands:Mapping[]) {
  await lockSites(sql,commands.flatMap(c=>[c.primaryId,c.incomingId,c.predecessorId]));
  const preview=await previewSurveyOptions(sql,commands[0].primaryId,commands[0].incomingId);
  const used=new Set<string>();
  const results=[];
  for (const cmd of commands) {
    const row=preview.options.find(r=>r.incoming.siteId===cmd.incomingId);
    const candidate=row?.candidates.find(c=>c.primary.siteId===cmd.primaryId);
    if (!row || !candidate || used.has(cmd.primaryId) || used.has(cmd.incomingId) ||
        cmd.sameOffer!==true || cmd.sameSuite!==true) {
      throw new InputError("Each reviewed option must have a unique, current offer and suite match.",409);
    }
    verify(row.incoming,cmd.incomingId,cmd.incomingKey,cmd.incomingRevision,cmd.incomingVersion);
    verify(candidate.primary,cmd.primaryId,cmd.primaryKey,cmd.primaryRevision,cmd.primaryVersion);
    verify(candidate.predecessor,cmd.predecessorId,cmd.predecessorKey,cmd.predecessorRevision,cmd.predecessorVersion);
    used.add(cmd.primaryId); used.add(cmd.incomingId);
    const {kind,changes}=candidate;
    await sql.query(`INSERT INTO acq_survey_reviews(primary_id,incoming_id,predecessor_id,primary_key,primary_revision,
      incoming_key,incoming_revision,predecessor_key,predecessor_revision,incoming_version,kind,changes,actor,reason)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14)`,[
      cmd.primaryId,cmd.incomingId,cmd.predecessorId,cmd.primaryKey,cmd.primaryRevision,cmd.incomingKey,cmd.incomingRevision,
      cmd.predecessorKey,cmd.predecessorRevision,cmd.incomingVersion,kind,JSON.stringify(changes),actor,cmd.reason,
    ]);
    if (kind==="correction") await sql.query("UPDATE acq_sites SET version=version+1,updated_at=now() WHERE id=$1",[cmd.primaryId]);
    results.push({primaryId:cmd.primaryId,incomingId:cmd.incomingId,kind});
  }
  return {results};
}
export async function reviewSurveyOption(sql:Sql,actor:string,command:Mapping) {
  return (await reviewSurveyBatch(sql,actor,[command])).results[0];
}

// A change limited to explicitly labelled monetary terms cannot move the
// premises. Unknown excerpt edits can include a changed pin, parcel or suite.
export function potentialPhysicalCorrection(alias:"r"|"l") {
  const terms="(rent|quoted rent|asking rent|monthly rent|asking price|sale price)";
  const withoutPriceLines=(side:"before"|"after")=>
    `btrim(regexp_replace(coalesce(c->>'${side}',''), '^[[:blank:]]*${terms}[[:blank:]]*:[^\\n\\r]*', '', 'gim'))`;
  return `${alias}.kind='correction' AND (jsonb_array_length(${alias}.changes)=0 OR EXISTS(
    SELECT 1 FROM jsonb_array_elements(${alias}.changes) c WHERE NOT (
      coalesce(c->>'field','') ~* '^(quoted |source field · )${terms}$'
      OR (c->>'field'='Property excerpt' AND ${withoutPriceLines("before")}=${withoutPriceLines("after")}))))`;
}

export async function surveySchemaReady(sql:Sql) {
  const {rows}=await sql.query<{ready:boolean}>("SELECT to_regclass('acq_survey_safe_links') IS NOT NULL AS ready");
  return rows[0]?.ready===true;
}
export async function surveyOptionHistory(sql:Sql,siteId:string) {
  const primary=(await sql.query<{id:string;version:number}>(`SELECT id,version FROM acq_sites WHERE id=COALESCE(
    (SELECT r.primary_id FROM acq_survey_reviews r LEFT JOIN acq_survey_withdrawals w ON w.review_id=r.id
     WHERE r.incoming_id=$1 AND NOT EXISTS (SELECT 1 FROM acq_survey_links l WHERE l.primary_id=$1)
     ORDER BY (w.review_id IS NULL) DESC,r.id DESC LIMIT 1),$1::uuid)`,[siteId])).rows[0];
  if (!primary) throw new InputError("Survey option was not found.",404);
  // Join exact observations from each review, even after native source drift or withdrawal.
  const result=await sql.query<SurveyHistoryEntry>(`WITH first AS (
    SELECT primary_key,primary_revision FROM acq_survey_reviews WHERE primary_id=$1 ORDER BY id LIMIT 1
  ), entries AS (
    SELECT 0 AS sequence,$1::uuid AS site_id,primary_key AS key,primary_revision AS rev,'original' AS kind,
      '[]'::jsonb AS changes,NULL::text AS actor,NULL::text AS reason,NULL::int AS review_id,true AS active,
      NULL::timestamptz AS recorded_at,NULL::jsonb AS withdrawal,NULL::jsonb AS predecessor FROM first
    UNION ALL
    SELECT r.id,r.incoming_id,r.incoming_key,r.incoming_revision,r.kind,r.changes,r.actor,r.reason,r.id,
      w.review_id IS NULL,r.recorded_at,CASE WHEN w.review_id IS NOT NULL THEN
        jsonb_build_object('actor',w.actor,'reason',w.reason,'at',w.recorded_at) END,
      jsonb_build_object('siteId',r.predecessor_id,'key',r.predecessor_key,'revision',r.predecessor_revision,'sourceUrl',prev.payload->>'sourceUrl')
    FROM acq_survey_reviews r LEFT JOIN acq_survey_withdrawals w ON w.review_id=r.id
    JOIN acq_observations prev ON (prev.source_system,prev.source_key,prev.revision)=('gmail',r.predecessor_key,r.predecessor_revision)
    WHERE r.primary_id=$1
  ) SELECT e.site_id AS "siteId",e.key,e.rev AS revision,v.version,e.kind,e.changes,e.actor,e.reason,
    e.review_id AS "reviewId",e.active,e.recorded_at AS "recordedAt",e.withdrawal,e.predecessor,
    o.payload->>'siteName' AS name,o.payload->>'address' AS address,o.payload->>'sourceUrl' AS "sourceUrl",
    COALESCE(o.payload->'facts'->>'Submission date',o.payload->>'sourceUpdatedAt',o.payload->>'observedAt') AS "sourceAt"
    FROM entries e JOIN acq_sites v ON v.id=e.site_id JOIN acq_observations o
    ON (o.source_system,o.source_key,o.revision)=('gmail',e.key,e.rev) ORDER BY e.sequence`,[primary.id]);
  return {primaryId:primary.id,primaryVersion:primary.version,entries:result.rows};
}

export async function withdrawSurveyReview(sql:Sql,actor:string,cmd:z.infer<typeof withdrawal>) {
  await lockSites(sql,[cmd.primaryId,cmd.incomingId]);
  const latest=(await sql.query<{id:number;incoming_id:string;primary_version:number;incoming_version:number;kind:Kind}>(`
    SELECT l.id,l.incoming_id,p.version AS primary_version,i.version AS incoming_version,l.kind
    FROM acq_survey_links l JOIN acq_sites p ON p.id=l.primary_id JOIN acq_sites i ON i.id=l.incoming_id
    WHERE l.primary_id=$1 ORDER BY l.id DESC LIMIT 1`,[cmd.primaryId])).rows[0];
  if (!latest || latest.id!==cmd.reviewId || latest.incoming_id!==cmd.incomingId ||
      latest.primary_version!==cmd.primaryVersion || latest.incoming_version!==cmd.incomingVersion) {
    conflict("The latest survey review changed. Refresh its history before withdrawing.");
  }
  await sql.query("INSERT INTO acq_survey_withdrawals(review_id,actor,reason) VALUES($1,$2,$3)",[cmd.reviewId,actor,cmd.reason]);
  // Invalidate both sides even for an unchanged forward. An older browser preview
  // cannot recreate a withdrawn association after both sources look identical again.
  await sql.query("UPDATE acq_sites SET version=version+1,updated_at=now() WHERE id=ANY($1::uuid[])",[[cmd.primaryId,cmd.incomingId]]);
  return {primaryId:cmd.primaryId,incomingId:cmd.incomingId,reviewId:cmd.reviewId};
}
