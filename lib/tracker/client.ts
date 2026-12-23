import type {Fields,HistoryEntry,Patch,Row,Save,Snapshot} from "./types";
import {months,numericFields} from "./model";

export type Conflict = {label:string;field:string;theirs:Fields[string];mine:Fields[string]};
export function titleOf(row:Row) {
  return String(row.fields.address||row.fields.site||[row.fields.market,row.fields.measure].join(" · "));
}

// Reload the committed versions only after the user reviews every conflicting field.
// Independent edits stay out of the patch.
export function rebase(patches:Patch[],snap:Snapshot) {
  const conflicts:Conflict[]=[];
  const next=patches.map(p=>{
    const row=snap.rows.find(r=>r.id===p.id);
    if(!row)return p;
    const expected={...p.expected};
    for(const [field,mine] of Object.entries(p.changes)){
      const live=row.versions[field]??0;
      if(live!==(expected[field]??0) && mine!==row.fields[field]){
        conflicts.push({label:titleOf(row),field,theirs:row.fields[field],mine});
        expected[field]=live;
      }
    }
    return {...p,expected};
  });
  return {conflicts,next};
}

export function undo(row:Row,event:HistoryEntry):Patch {
  const changes:Fields={},expected:Record<string,number>={};
  for(const key of Object.keys(event.after)){
    const empty=key==="operational"||key==="archived"?false:
      numericFields.includes(key)||months.includes(key)?null:"";
    changes[key]=Object.hasOwn(event.before,key)?event.before[key]:empty;
    expected[key]=event.revision;
  }
  return {id:row.id,kind:row.kind,changes,expected};
}

export async function hashPatches(patches:Patch[]) {
  const hash=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(patches)));
  return Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,"0")).join("");
}

export async function parseImport(raw:string,snap:Snapshot):Promise<Save> {
  if(snap.role!=="admin"||snap.readOnly)throw Error("An administrator with edit access is required.");
  const data=JSON.parse(raw);
  const backup=data.format==="site-tracker-backup-v1";
  if(backup && snap.rows.length)throw Error("A full backup can only be restored to an empty tracker. Use row history for corrections.");
  const patches:Patch[]=backup?data.rows.map((r:Row)=>({id:r.id,kind:r.kind,changes:r.fields,expected:{}})):data.patches;
  if(!Array.isArray(patches)||!patches.length||patches.length>500||
     patches.some(p=>!p?.id||!["site","group","demand"].includes(p.kind)||!p.changes||!p.expected))
    throw Error("Choose a reviewed tracker batch or a backup containing 1–500 records.");
  const importHash=await hashPatches(patches);
  if(importHash!==data.importHash)throw Error("The review hash does not match this file. Recreate the batch.");
  return {patches,importHash,reason:backup?"Restore reviewed tracker backup":String(data.reason||"Reviewed tracker import")};
}

export async function makeBackup(snapshot:Snapshot) {
  if(snapshot.role!=="admin")throw Error("Administrator access required.");
  const {rows,revision}=snapshot;
  const importHash=await hashPatches(rows.map(r=>({id:r.id,kind:r.kind,changes:r.fields,expected:{}})));
  return {format:"site-tracker-backup-v1",exportedAt:new Date().toISOString(),revision,rows,importHash};
}
