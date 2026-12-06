import { z } from "zod";
import { verificationChecklist, type ScreeningUse } from "./screening";

export const verificationUse = z.enum(["charging","service","offhail","defleet","distributed","employee"] satisfies ScreeningUse[]);
export const verificationStates = { reported:"Source claim", verified:"Independently verified", disputed:"Evidence conflicts", open:"Open question" } as const;
const text = (max:number) => z.string().trim().min(1).max(max).refine(v=>!v.includes("\0"));
export const verificationFinding = z.strictObject({
  state:z.enum(["reported","verified","disputed","open"]),
  asOf:z.iso.date(), note:text(2000),
  source:text(300), sourceUrl:z.url({protocol:/^https$/}).max(2000).refine(v=>{
    const url=new URL(v); return !url.username && !url.password;
  }).nullable(),
  method:z.enum(["site-inspection","official-record","signed-document","independent-measurement"]).nullable(),
  nextSource:text(300).nullable(),
}).superRefine((v,ctx)=>{
  if ((v.state==="verified") !== (v.method!==null)) ctx.addIssue({code:"custom",message:"Choose the independent verification method for a verified finding."});
  if(v.state!=="verified" && !v.nextSource) ctx.addIssue({code:"custom",message:"Name the next evidence source."});
});
export const verificationCommand = z.strictObject({
  siteId:z.uuid(), siteVersion:z.number().int().positive(), use:verificationUse, criterion:text(75),
  expectedRevision:z.number().int().nonnegative().max(2147483646), finding:verificationFinding,
}).refine(c=>verificationChecklist(c.use).some(r=>r.id===c.criterion),"Choose a check for this intended use.");
export type VerificationFinding=z.infer<typeof verificationFinding>;
export type VerificationCommand=z.infer<typeof verificationCommand>;
export type VerificationRow={id:string;siteVersion:number;currentSource:boolean; criterion:string;revision:number;finding:VerificationFinding;actor:string;at:string;scope:"private"|"project"};
export type VerificationPage={rows:VerificationRow[];canEdit:boolean;ownScope:"private"|"project";siteVersion:number;nextCursor:string|null};
