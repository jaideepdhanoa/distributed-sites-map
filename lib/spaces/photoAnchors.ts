import {photoFields} from "./photoFields";
import {createHash,randomUUID} from "node:crypto";
import {z} from "zod";
import clip from "polygon-clipping";
import {isHistoricalCapture} from "./angleCoverage";
import {consumeAskCredit} from "@/lib/ask/cap";
import {sourcePhoto} from "@/lib/photos/source";
import {isolatedKey} from "@/lib/preview/safety";
import {redisCommand} from "@/lib/redisCommand";
import {groundScreenSource, loadAutomaticPhotoInputs, type GroundReceipt} from "./automatedGround";
import {generationSource,photoEvidenceRevision} from "./generateOptions";
import {groundFootprintId} from "./groundEvidence";
import {nextGroundJobs} from "./groundQueue";
import {groundScreenModel} from "./groundScreenModel";
import {redrawPhotoCandidates} from "./photoRedraft";
import {assessmentSchema} from "./assessmentLoad";
import {matchPhotoAreas} from "./photoAnchorModel";
import type {Assessment,Zone} from "./options";
import type {BoundPhotoCheck} from "./photoChecks";
import {type SpaceSite, type SpaceAssessment} from "./spacePortfolio";

const digest = (data:string|Buffer) => createHash("sha256").update(data).digest("hex");
const anchor = z.object({id:z.string(),field:z.string(),landmark:z.string().trim().min(1).max(1200)});
const links = z.array(anchor).max(18);
type Link = z.infer<typeof anchor>;
const proposal=z.object({lead:z.string(),zone:assessmentSchema.shape.zones.element,landmark:z.string().trim().min(1).max(1200)});
const savedMatches=z.object({links,proposals:z.array(proposal).max(18)});
type Proposal=z.infer<typeof proposal>;
type Entry = SpaceSite & {assessment:SpaceAssessment|null};
type Retained = GroundReceipt["findings"][number] & {effect:"candidate"|"constraint";id:string};
function leads(receipt:GroundReceipt) {
  const seen = new Set<string>();
  return receipt.findings.flatMap(f => {
    if (f.effect === "unseen") return [];
    const id=digest(JSON.stringify([f.sourceUrl,f.date,f.attribution,f.licenseUrl,f.imageDigest,f.area,f.effect,f.observation,f.nextCheck]));
    if (seen.has(id)) return [];
    seen.add(id);
    return [{...f,effect:f.effect,id} as Retained];
  });
}
function registration(site:Entry) {
  const a=site.assessment?.row;
  if (!a || a.status!=="reviewed" || !a.image || a.image.kind==="site-photo" || !(a.image.bounds || a.image.metersPerPixel)) return;
  const input=generationSource(site.source,a);
  if (!input?.registered || input.registered.id!==a.image.id) return;
  const fields=photoFields(a);
  if (new Set(fields.map(f=>f.id)).size!==fields.length) return;
  return {assessment:a,fields,aerial:input};
}
function anchorKey(site:SpaceSite, reg:NonNullable<ReturnType<typeof registration>>, items:Retained[], sha:string) {
  return isolatedKey("photo-area-match:v1:"+digest(JSON.stringify([groundScreenModel,site.id,sha,reg.aerial.name,
    reg.aerial.photo.analysis_permission,reg.aerial.photo.analysis_permission_ref,reg.assessment.revision,
    reg.assessment.image?.width,reg.assessment.image?.height,reg.assessment.image?.metersPerPixel,reg.assessment.image?.bounds,
    reg.assessment.zones.map(z=>[z.kind,z.id,z.label,z.points,z.driveAisle,z.approaches,z.fitHold,z.useRight?.status]),
    reg.fields.map(f=>f.id),items.map(f=>f.id)])));
}
function decode(raw:unknown) {
  if (typeof raw!=="string") return;
  try { return savedMatches.parse(JSON.parse(raw)); } catch { return; }
}
export function decisionPhotoChecks(receipt:GroundReceipt, matches:Link[] = [], assessment?:Assessment):BoundPhotoCheck[] {
  const fields=assessment && matches.length ? photoFields(assessment) : [];
  const checks = leads(receipt).map(({id,effect,area,observation,nextCheck,sourceUrl,date,attribution,licenseUrl}) => {
    const matching=matches.filter(link=>link.id===id);
    const match=matching.length===1 ? matching[0] : undefined;
    const current=match && fields.filter(field=>field.id===match.field);
    const field=current && current.length===1 ? current[0] : undefined;
    const zone=field?.zone;
    return {area:zone?.label ?? area,observedArea:area,observation,nextCheck,effect,sourceUrl,date,attribution,
      ...(licenseUrl ? {licenseUrl} : {}),...(field?.route ? {route:field.route} : {}),anchored:!!zone,...(zone && match ? {landmark:match.landmark,footprint:match.field} : {})};
  });
  return checks.sort((a,b)=>Number(b.effect==="constraint")-Number(a.effect==="constraint") || Number(b.anchored)-Number(a.anchored));
}
/** The aerial matcher accepts six independent frames and eighteen observations in one request. */
export function anchorBatches<T extends {sourceUrl:string;imageDigest?:string}>(items:T[]) {
  const batches:T[][]=[];
  let batch:T[]=[], images=new Set<string>();
  for(const item of items) {
    const image=item.imageDigest || item.sourceUrl;
    if(batch.length===18 || (!images.has(image) && images.size===6)) {
      batches.push(batch); batch=[]; images=new Set();
    }
    batch.push(item); images.add(image);
  }
  if (batch.length) batches.push(batch);
  return batches;
}
export async function preparePhotoDecisionChecks(entries:Entry[], receipts:Map<string,GroundReceipt>) {
  const checks=new Map<string,BoundPhotoCheck[]>();
  const preparations=entries.flatMap(site=>{
    const receipt=receipts.get(site.id);
    if(!receipt) return [];
    checks.set(site.id,decisionPhotoChecks(receipt));
    const reg=registration(site);
    return reg ? [{site,receipt,reg,items:leads(receipt)}] : [];
  });
  const jobs: {site:Entry;receipt:GroundReceipt;reg:NonNullable<ReturnType<typeof registration>>;items:Retained[];key:string;sha:string}[]=[];
  const pending:typeof jobs=[];
  const added=new Map<string,Zone[]>();
  if (preparations.length) {
    const rev=await photoEvidenceRevision(preparations.map(p=>p.reg.aerial.name));
    for (const job of preparations) {
      const sha=rev.hashes.get(job.reg.aerial.name);
      if (!sha || sha.slice(0,16)!==job.reg.assessment.image?.id) continue;
      for (const items of anchorBatches(job.items)) {
        jobs.push({...job,items,sha,key:anchorKey(job.site,job.reg,items,sha)});
      }
    }
  }
  const matchedBySite = new Map<string,{links:Link[];proposals:Proposal[]}>();
  for(let start=0;start<jobs.length;start+=128) {
    const group=jobs.slice(start,start+128);
    const values=await redisCommand(["MGET",...group.map(j=>j.key)]).catch(()=>null);
    if(!Array.isArray(values)) continue;
    group.forEach((job,i)=>{
      const result=decode(values[i]);
      if (!result) {pending.push(job);return;}
      const siteMatches=matchedBySite.get(job.site.id) || {links:[],proposals:[]};
      siteMatches.links.push(...result.links);
      siteMatches.proposals.push(...result.proposals);
      matchedBySite.set(job.site.id,siteMatches);
    });
  }
  for(const {site,receipt,reg,items} of preparations) {
    const matched=matchedBySite.get(site.id);
    if (!matched) continue;
    // Independent batches must still agree before adding any two proposed footprints.
    const active=new Set(items.filter(i=>!isHistoricalCapture(i.date)).map(i=>i.id));
    const currentProposals=matched.proposals.filter(p=>active.has(p.lead));
    const proposals=currentProposals.filter(p=>!currentProposals.some(other=>other.lead!==p.lead &&
      (other.zone.label===p.zone.label || clip.intersection([p.zone.points],[other.zone.points]).length>0)));
    const constructed=attachPhotoProposals(reg.assessment,items,matched.links,proposals);
    added.set(site.id,constructed.zones);
    const verified=decisionPhotoChecks(receipt,constructed.links,{...reg.assessment,zones:[...reg.assessment.zones,...constructed.zones]});
    checks.set(site.id,verified.map(c=>constructed.zones.some(z=>groundFootprintId(reg.assessment,z)===c.footprint) ? {...c,proposed:true} : c));
  }
  return {checks,pending,added};
}
/** Each lead can introduce one provisional footprint. The registered solver remains responsible for overlapping alternatives. */
export function attachPhotoProposals(assessment:Assessment, items:{id:string;effect:string}[], matches:Link[], proposed:Proposal[]) {
  const zones:Zone[]=[];
  const linked=[...matches];
  const usedNames=new Set(assessment.zones.map(z=>z.label.trim().toLowerCase()));
  const usedIds=new Set(assessment.zones.map(z=>z.id).filter(Boolean));
  for(const item of proposed) {
    if (!items.some(i=>i.id===item.lead && i.effect==="candidate") || linked.some(l=>l.id===item.lead) || item.zone.kind==="clear") continue;
    const label=item.zone.label.trim().toLowerCase(), id="photo-"+item.lead.slice(0,20);
    if (!label || usedNames.has(label) || usedIds.has(id)) continue;
    const zone:Zone={id,label:item.zone.label,kind:item.zone.kind,points:item.zone.points,check:item.zone.check,
      useRight:{status:"unconfirmed",detail:"Verify the photographed area, its operating release and vehicle access."}};
    usedNames.add(label); usedIds.add(id); zones.push(zone);
    linked.push({id:item.lead,field:groundFootprintId(assessment,zone),landmark:item.landmark});
  }
  return {zones,links:linked};
}
/** This limited worker may match old photo receipts without repeating their original image screen. */
export async function refreshPhotoMatches(prepared:Awaited<ReturnType<typeof preparePhotoDecisionChecks>>, signal:AbortSignal) {
  const queue=prepared.pending.map(job=>({...job.site,id:job.site.id+":"+job.key,ground:true,data:job}));
  const cursorKey=isolatedKey("photo-area-match:cursor:v1");
  const cursor=queue.length ? await redisCommand(["GET",cursorKey]) : undefined;
  const [next]=nextGroundJobs(queue,typeof cursor==="string"?cursor:null,1);
  if (!next || signal.aborted) return {pending:queue.length,attempted:0,matched:0};
  const job=next.job.data;
  const lock=job.key+":pending", token=randomUUID();
  if (await redisCommand(["SET",lock,token,"NX","EX",120])!=="OK") return {pending:queue.length,attempted:0,matched:0};
  let matched=0;
  try {
    if (decode(await redisCommand(["GET",job.key]))) return {pending:queue.length,attempted:0,matched:0};
    const input=groundScreenSource(job.site);
    const aerial=await sourcePhoto(job.reg.aerial.name,true);
    if (!aerial || !input || digest(aerial.body)!==job.sha) return {pending:queue.length,attempted:0,matched:0};
    const {inputs,issue}=await loadAutomaticPhotoInputs(input,signal,new Set(job.items.map(item=>item.sourceUrl)));
    const views=job.items.flatMap(item=>{
      const same=inputs.filter(frame=>frame.meta.sourceUrl===item.sourceUrl && frame.meta.date===item.date && frame.meta.attribution===item.attribution && frame.meta.licenseUrl===item.licenseUrl && (!item.imageDigest || digest(frame.bytes)===item.imageDigest));
      return same.length===1 ? [{id:item.id,area:item.area,description:item.observation,image:same[0].bytes}] : [];
    });
    if (!views.length && issue) return {pending:queue.length,attempted:0,matched:0};
    const credit=views.length && job.reg.fields.length ? await consumeAskCredit("space-ground-review") : {ok:true};
    if (!credit.ok) return {pending:queue.length,attempted:0,matched:0};
    const result=views.length && job.reg.fields.length ? await matchPhotoAreas({aerial:aerial.body,assessment:{...job.reg.assessment,zones:[...job.reg.assessment.zones,...job.reg.fields.filter(f=>f.route).map(f=>f.zone)]},fields:job.reg.fields,views,signal}) : [];
    const remaining=views.filter(v=>job.items.some(f=>f.id===v.id && f.effect==="candidate" && !isHistoricalCapture(f.date)) && !result.some(m=>m.id===v.id));
    if (remaining.length && !(await consumeAskCredit("space-ground-review")).ok) return {pending:queue.length,attempted:0,matched:0};
    const proposed=remaining.length ? await redrawPhotoCandidates({aerial:aerial.body,assessment:job.reg.assessment,views:remaining,signal,confirmedParcelOutline:true}) : [];
    const validated=savedMatches.parse({links:result,proposals:proposed});
    const saved=await redisCommand(["EVAL","if redis.call('get',KEYS[1]) == ARGV[1] then return redis.call('set',KEYS[2],ARGV[2],'EX',ARGV[3]) end",2,lock,job.key,token,JSON.stringify(validated),issue?21600:14*86400]);
    if (saved!=="OK") throw Error("Photo area match could not be saved.");
    matched=validated.links.length+validated.proposals.length;
  } finally {
    await redisCommand(["EVAL","if redis.call('get',KEYS[1]) == ARGV[1] then return redis.call('del',KEYS[1]) else return 0 end",1,lock,token]).catch(()=>undefined);
    await redisCommand(["SET",cursorKey,next.cursor]);
  }
  return {pending:queue.length,attempted:1,matched};
}
