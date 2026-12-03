import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { consumeAskCredit } from "@/lib/ask/cap";
import { sourcePhoto } from "@/lib/photos/source";
import { isolatedKey } from "@/lib/preview/safety";
import { redisCommand } from "@/lib/redisCommand";
import { photoEvidenceRevision } from "./generateOptions";
import { groundModelConfig, groundScreenInstructions, groundScreenModel, openAiImageText, photoObservations, type GroundModelPart } from "./groundScreenModel";
import { discoverKartaView, readKartaViewImage } from "./kartaView";
import { nextGroundJobs } from "./groundQueue";
import { groundImages, type FiledPhoto } from "./visualEvidence";
import { spaceIdentity } from "./spaceIdentity";
import type { SpaceSite } from "./spacePortfolio";

const version = "v1";
const day = 86400;
const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const dated = (value: string | undefined) => !!value && /^\d{4}-\d\d-\d\d$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10) === value && value <= new Date().toISOString().slice(0,10);
const attribution = z.object({sourceUrl:z.string().max(700),attribution:z.string().min(1).max(500),date:z.string(),
  licenseUrl:z.string().max(200).optional()});
const finding = attribution.extend({area:z.string().min(1).max(100),observation:z.string().min(1).max(440),
  effect:z.enum(["candidate","constraint","unseen"]),nextCheck:z.string().min(1).max(300)});
const receipt = z.object({status:z.enum(["reviewed","no-source","unavailable","unconfigured"]),findings:z.array(finding).max(18),
  reviewedAt:z.string().optional(), model:z.string().optional()});
type Receipt = z.infer<typeof receipt>;
type Credit = Awaited<ReturnType<typeof consumeAskCredit>>;
type Meta = z.infer<typeof attribution>;
type Review = Omit<Receipt,"status"> & {status:Receipt["status"]|"waiting"};
type Input = {meta:Meta;bytes:Buffer};
const empty = (status:Review["status"]):Review => ({status,findings:[]});
const cc = "https://creativecommons.org/licenses/by-sa/4.0/";

/** A licensed Mapillary photo has a named contributor, the original image ID and a dated capture. */
export function filedAttribution(file:FiledPhoto): Meta | null {
  const p=file.photo;
  if (!dated(p.as_of) || !p.view_url) return null;
  const meta={date:p.as_of!,attribution:p.attribution?.trim() || (p.source==="site_visit"?"Moove site visit":"Filed photo"),sourceUrl:p.view_url};
  if (!/mapillary/i.test([p.analysis_permission_ref,p.attribution,p.caption].join(" "))) return meta;
  const grant=p.analysis_permission_ref || "", credit=p.attribution || "";
  const id=grant.match(/(?:https:\/\/www\.mapillary\.com\/app\/\?pKey=|mapillary:)(\d{1,24})(?:[\s;&|]|$)/i)?.[1];
  if (!id || p.analysis_permission !== "licensed" || !/CC\s+BY-SA\s+4\.0|creativecommons\.org\/licenses\/by-sa\/4\.0/i.test(credit+" "+grant)) return null;
  const author=credit.replace(/https?:\/\/\S+|Mapillary|CC\s+BY-SA\s+4\.0/gi,"").replace(/[\W_]+/gu,"");
  if (author.length<2) return null;
  return {...meta,sourceUrl:"https://www.mapillary.com/app/?pKey="+id,licenseUrl:cc};
}

export function groundScreenSource(site:SpaceSite) {
  if (!spaceIdentity(site.id) || site.source?.photo_status==="Deferred") return null;
  const files=groundImages(site.source?.photos?.filter(p=>dated(p.as_of)))
    .flatMap(file=>{const meta=filedAttribution(file);return meta?[{file,meta}]:[]});
  const xy=site.geometry?.type==="Point" && Array.isArray(site.geometry.coordinates) ? site.geometry.coordinates : [];
  const [lng,lat]=xy;
  const validPoint=Number.isFinite(lat) && Number.isFinite(lng) &&
    ((lat>=30 && lat<=38 && lng>=-116 && lng<=-109) || (lat>=24 && lat<=30 && lng>=-84 && lng<=-79));
  const point=process.env.SPACE_PUBLIC_GROUND_DISCOVERY!=="0" && validPoint ? {lat:Number(lat),lng:Number(lng)} : null;
  return files.length || point ? {site,files,point} : null;
}
type Source=NonNullable<ReturnType<typeof groundScreenSource>>;
type Revision=Awaited<ReturnType<typeof photoEvidenceRevision>>;
function screenKey(source:Source, revision:Revision) {
  const files=source.files.map(({file,meta})=>[file.name,meta,file.photo.analysis_permission,file.photo.analysis_permission_ref,
    revision.hashes.get(file.name) ?? revision.snapshot ?? "local"]);
  const inputs=[version,groundScreenModel,source.site.id,files,files.length?null:source.point];
  return isolatedKey("openai-ground:"+hash(JSON.stringify(inputs)));
}
const parseReceipt=(value:unknown):Receipt|null=>{
  if(typeof value!=="string") return null;
  try{return receipt.parse(JSON.parse(value));}catch{return null;}
};

export async function siteGroundScreen(site:SpaceSite|undefined):Promise<Review> {
  const source=site && groundScreenSource(site);
  if(!source) return empty("no-source");
  try{
    const revision=await photoEvidenceRevision(source.files.map(p=>p.file.name));
    const value=await redisCommand(["GET",screenKey(source,revision)]);
    if(value===undefined) return empty("unavailable");
    return parseReceipt(value) ?? empty(groundModelConfig()?"waiting":"unconfigured");
  }catch{return empty("unavailable");}
}

/** Provenance comes from the selected input, never a link generated by the model. */
export function groundFindings(result:unknown, metas:Meta[]) {
  const parsed=photoObservations.parse(result);
  if(metas.length===0 || metas.length>6 || parsed.findings.some(f=>f.image>metas.length) ||
    new Set(parsed.findings.map(f=>f.image)).size!==metas.length) throw Error("Incomplete frame attribution.");
  return parsed.findings.map(({image,...f})=>({...f,...metas[image-1]}));
}

async function loadInputs(source:Source,signal:AbortSignal) {
  const inputs:Input[]=[];
  for(const {meta,file} of source.files){
    signal.throwIfAborted();
    const photo=await sourcePhoto(file.name,true);
    if(!photo)throw Error("A filed image is unavailable.");
    inputs.push({meta,bytes:photo.body});
  }
  if(inputs.length || !source.point) return inputs;
  const frames=await discoverKartaView(source.point,{signal});
  for(const frame of frames.slice(0,3)){
    if(!dated(frame.date) || !frame.attribution.trim() || frame.licenseUrl!==cc) continue;
    const bytes=await readKartaViewImage(frame,signal);
    inputs.push({bytes,meta:{sourceUrl:frame.sourceUrl,date:frame.date,attribution:frame.attribution,licenseUrl:frame.licenseUrl}});
  }
  return inputs;
}

async function screenOne(source:Source,key:string,signal:AbortSignal) {
  const token=randomUUID(),lock=key+":pending";
  if(await redisCommand(["SET",lock,token,"NX","EX",150])!=="OK")return "busy";
  const persist=async(record:Receipt,seconds:number)=>{
    const written=await redisCommand(["EVAL","if redis.call('get',KEYS[1]) == ARGV[1] then return redis.call('set',KEYS[2],ARGV[2],'EX',ARGV[3]) end",2,lock,key,token,JSON.stringify(record),seconds]);
    if(written!=="OK")throw Error("Ground review could not be saved.");
    return record.status;
  };
  try{
    if(parseReceipt(await redisCommand(["GET",key])))return "current";
    const inputs=await loadInputs(source,signal);
    if(!inputs.length)return await persist({status:"no-source",findings:[]},14*day);
    if(!groundModelConfig())return await persist({status:"unconfigured",findings:[]},15*60);
    const metas=inputs.map(i=>i.meta);
    const bodyKey=isolatedKey("openai-ground:content:"+hash(JSON.stringify([version,groundScreenModel,source.site.id,metas,inputs.map(i=>hash(i.bytes))])));
    const cached=parseReceipt(await redisCommand(["GET",bodyKey]));
    if(cached?.status==="reviewed")return await persist(cached,30*day);
    const {default:sharp}=await import("sharp");
    const parts:GroundModelPart[]=[];
    for(const [index,input] of inputs.entries()){
      const image=await sharp(input.bytes,{limitInputPixels:24000000}).rotate().resize({width:1500,height:1200,fit:"inside",withoutEnlargement:true}).jpeg({quality:85}).toBuffer();
      parts.push({type:"text",text:"Image "+(index+1)+(source.files.length?" · filed site image":" · nearby public roadway; the offered property may be outside this view")},
        {type:"image",image,mediaType:"image/jpeg"});
    }
    const credit:Credit=await consumeAskCredit("space-ground-review");
    if(!credit.ok) return "deferred";
    const answer=await openAiImageText(groundScreenInstructions,parts,signal,2600);
    const findings=groundFindings(JSON.parse(answer),metas);
    const record:Receipt={status:"reviewed",findings,reviewedAt:new Date().toISOString(),model:groundScreenModel};
    if(await redisCommand(["SET",bodyKey,JSON.stringify(record),"EX",180*day])!=="OK")throw Error("Unable to retain ground evidence.");
    return await persist(record,30*day);
  }catch{
    await persist({status:"unavailable",findings:[]},10*60);
    return "unavailable";
  }finally{
    await redisCommand(["EVAL","if redis.call('get',KEYS[1]) == ARGV[1] then return redis.call('del',KEYS[1]) else return 0 end",1,lock,token]);
  }
}

export async function refreshGroundScreens(sites:SpaceSite[],signal:AbortSignal) {
  const sources=sites.flatMap(s=>{const source=groundScreenSource(s);return source?[source]:[]});
  const rev=await photoEvidenceRevision(sources.flatMap(s=>s.files.map(f=>f.file.name)));
  const pending:(SpaceSite & {ground:boolean;sourceKey:string;input:Source})[]=[];
  for(let i=0;i<sources.length;i+=128){
    const batch=sources.slice(i,i+128), keys=batch.map(s=>screenKey(s,rev));
    const records=await redisCommand(["MGET",...keys]);
    if(!Array.isArray(records)||records.length!==keys.length)throw Error("Ground review store unavailable.");
    batch.forEach((s,index)=>{if(!parseReceipt(records[index]))pending.push({...s.site,ground:s.files.length>0,sourceKey:keys[index],input:s});});
  }
  const cursorKey=isolatedKey("openai-ground:cursor:"+version);
  const cursor=pending.length && await redisCommand(["GET",cursorKey]);
  const jobs=nextGroundJobs(pending,typeof cursor==="string"?cursor:null,2);
  const counts={eligible:sources.length,pending:pending.length,attempted:0,reviewed:0,unavailable:0,noSource:0,unconfigured:0,deferred:0};
  for(const {job,cursor:next} of jobs){
    if(signal.aborted)break;
    const status=await screenOne(job.input,job.sourceKey,signal);
    counts.attempted++;
    if(status==="reviewed")counts.reviewed++;
    if(status==="unavailable")counts.unavailable++;
    if(status==="no-source")counts.noSource++;
    if(status==="unconfigured")counts.unconfigured++;
    if(status==="deferred")counts.deferred++;
    if(await redisCommand(["SET",cursorKey,next])!=="OK")throw Error("Ground scan cursor unavailable.");
  }
  return counts;
}
