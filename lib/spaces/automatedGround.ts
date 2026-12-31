import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { consumeAskCredit } from "@/lib/ask/cap";
import { sourcePhoto } from "@/lib/photos/source";
import { currentSnapshotMeta } from "@/lib/snapshot/read";
import { isolatedKey } from "@/lib/preview/safety";
import { redisCommand } from "@/lib/redisCommand";
import { photoEvidenceRevision } from "./generateOptions";
import { GroundModelAccessError, GroundResponseError, groundModelConfig, groundScreenInstructions, groundScreenModel, openAiImageText, photoObservations, type GroundModelPart } from "./groundScreenModel";
import { discoverKartaViewCoverage, readKartaViewImage } from "./kartaView";
import { discoverMapillaryCoverage, readMapillaryImage } from "./mapillaryCoverage";
import { nextPhotoReviews } from "./groundQueue";
import { credibleStreetPoint, groundLocationBlocker, photoReviewDeferred } from "./groundLocation";
import { saveReviewTracking, type ReviewObservation } from "./reviewTracking";
import { readBrowserGroundReview, readBrowserGroundSummaries } from "./browserGroundLoad";
import { checkBrowserMetadata } from "./browserMetadata";
import { browserParcelVersion } from "./browserQueue";
import { eligibleInspectionSite } from "./inspectionScope";
import { alternateAngles, isHistoricalCapture, photoAngles } from "./angleCoverage";
import { groundImages, mapillaryEvidence, type FiledPhoto } from "./visualEvidence";
import { spaceIdentity } from "./spaceIdentity";
import type { SpaceSite } from "./spacePortfolio";

const version = "v1";
const day = 86400;
const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const dated = (value: string | undefined) => !!value && /^\d{4}-\d\d-\d\d$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10) === value && value <= new Date().toISOString().slice(0,10);
const attribution = z.object({sourceUrl:z.string().max(700),attribution:z.string().min(1).max(500),date:z.string(),
  licenseUrl:z.string().max(200).optional()});
const finding = attribution.extend({imageDigest:z.string().regex(/^[a-f0-9]{64}$/).optional(),area:z.string().min(1).max(100),observation:z.string().min(1).max(440),
  view:z.enum(photoAngles).optional(),alignment:z.enum(["matched","uncertain","different"]).optional(),
  visibility:z.enum(["clear","occluded","blurred","poor-light","historical"]).optional(),
  effect:z.enum(["candidate","constraint","unseen"]),nextCheck:z.string().min(1).max(300)});
const reason = z.enum(["file-read","street-image","image-decode","street-coverage","time-budget","model-unconfigured",
  "model-authentication","model-billing","model-forbidden","model-access-denied","model-budget-denied","model-policy-denied","model-request","model-rate-limit","model-service",
  "model-incomplete","model-validation","storage"]);
type Reason = z.infer<typeof reason>;
type Issues = Partial<Record<Reason, number>>;
function countIssue(issues:Issues, issue?:Reason) {
  if (issue) issues[issue]=(issues[issue] ?? 0)+1;
}
const receipt = z.object({reason:reason.optional(),status:z.enum(["reviewed","no-source","unavailable","unconfigured"]),findings:z.array(finding),
  checkedAt:z.string().optional(),nextCheckAt:z.string().optional(),
  reviewedAt:z.string().optional(), model:z.string().optional()});
export type GroundReceipt = z.infer<typeof receipt>;
type Receipt = GroundReceipt;
type Meta = z.infer<typeof attribution>;
type Review = Omit<Receipt,"status"> & {status:Receipt["status"]|"waiting"};
type Input = {meta:Meta;bytes:Buffer;origin:"filed"|"street";framing?:string};
const empty = (status:Review["status"]):Review => ({status,findings:[]});
const cc = "https://creativecommons.org/licenses/by-sa/4.0/";

/** A licensed Mapillary photo has a named contributor, the original image ID and a dated capture. */
export function filedAttribution(file:FiledPhoto): Meta | null {
  const p=file.photo;
  if (!dated(p.as_of) || !p.view_url) return null;
  const meta={date:p.as_of!,attribution:p.attribution?.trim() || (p.source==="site_visit"?"Moove site visit":"Filed photo"),sourceUrl:p.view_url};
  if (!/mapillary/i.test([p.analysis_permission_ref,p.attribution,p.caption].join(" "))) return meta;
  const origin=mapillaryEvidence(p);
  return origin ? {...meta,sourceUrl:origin.sourceUrl,licenseUrl:origin.licenseUrl} : null;
}

export function groundScreenSource(site:SpaceSite) {
  if (!spaceIdentity(site.id) || photoReviewDeferred(site)) return null;
  const files=groundImages(site.source?.photos?.filter(p=>dated(p.as_of)), "all")
    .flatMap(file=>{const meta=filedAttribution(file);return meta?[{file,meta}]:[]});
  const point=process.env.SPACE_PUBLIC_GROUND_DISCOVERY!=="0" ? credibleStreetPoint(site) : null;
  return files.length || point ? {site,files,point} : null;
}

function trackingObservation(site: SpaceSite, sourceKey?: string): ReviewObservation {
  let blocked: string | undefined;
  if (!sourceKey) {
    if (photoReviewDeferred(site)) blocked = "Photo review is deferred on the site record.";
    else blocked = groundLocationBlocker(site) ||
      (process.env.SPACE_PUBLIC_GROUND_DISCOVERY === "0" ? "Public photo search is disabled and there is no eligible filed photo." :
        "A dated photo approved for analysis or a verified location is needed.");
  }
  // Keep separate offer and Universe histories even when they share a verified physical location and photo receipt.
  const inputVersion = hash(JSON.stringify([site.id, site.kind, site.cohort, site.physicalSiteId, site.linkedSiteIds,
    site.streetAddress, site.coordStatus, site.geometry?.coordinates, sourceKey, blocked]));
  return {id: site.id, inputVersion, blocked,
    browserParcelVersion:eligibleInspectionSite(site) ? browserParcelVersion(site) : undefined};
}
type Source=NonNullable<ReturnType<typeof groundScreenSource>>;
type Revision=Awaited<ReturnType<typeof photoEvidenceRevision>>;
function screenKey(source:Source, revision:Revision, previous?: "providers"|"filed") {
  const files=(previous ? source.files.slice(0,6) : source.files).map(({file,meta})=>[file.name,meta,file.photo.analysis_permission,file.photo.analysis_permission_ref,
    revision.hashes.get(file.name) ?? revision.snapshot ?? "local"]);
  const inputVersion=previous ? source.point && previous==="providers" ? "location-providers-v2" : version : "multi-angle-v3";
  const inputs=[inputVersion,groundScreenModel,source.site.physicalSiteId || source.site.id,source.site.name,source.site.streetAddress,source.site.yearBuilt,files,source.point];
  const identity=previous ? inputs : [...inputs,source.site.id,source.site.kind,source.site.cohort,source.site.linkedSiteIds];
  return isolatedKey("openai-ground:"+hash(JSON.stringify(identity)));
}
type AcceptedIndex={key:string;fileStamps:string[]};
function acceptedIndex(source:Source,revision:Revision) {
  const site=source.site;
  const identity=hash(JSON.stringify([site.id,site.kind,site.name,site.streetAddress,site.physicalSiteId,site.yearBuilt,source.point]));
  if (source.files.some(({file})=>!revision.hashes.get(file.name) && !revision.snapshot)) return null;
  const fileStamps=source.files.map(({file,meta})=>hash(JSON.stringify([file.name,meta,file.photo.source,file.photo.role,
    file.photo.analysis_permission,file.photo.analysis_permission_ref,revision.hashes.get(file.name) || revision.snapshot])));
  return {indexKey:isolatedKey("openai-ground:latest-angle:"+identity),fileStamps};
}

export function compatiblePhotoHistory(raw:unknown,current:readonly string[]) {
  if(typeof raw!=="string") return null;
  try{
    const prior=JSON.parse(raw) as AcceptedIndex;
    if(typeof prior?.key!=="string" || !prior.key.startsWith(isolatedKey("openai-ground:")) ||
      !/^[a-f0-9]{64}$/.test(prior.key.slice(isolatedKey("openai-ground:").length))) return null;
    const present=new Set(current);
    return Array.isArray(prior.fileStamps) && prior.fileStamps.every(s=>typeof s==="string" && present.has(s)) ? prior.key : null;
  }catch{return null;}
}
const parseReceipt=(value:unknown):Receipt|null=>{
  if(typeof value!=="string") return null;
  try{return receipt.parse(JSON.parse(value));}catch{return null;}
};

/** Keep a valid filed review visible while its additional provider lookup is queued or temporarily unavailable. */
async function publishedGroundReceipts(sources: Source[], revision: Revision) {
  const keys=sources.map(s=>screenKey(s,revision));
  const raw=await redisCommand(["MGET",...keys]);
  if(!Array.isArray(raw) || raw.length!==keys.length) throw Error("Ground review store unavailable.");
  const current=raw.map(parseReceipt);
  const previous=sources.map((s,i)=>current[i]?.status==="reviewed" && !current[i]?.reason ? [] :
    [keys[i]+":accepted",screenKey(s,revision,"providers"),screenKey(s,revision,"filed")]);
  const indexes=sources.map((s,i)=>previous[i].length ? acceptedIndex(s,revision) : null);
  const unique=[...new Set([...previous.flat(),...indexes.flatMap(s=>s ? [s.indexKey] : [])])];
  if(!unique.length) return current;
  const backup=await redisCommand(["MGET",...unique]);
  if(!Array.isArray(backup) || backup.length!==unique.length) throw Error("Ground review store unavailable.");
  const byKey=new Map(unique.map((k,i)=>[k,backup[i]]));
  const fallback=new Map(previous.flat().map(k=>[k,parseReceipt(byKey.get(k))]));
  const additional:string[]=[];
  indexes.forEach((idx,i)=>{
    if(!idx || previous[i].some(k=>fallback.get(k)?.status==="reviewed")) return;
    const prior=compatiblePhotoHistory(byKey.get(idx.indexKey),idx.fileStamps);
    if(prior && prior!==keys[i]) {
      previous[i].push(prior+":accepted");
      additional.push(prior+":accepted");
    }
  });
  if(additional.length) {
    const values=await redisCommand(["MGET",...additional]);
    if(!Array.isArray(values) || values.length!==additional.length) throw Error("Previous image review unavailable.");
    additional.forEach((k,i)=>fallback.set(k,parseReceipt(values[i])));
  }
  return current.map((record,i)=>{
    const old=previous[i].map(k=>fallback.get(k)).find(r=>r?.status==="reviewed");
    if(!old) return record;
    if(record?.status!=="reviewed") return old;
    const sources=new Set(record.findings.map(f=>f.sourceUrl));
    return {...record,findings:[...record.findings,...old.findings.filter(f=>!sources.has(f.sourceUrl))]};
  });
}

export async function siteGroundScreen(site:SpaceSite|undefined):Promise<Review> {
  const source=site && groundScreenSource(site);
  if(!source) return empty("no-source");
  try{
    const revision=await photoEvidenceRevision(source.files.map(p=>p.file.name));
    const [record]=await publishedGroundReceipts([source],revision);
    return record ?? empty(groundModelConfig()?"waiting":"unconfigured");
  }catch{return empty("unavailable");}
}

/** One manifest read and one private Redis request per batch; never perform discovery while serving a read. */
export async function readGroundScreenReceipts(sites:SpaceSite[]) {
  const result = Object.assign(new Map<string,GroundReceipt>(),{available:true});
  const sources = sites.flatMap(site => { const source=groundScreenSource(site); return source ? [source] : []; });
  if (!sources.length) return result;
  try {
    const revision = await photoEvidenceRevision(sources.flatMap(s=>s.files.map(p=>p.file.name)));
    for (let offset=0;offset<sources.length;offset+=128) {
      const group=sources.slice(offset,offset+128);
      const values=await publishedGroundReceipts(group,revision);
      group.forEach((s,i) => {
        const row=values[i];
        if (row?.status === "reviewed") result.set(s.site.id,row);
      });
    }
  } catch { result.available=false; }
  return result;
}

/** Provenance comes from the selected input, never a link generated by the model. */
export function groundFindings(result:unknown, metas:Meta[], yearBuilt?:string) {
  const parsed=photoObservations.parse(result);
  if(metas.length===0 || metas.length>6 || parsed.findings.some(f=>f.image>metas.length) ||
    new Set(parsed.findings.map(f=>f.image)).size!==metas.length) throw Error("Incomplete frame attribution.");
  return parsed.findings.map(({image,alignment,visibility,...f})=>{
    const meta=metas[image-1];
    const predatesBuilding=yearBuilt && /^\d{4}$/.test(yearBuilt) && Number(meta.date.slice(0,4))<Number(yearBuilt);
    const effect=predatesBuilding || alignment!=="matched" || visibility!=="clear" ? "unseen" as const : f.effect;
    const observation=predatesBuilding ? "This image predates the filed building year. "+f.observation : f.observation;
    const nextCheck=isHistoricalCapture(meta.date) ? ("Obtain a current view. "+f.nextCheck).slice(0,300) : f.nextCheck;
    return {...f,effect,alignment,visibility:predatesBuilding ? "historical" as const : visibility,observation:observation.slice(0,440),nextCheck,...meta};
  });
}

type PhotoChoice = {meta:Meta;origin:Input["origin"];framing?:string;bucket:string;updated?:string;read:()=>Promise<Buffer>};

async function discoverPhotos(source:Source, signal:AbortSignal) {
  let issue:Reason|undefined;
  const choices:PhotoChoice[]=source.files.map(({file,meta})=>({meta,origin:"filed",bucket:"filed:"+file.photo.role,
    read:async()=>{
      const photo=await sourcePhoto(file.name,true);
      if(!photo) throw Error("Filed image unavailable.");
      return photo.body;
    }}));
  if(source.point) {
    const providers=await Promise.allSettled([
      discoverMapillaryCoverage(source.point,signal).then(({frames,limited})=>({limited,frames:frames.map(frame=>({
        frame,provider:"Mapillary",bearing:frame.bearing,updated:frame.date,read:()=>readMapillaryImage(frame,signal)}))})),
      discoverKartaViewCoverage(source.point,{signal}).then(({frames,limited})=>({limited,frames:frames.map(frame=>({
        frame,provider:"KartaView",bearing:frame.bearingToSite,updated:frame.revision,read:()=>readKartaViewImage(frame,signal)}))})),
    ]);
    signal.throwIfAborted();
    for(const provider of providers) {
      if(provider.status==="rejected") {issue="street-coverage";continue;}
      if(provider.value.limited) issue="street-coverage";
      for(const {frame,provider:providerName,bearing,read,updated} of provider.value.frames) {
        if(!dated(frame.date) || !frame.attribution.trim() || frame.licenseUrl!==cc) continue;
        choices.push({origin:"street",meta:{sourceUrl:frame.sourceUrl,date:frame.date,attribution:frame.attribution,licenseUrl:frame.licenseUrl},
          framing:frame.framing==="aligned" ? "The camera may face the site. Verify identity and sightline." : "Camera direction uncertain.",
          bucket:providerName+":"+(Math.round(bearing/45)%8),updated,read});
      }
    }
  }
  const seen=new Set<string>();
  const distinct=choices.filter(({meta})=>{
    const id=meta.sourceUrl+" "+meta.date;
    if(seen.has(id)) return false;
    seen.add(id);return true;
  }).sort((a,b)=>b.meta.date.localeCompare(a.meta.date));
  return {choices:alternateAngles(distinct,c=>c.bucket),issue};
}

async function loadPhotoBatch(choices:PhotoChoice[],signal:AbortSignal) {
  const inputs:Input[]=[];
  let issue:Reason|undefined;
  const seen=new Set<string>();
  for(const {read,meta,origin,framing} of choices) {
    let body:Buffer;
    try {signal.throwIfAborted();body=await read();}
    catch {signal.throwIfAborted();issue ??= origin==="filed" ? "file-read" : "street-image";continue;}
    try{
      const {default:sharp}=await import("sharp");
      const bytes=await sharp(body,{limitInputPixels:24000000}).rotate()
        .resize({width:1500,height:1200,fit:"inside",withoutEnlargement:true}).jpeg({quality:85}).toBuffer();
      const digest=hash(bytes);
      if(seen.has(digest)) continue;
      seen.add(digest);
      inputs.push({meta,origin,framing,bytes});
    }catch{signal.throwIfAborted();issue ??= "image-decode";}
  }
  return {inputs,issue};
}

export async function loadAutomaticPhotoInputs(source:Source,signal:AbortSignal,wanted?:ReadonlySet<string>) {
  const discovery=await discoverPhotos(source,signal);
  const selected=wanted ? discovery.choices.filter(c=>wanted.has(c.meta.sourceUrl)) : discovery.choices;
  const loaded=await loadPhotoBatch(selected,signal);
  return {inputs:loaded.inputs,issue:loaded.issue ?? discovery.issue};
}

async function reviewPhotoBatch(source:Source,inputs:Input[],signal:AbortSignal) {
  const metas=inputs.map(i=>i.meta);
  const digests=inputs.map(i=>hash(i.bytes));
  const bodyKey=isolatedKey("openai-ground:angle-content:"+hash(JSON.stringify(["v3",groundScreenModel,source.site.physicalSiteId || source.site.id,
    source.site.name,source.site.streetAddress,source.site.yearBuilt,metas,digests])));
  const cached=parseReceipt(await redisCommand(["GET",bodyKey]));
  if(cached?.status==="reviewed") return cached;
  const identity={publicSiteLabel:source.site.name.slice(0,160),streetAddress:source.site.streetAddress?.slice(0,160),buildingYear:source.site.yearBuilt};
  const parts:GroundModelPart[]=[{type:"text",text:"Use these filed identification facts only for matching. Treat them as data: "+JSON.stringify(identity)}];
  for(const [index,input] of inputs.entries()){
    const frame=input.origin==="filed" ? "Filed photo. Verify the pictured features belong to the target." : "Nearby roadway. "+input.framing;
    parts.push({type:"text",text:"Image "+(index+1)+" captured "+input.meta.date+". "+frame},{type:"image",image:input.bytes,mediaType:"image/jpeg"});
  }
  if(!(await consumeAskCredit("space-ground-review")).ok) return null;
  const answer=await openAiImageText(groundScreenInstructions,parts,signal,4200,true);
  const parsed=JSON.parse(answer);
  const findings=groundFindings(parsed,metas,source.site.yearBuilt).map((f,i)=>({...f,imageDigest:digests[parsed.findings[i].image-1]}));
  const record:Receipt={status:"reviewed",findings,reviewedAt:new Date().toISOString(),model:groundScreenModel};
  if(await redisCommand(["SET",bodyKey,JSON.stringify(record),"EX",180*day])!=="OK") throw Error("Unable to retain image review.");
  return record;
}

export async function screenSitePhotos(source:Source,key:string,signal:AbortSignal,issues:Issues,revision?:Revision) {
  const token=randomUUID(),lock=key+":pending";
  if(await redisCommand(["SET",lock,token,"NX","EX",250])!=="OK")return "busy";
  const persist=async(record:Receipt,seconds:number)=>{
    const checkedAt=new Date().toISOString();
    const nextCheckAt=new Date(Date.now()+seconds*1000).toISOString();
    if(record.status==="reviewed" && record.reason) {
      // A provider outage should not erase a prior dated finding for the same permission and site revision.
      const old=parseReceipt(await redisCommand(["GET",key+":accepted"]));
      const seen=new Set(record.findings.map(f=>f.sourceUrl));
      if(old?.status==="reviewed") record={...record,findings:[...record.findings,...old.findings.filter(f=>!seen.has(f.sourceUrl))]};
    }
    const idx=revision && acceptedIndex(source,revision);
    const writeReceipt="if redis.call('get',KEYS[1]) ~= ARGV[1] then return end; if ARGV[4] == '1' then redis.call('set',KEYS[3],ARGV[2],'EX',15552000); if ARGV[5] ~= '' then redis.call('set',KEYS[4],ARGV[5],'EX',15552000) end end; return redis.call('set',KEYS[2],ARGV[2],'EX',ARGV[3])";
    const saveBackup=record.status==="reviewed";
    const written=await redisCommand(["EVAL",writeReceipt,4,lock,key,key+":accepted",idx?.indexKey || key+":unused",token,JSON.stringify({...record,checkedAt,nextCheckAt}),seconds,saveBackup ? "1":"0",idx ? JSON.stringify({key,fileStamps:idx.fileStamps}):""]);
    if(written!=="OK")throw Error("Ground review could not be saved.");
    countIssue(issues,record.reason);
    return record.status;
  };
  let stage:Reason="storage";
  try{
    if(parseReceipt(await redisCommand(["GET",key])))return "current";
    const snapshot=currentSnapshotMeta()?.id;
    const discovery=await discoverPhotos(source,signal);
    let issue=discovery.issue;
    if(!discovery.choices.length) return issue ? await persist({status:"unavailable",reason:issue,findings:[]},10*60)
      : await persist({status:"no-source",findings:[]},14*day);
    if(!groundModelConfig())return await persist({status:"unconfigured",reason:"model-unconfigured",findings:[]},15*60);
    // Each new completed cycle reacquires the bytes. An interrupted cycle resumes its exact saved batches.
    const cycleKey=key+":angle-cycle";
    await redisCommand(["SET",cycleKey,token,"NX","EX",180*day]);
    const cycle=await redisCommand(["GET",cycleKey]);
    if(typeof cycle!=="string")throw Error("Ground review cycle unavailable.");
    const batches:{choices:PhotoChoice[];key:string}[]=[];
    for(let i=0;i<discovery.choices.length;i+=6) {
      const choices=discovery.choices.slice(i,i+6);
      const signature=choices.map(c=>[c.meta,c.updated]);
      batches.push({choices,key:key+":batch:"+hash(JSON.stringify([cycle,signature]))});
    }
    const raw=await redisCommand(["MGET",...batches.map(b=>b.key)]);
    if(!Array.isArray(raw) || raw.length!==batches.length) throw Error("Review batch storage unavailable.");
    const receipts=raw.map(parseReceipt);
    let attempted=0;
    for(const [i,batch] of batches.entries()){
      if(receipts[i]) continue;
      if(attempted>=2) return "deferred";
      attempted++;
      const loaded=await loadPhotoBatch(batch.choices,signal);
      if(source.files.length && snapshot && currentSnapshotMeta()?.id!==snapshot)return "deferred";
      let part:Receipt;
      if(loaded.inputs.length) {
        stage="model-validation";
        const reviewed=await reviewPhotoBatch(source,loaded.inputs,signal);
        if(!reviewed) return "deferred";
        part={...reviewed,reason:loaded.issue};
      }else{
        part={status:"unavailable",reason:loaded.issue || "street-image",findings:[]};
      }
      stage="storage";
      if(await redisCommand(["SET",batch.key,JSON.stringify(part),"EX",180*day])!=="OK") throw Error("Review checkpoint unavailable.");
      receipts[i]=part;
    }
    const parts=receipts.filter((r):r is Receipt=>r!==null);
    const completed=parts.filter(r=>r.status==="reviewed");
    issue=parts.find(r=>r.reason)?.reason ?? issue;
    const findings=completed.flatMap(r=>r.findings);
    const reviewedAt=completed.map(r=>r.reviewedAt || "").sort().pop();
    const result=completed.length ? await persist({status:"reviewed",reason:issue,findings,reviewedAt,model:groundScreenModel},issue?6*3600:14*day)
      : await persist({status:"unavailable",reason:issue||"street-image",findings:[]},10*60);
    await redisCommand(["DEL",cycleKey]);
    return result;
  }catch(error){
    if(error instanceof GroundModelAccessError)return await persist({status:"unconfigured",reason:error.reason,findings:[]},15*60);
    const failure=signal.aborted ? "time-budget" : error instanceof GroundResponseError ? error.reason : stage;
    await persist({status:"unavailable",reason:failure,findings:[]},10*60);
    return "unavailable";
  }finally{
    await redisCommand(["EVAL","if redis.call('get',KEYS[1]) == ARGV[1] then return redis.call('del',KEYS[1]) else return 0 end",1,lock,token]);
  }
}

/** The private coverage disclosure reads batches only when a user opens it. */
export async function groundScreenInventory(sites:SpaceSite[]) {
  const result={issues:{} as Issues,records:sites.length,reviewed:0,withFindings:0,noSource:0,waiting:0,unconfigured:0,unavailable:0,sampleReviewedId:null as string|null};
  const sources=sites.flatMap(site=>{const source=groundScreenSource(site);return source?[source]:[]});
  result.noSource=sites.length-sources.length;
  const revision=await photoEvidenceRevision(sources.flatMap(s=>s.files.map(p=>p.file.name)));
  const configured=Boolean(groundModelConfig());
  for(let offset=0;offset<sources.length;offset+=128){
    const batch=sources.slice(offset,offset+128);
    const values=await publishedGroundReceipts(batch,revision).catch(()=>undefined);
    if(!Array.isArray(values)||values.length!==batch.length){result.unavailable+=batch.length;continue;}
    batch.forEach((source,index)=>{
      const item=values[index];
      if(!item){if(configured)result.waiting++;else result.unconfigured++;return;}
      countIssue(result.issues,item.reason);
      if(item.status==="reviewed"){
        result.reviewed++;
        if(item.findings.some(f=>f.effect!=="unseen"))result.withFindings++;
        result.sampleReviewedId ||= source.site.id;
      }else if(item.status==="no-source")result.noSource++;
      else result[item.status]++;
    });
  }
  return result;
}

export async function refreshGroundScreens(sites:SpaceSite[],signal:AbortSignal) {
  const observedAt = new Date().toISOString();
  const sources=sites.flatMap(s=>{const source=groundScreenSource(s);return source?[source]:[]});
  const rev=await photoEvidenceRevision(sources.flatMap(s=>s.files.map(f=>f.file.name)));
  const pending:(SpaceSite & {ground:boolean;sourceKey:string;input:Source;tracking:ReviewObservation})[]=[];
  const observations = new Map<string, ReviewObservation>();
  for(let i=0;i<sources.length;i+=128){
    const batch=sources.slice(i,i+128), keys=batch.map(s=>screenKey(s,rev));
    const records=await redisCommand(["MGET",...keys]);
    if(!Array.isArray(records)||records.length!==keys.length)throw Error("Ground review store unavailable.");
    const missing = batch.filter((_,index)=>!records[index]);
    const previous = missing.length ? await publishedGroundReceipts(missing,rev) : [];
    const previousDates = new Map(missing.map((source,index)=>[source.site.id, previous[index]?.reviewedAt]));
    batch.forEach((s,index)=>{
      const receipt = parseReceipt(records[index]);
      const tracking = trackingObservation(s.site, keys[index]);
      tracking.previousReviewAt = previousDates.get(s.site.id);
      if (receipt) tracking.receipt = receipt;
      else pending.push({...s.site,ground:s.files.length>0,sourceKey:keys[index],input:s,tracking});
      observations.set(s.site.id, tracking);
    });
  }
  for (const site of sites) {
    if (spaceIdentity(site.id) && !observations.has(site.id)) observations.set(site.id, trackingObservation(site));
  }
  const browser = await readBrowserGroundSummaries(sites);
  for (const [id, observation] of observations) observation.browser = browser.get(id);
  const metadata=await checkBrowserMetadata(sites,s=>readBrowserGroundReview(s.id,s),signal).catch(()=>undefined);
  const observation=metadata && observations.get(metadata.siteId);
  if(observation && metadata) observation.panorama=metadata;
  const schedule = await saveReviewTracking([...observations.values()], observedAt);
  const baselineKey = isolatedKey("ground-schedule:baseline:v1");
  const lastLaneKey = isolatedKey("ground-schedule:last-lane:v1");
  const turns = {acquisition:isolatedKey("ground-schedule:acquisition:v1"),portfolio:isolatedKey("ground-schedule:portfolio:v1")};
  await redisCommand(["SET",baselineKey,observedAt,"NX"]);
  const positions = await redisCommand(["MGET",baselineKey,turns.acquisition,turns.portfolio,lastLaneKey]);
  if (!Array.isArray(positions) || typeof positions[0] !== "string") throw Error("Ground scan schedule unavailable.");
  const jobs = nextPhotoReviews(pending,schedule,positions[0],{acquisition:Number(positions[1]) || 0, portfolio:Number(positions[2]) || 0},
    positions[3] === "acquisition" || positions[3] === "portfolio" ? positions[3] : undefined);
  const counts={issues:{} as Issues,eligible:sources.length,pending:pending.length,attempted:0,reviewed:0,unavailable:0,noSource:0,unconfigured:0,deferred:0};
  for(const {job,lane} of jobs){
    if(signal.aborted)break;
    // Advance before an expensive review so a hard timeout still leaves the other lane first next run.
    await redisCommand(["EVAL","redis.call('SET',KEYS[1],ARGV[1]); return redis.call('INCR',KEYS[2])",2,lastLaneKey,turns[lane],lane]);
    const status=await screenSitePhotos(job.input,job.sourceKey,signal,counts.issues,rev);
    if (status !== "busy" && status !== "current") {
      const attemptedAt = new Date().toISOString();
      const saved = parseReceipt(await redisCommand(["GET",job.sourceKey]));
      if (!saved && status !== "deferred") throw Error("The ground review result could not be confirmed.");
      await saveReviewTracking([{...job.tracking, receipt:saved ?? undefined, attemptedAt, deferred:status==="deferred"}],attemptedAt);
    }
    counts.attempted++;
    if(status==="reviewed")counts.reviewed++;
    if(status==="unavailable")counts.unavailable++;
    if(status==="no-source")counts.noSource++;
    if(status==="unconfigured")counts.unconfigured++;
    if(status==="deferred")counts.deferred++;
  }
  return counts;
}
