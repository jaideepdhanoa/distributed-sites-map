import { z } from "zod";
import { verificationChecklist, type ScreeningUse } from "./screening";

export const verificationUse = z.enum(["charging","service","offhail","defleet","distributed","employee"] satisfies ScreeningUse[]);
export const verificationStates = { reported:"Source claim", verified:"Independently verified", disputed:"Evidence conflicts", open:"Open question" } as const;
const text = (max:number) => z.string().trim().min(1).max(max).refine(v=>!v.includes("\0"));
const normalizedCoordinate = z.number().min(0).max(1);
export const depotCitation = z.strictObject({
  documentId: z.uuid(), resultId: z.uuid(), page: z.number().int().min(1).max(2147483647),
  region: z.number().int().min(0).max(2147483646).nullable(),
  box: z.tuple([normalizedCoordinate, normalizedCoordinate, normalizedCoordinate, normalizedCoordinate]).optional(),
  outcome: z.enum(["measured", "conditional", "unresolved"]),
  measurement: z.strictObject({ value: z.number().nonnegative(), unit: text(40) }).optional(),
  condition: text(300).optional(),
}).superRefine((v, ctx) => {
  if (v.region === null ? !v.box || v.box[0] >= v.box[2] || v.box[1] >= v.box[3] : v.box !== undefined)
    ctx.addIssue({code:"custom", message:"Choose one passage or draw a positive area within the source page."});
  if (v.outcome === "measured" && !v.measurement)
    ctx.addIssue({code:"custom", message:"Record the measured value and its unit."});
  if (v.outcome === "conditional" && !v.condition)
    ctx.addIssue({code:"custom", message:"Name the condition for this finding."});
  if (v.outcome === "unresolved" && v.measurement)
    ctx.addIssue({code:"custom", message:"Choose measured or conditional to record a measurement."});
});
export type DepotCitation = z.infer<typeof depotCitation>;
export const verificationFinding = z.strictObject({
  state:z.enum(["reported","verified","disputed","open"]),
  asOf:z.iso.date(), note:text(2000),
  source:text(300), sourceUrl:z.url({protocol:/^https$/}).max(2000).refine(v=>{
    const url=new URL(v); return !url.username && !url.password;
  }).nullable(),
  method:z.enum(["site-inspection","official-record","signed-document","independent-measurement"]).nullable(),
  nextSource:text(300).nullable(),
  depotCitation:depotCitation.optional(),
}).superRefine((v,ctx)=>{
  if ((v.state==="verified") !== (v.method!==null)) ctx.addIssue({code:"custom",message:"Choose the independent verification method for a verified finding."});
  if((v.state!=="verified" || (v.depotCitation && v.depotCitation.outcome!=="measured")) && !v.nextSource) ctx.addIssue({code:"custom",message:"Name the next evidence source."});
});
export const verificationCommand = z.strictObject({
  siteId:z.uuid(), siteVersion:z.number().int().positive(), use:verificationUse, criterion:text(75),
  expectedRevision:z.number().int().nonnegative().max(2147483646), finding:verificationFinding,
}).refine(c=>verificationChecklist(c.use).some(r=>r.id===c.criterion),"Choose a check for this intended use.");
export type VerificationFinding=z.infer<typeof verificationFinding>;
export type VerificationCommand=z.infer<typeof verificationCommand>;
export type VerificationRow={id:string;siteVersion:number;currentSource:boolean; criterion:string;revision:number;finding:VerificationFinding;actor:string;at:string;scope:"private"|"project";withheld?:boolean};
export type VerificationPage={rows:VerificationRow[];canEdit:boolean;ownScope:"private"|"project";siteVersion:number;nextCursor:string|null};
