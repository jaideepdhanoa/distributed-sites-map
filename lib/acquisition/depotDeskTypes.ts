import { z } from "zod";
import { depotLayout, type DepotLayout } from "./depotLayout";
import { researchSourceUrl } from "./propertyResearch";

const text=(max:number)=>z.string().trim().min(1).max(max).refine(v=>!v.includes("\0"));
const sha=z.string().regex(/^[a-f0-9]{64}$/);
const binding=z.strictObject({siteId:z.uuid(),sourceSystem:z.enum(["sheets","asana"]),sourceKey:text(500),revision:text(500)});
export function publicDeskSource(value:string) {
  const safe=researchSourceUrl(value);
  if(!safe) return false;
  const host=new URL(safe).hostname;
  return !/(^|\.)(?:googleusercontent\.com|docs\.google\.com|drive\.google\.com|asana\.com|sharepoint\.com|onedrive\.live\.com|1drv\.ms|dropbox\.com|box\.com|gmail\.com|mail\.google\.com)$/.test(host);
}
const citation=z.strictObject({label:text(110),url:text(2000).refine(publicDeskSource)});
const edition=z.strictObject({url:citation.shape.url,sha256:sha});
const recheck=z.strictObject({until:z.iso.datetime(),editions:z.array(edition).min(1).max(6)});
const providerId=z.string().regex(/^[A-Za-z0-9_-]{8,180}$/);
const ownerCheck=z.strictObject({fileId:providerId,permissionId:providerId,emailSha256:sha,until:z.iso.datetime()});
const doc=z.strictObject({jobId:z.uuid(),sha256:sha});
const evidence=z.strictObject({kind:z.enum(["source-review","intake"]),asOf:z.iso.date(),note:text(1800),
  question:text(950),citations:z.array(citation).max(6),documents:z.array(doc).max(3),layout:depotLayout.optional()});
function boundLayout(v:z.infer<typeof evidence>) {
  return !v.layout || v.kind==="source-review" && v.documents.some(d=>d.jobId===v.layout!.jobId);
}
export const deskAssessment=z.strictObject({
  // Derived only from a separately observed public source for private internal factual use.
  independent:evidence.extend({basis:text(600),recheck:recheck.optional()}).refine(v=>{
    if(v.kind!=="source-review" || !v.citations.length && !v.documents.length) return false;
    if(!v.recheck) return true;
    const urls=new Set(v.citations.map(c=>c.url));
    return urls.size===v.recheck.editions.length && new Set(v.recheck.editions.map(c=>c.url)).size===urls.size
      && v.recheck.editions.every(c=>urls.has(c.url));
  }).refine(boundLayout).optional(),
  privateWorkOrder:evidence.extend({resourceHash:sha}).refine(boundLayout).optional()
}).refine(v=>!!v.independent || !!v.privateWorkOrder);
const change=binding.extend({siteVersion:z.number().int().positive(),sourceEpoch:z.string().regex(/^\d{1,20}$/),
  expectedHash:sha.nullable(),assessment:deskAssessment.nullable()});
const reader=z.string().regex(/^[A-Za-z0-9._@-]{1,100}$/);
const patch=z.discriminatedUnion("kind",[
  z.strictObject({kind:z.literal("work-order"),reader,resourceHash:sha,asOf:z.iso.date(),note:text(1800),
    question:text(950),citations:z.array(citation).max(6)}),
  z.strictObject({kind:z.literal("layout"),layout:depotLayout,sha256:sha})
]);
const preview=binding.partial({sourceKey:true,revision:true}).extend({patch});
const pinned=change.omit({assessment:true}).extend({expectedHash:sha,targetHash:sha,patch});
export type DeskPatch=z.infer<typeof patch>;
export const deskCommand=z.discriminatedUnion("action",[
  z.strictObject({action:z.literal("deskReader"),resourceHash:sha,reader:z.string().regex(/^[A-Za-z0-9._@-]{1,100}$/),
    permissionSnapshotHash:sha,checkedAt:z.iso.datetime(),allowed:z.boolean(),ownerCheck:ownerCheck.optional()}),
  z.strictObject({action:z.literal("claimDeskCheck")}),
  z.strictObject({action:z.literal("finishDeskCheck"),lease:z.uuid(),observed:z.discriminatedUnion("kind",[
    z.strictObject({kind:z.literal("publisher"),hashes:z.array(sha).min(1).max(6)}),
    z.strictObject({kind:z.literal("owner"),emailSha256:sha,fileId:providerId,permissionId:providerId}),
    z.strictObject({kind:z.enum(["changed","unavailable"])})
  ])}),
  z.strictObject({action:z.literal("inspectDesk"),reader:z.string().regex(/^[A-Za-z0-9._@-]{1,100}$/),sources:z.array(binding).min(1).max(80)}),
  z.strictObject({action:z.literal("resolveDesk"),sources:z.array(binding).min(1).max(100)}),
  z.strictObject({action:z.literal("previewDeskPatch"),changes:z.array(preview).min(1).max(40)}),
  z.strictObject({action:z.literal("patchDesk"),changes:z.array(pinned).min(1).max(40)}),
  z.strictObject({action:z.literal("saveDesk"),changes:z.array(change).min(1).max(40)})
]);
export type DeskAssessment=z.infer<typeof deskAssessment>;
export type DeskCommand=z.infer<typeof deskCommand>;
export type DeskBinding=z.infer<typeof binding>;
export type DeskAssessmentView={provenance?:"work-order"|"independent";kind:"source-review"|"intake";note:string|null;question:string;asOf:string;citations:{label:string;url:string}[];withheld:boolean;layout?:DepotLayout};
