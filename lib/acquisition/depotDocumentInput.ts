import { z } from "zod";
import {recordDriveRequests,readDriveRequests} from "./depotAccessRequests";

const label=(max:number)=>z.string().trim().min(1).max(max).refine(s=>!s.includes("\0"));
const sha=z.string().regex(/^[a-f0-9]{64}$/);
const worksheet=z.string().regex(/^[A-Za-z0-9_-]{1,200}:[0-9]{1,24}$/);
export function nativeDriveFile(locator:string) {
  try {
    const u=new URL(locator);
    if(u.protocol!=="https:" || u.username || u.password || u.port || !["drive.google.com","docs.google.com"].includes(u.hostname)) return false;
    const id=u.pathname.match(/\/d\/([A-Za-z0-9_-]{8,200})(?:\/|$)/)?.[1]??(u.searchParams.getAll("id").length===1?u.searchParams.get("id"):null);
    return !!id && /^[A-Za-z0-9_-]{8,200}$/.test(id);
  } catch {return false;}
}
const registration=z.object({
  sourceSystem:z.enum(["sheets","asana","manual","gmail"]),sourceKey:label(500),revision:label(500),locator:label(4000),sourceCell:label(500),
  nativeWorksheet:worksheet.optional(),title:label(320).optional(),sourceValue:z.string().trim().max(4000).refine(s=>!s.includes("\0")).optional(),archiveCell:label(500).optional(),archiveEvidenceId:label(500).optional(),
  origin:z.enum(["publisher","archive","source"]).optional(),matchBasis:label(1200).optional(),sourceDate:z.iso.date().optional(),
  rightsBasis:label(600).optional(),allowPageImages:z.boolean().default(false),allowProject:z.boolean().default(false),allowSharedProperty:z.boolean().default(false)
}).strict().refine(r=>r.origin!=="publisher" || (!!r.matchBasis && !!r.sourceDate && r.locator.startsWith("https://")))
.refine(r=>!!r.rightsBasis || !(r.allowPageImages || r.allowProject || r.allowSharedProperty));
export type DepotRegistration=z.infer<typeof registration>;
const coord=z.number().min(0).max(1);
const region=z.object({kind:z.enum(["identity","plan","parking","service","power","access","charging"]),text:label(2200),
  box:z.tuple([coord,coord,coord,coord]).refine(([x0,y0,x1,y1])=>x0<x1 && y0<y1)}).strict();
const image=z.object({mimeType:z.enum(["image/jpeg","image/png"]),data:z.string().min(4).max(336000).regex(/^[A-Za-z0-9+/]+=*$/)}).strict();
const originalUrl=z.url({protocol:/^https$/}).max(4000).refine(value=>{
  if (!URL.canParse(value)) return false;
  const url=new URL(value);
  return !url.username && !url.password && !url.port && !url.search && !url.hash;
});
const page=z.object({originalUrl:originalUrl.optional(),page:z.number().int().min(1).max(5000),width:z.number().int().min(1).max(50000),height:z.number().int().min(1).max(50000),
  source:z.enum(["text","ocr","image"]),match:z.enum(["matched","unresolved"]),regions:z.array(region).max(200),image:image.optional()}).strict();
const extraction=z.object({status:z.enum(["extracted","needs_review","unavailable","unsupported"]),reason:label(1200).nullable().optional(),
  sha256:sha.optional(),mimeType:label(128).optional(),pageCount:z.number().int().min(1).max(5000).optional(),
  rightsBasis:label(600).optional(),allowPageImages:z.boolean().default(false),pages:z.array(page).max(120)
}).strict().refine(r=>new Set(r.pages.map(p=>p.page)).size===r.pages.length && r.pages.every(p=>r.pageCount && p.page<=r.pageCount))
.refine(r=>r.status==="extracted"?!!r.sha256 && !!r.rightsBasis && r.pages.length>0 :
  r.pages.length===0 || r.status==="needs_review" && !!r.sha256 && r.pages.every(p=>p.match==="unresolved" && !p.image && !p.regions.length));
export type DepotExtraction=z.infer<typeof extraction>;
export const depotJobCommand=z.discriminatedUnion("action",[
  recordDriveRequests,readDriveRequests,
  z.object({action:z.literal("register"),records:z.array(registration).min(1).max(200)}).strict().refine(c=>c.records.every(r=>!r.nativeWorksheet)),
  z.object({action:z.literal("observeLinks"),nativePolicy:z.boolean().default(false),records:z.array(registration).min(1).max(200)}).strict()
    .refine(c=>c.records.every(r=>!r.allowPageImages && !r.allowSharedProperty && !r.allowProject && r.origin!=="publisher" &&
      (c.nativePolicy?!!r.rightsBasis && r.sourceSystem==="sheets" && nativeDriveFile(r.locator) && (!r.archiveCell && r.origin!=="archive" || !!r.archiveCell && !!r.archiveEvidenceId)
        :!r.rightsBasis && !r.nativeWorksheet))),
  z.object({action:z.literal("setWorksheetPolicy"),sourceSystem:z.literal("sheets"),sourceKey:label(500),revision:label(500),sourceCell:label(500),
    nativeWorksheet:worksheet,rightsBasis:label(600)}).strict(),
  z.object({action:z.literal("withdrawWorksheetPolicy"),nativeWorksheet:worksheet}).strict(),
  z.object({action:z.literal("resolve"),sources:z.array(z.object({sourceSystem:z.enum(["sheets","asana","manual","gmail"]),sourceKey:label(500)}).strict()).min(1).max(200)}).strict(),
  z.object({action:z.literal("inspect"),jobIds:z.array(z.uuid()).min(1).max(40)}).strict(),
  z.object({action:z.literal("progress"),jobIds:z.array(z.uuid()).min(1).max(40)}).strict(),
  z.object({action:z.literal("sourceProgress"),sources:z.array(z.object({
    sourceSystem:registration.shape.sourceSystem,sourceKey:label(500),revision:label(500),sourceCell:label(500),locatorHash:sha
  }).strict()).min(1).max(100)}).strict(),
  z.object({action:z.literal("permitPublisherOriginal"),jobId:z.uuid(),revision:label(500),locatorHash:sha,
    municipalIssuer:z.object({publicationUrl:label(2000),originalSha256:sha}).strict().optional()}).strict(),
  z.object({action:z.literal("retrySources"),sources:z.array(z.object({
    jobId:z.uuid(),revision:label(500),locatorHash:sha,attempts:z.number().int().nonnegative(),
    status:z.enum(["unavailable","unsupported","needs_review"])
  }).strict()).min(1).max(40)}).strict(),
  z.object({action:z.literal("claim"),limit:z.number().int().min(1).max(8).default(1),
    queuedOnly:z.boolean().default(false),jobIds:z.array(z.uuid()).min(1).max(40).optional()}).strict(),
  z.object({action:z.literal("complete"),jobId:z.uuid(),leaseToken:z.uuid(),revision:label(500),locatorHash:sha,result:extraction}).strict(),
  z.object({action:z.literal("completeDriveGrant"),jobId:z.uuid(),leaseToken:z.uuid(),revision:label(500),locatorHash:sha,
    providerFileId:z.string().regex(/^[A-Za-z0-9_-]{8,180}$/),providerVersion:z.string().regex(/^[1-9][0-9]{0,20}$/),
    readerHash:sha,sha256:sha,size:z.number().int().positive().max(20*1024*1024),checkedAt:z.iso.datetime(),
    rightsBasisHash:sha,internalFactsPermission:z.object({basis:label(600),reference:label(1000),sha256:sha}).strict().optional(),
    result:extraction
  }).strict().refine(c=>!c.result.allowPageImages && c.result.pages.every(p=>!p.image) &&
    (!c.internalFactsPermission || c.internalFactsPermission.sha256===c.sha256) && (!c.result.sha256 || c.result.sha256===c.sha256)),
  z.object({action:z.literal("consent"),jobId:z.uuid(),revision:label(500),sha256:sha,basis:label(600),reference:label(1200)}).strict(),
  z.object({action:z.literal("revoke"),jobId:z.uuid(),revision:label(500)}).strict(),
  z.object({action:z.literal("reviewPages"),jobId:z.uuid(),revision:label(500),expectedResultId:z.uuid(),sha256:sha,reviewer:label(140),
    pages:z.array(z.object({page:z.number().int().positive(),rationale:label(1200),width:z.number().int().min(1).max(50000).optional(),height:z.number().int().min(1).max(50000).optional(),regions:z.array(region).max(50)}).strict()).min(1).max(32)
  }).strict().refine(r=>new Set(r.pages.map(p=>p.page)).size===r.pages.length)
]);
export type DepotJobCommand=z.infer<typeof depotJobCommand>;
