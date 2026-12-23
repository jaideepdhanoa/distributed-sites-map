import { months,markets } from "@/lib/tracker/model";
import type { Fields,Patch,Row,Snapshot,Value } from "@/lib/tracker/types";

export type Props={
  tab:string;
  snapshot:Snapshot;
  save:(patches:Patch[],reason?:string)=>Promise<boolean>;
  navigate:(tab:string)=>void;
  history:(row:Row)=>void;
  markDirty:(dirty:boolean)=>void;
};
export type Context=Props & {
  rows:Row[]; sites:Row[]; editable:boolean; market:string; month:string;
  setMarket:(m:string)=>void; setMonth:(m:string)=>void;
};
export const labels:Record<string,string>={
  address:"Address or site name",market:"Market",siteType:"Site type",stage:"Stage",provider:"Provider",
  dealStructure:"Deal structure",waymoReview:"Partner review",health:"Health",priority:"Priority",mooveLead:"Internal lead",
  owner:"Owner",chargingQty:"Charging",fdrQty:"FD&R",parkingQty:"Parking",stallCount:"Total stalls",offhailQty:"Off-hail",
  employeeQty:"Employee parking",additionalQty:"Additional spaces",utility:"Utility",powerStatus:"Power status",
  costPerCharger:"Cost per charger",nextStep:"Next step",dueDate:"Due date",keyRisk:"Key risk",riskCategory:"Risk category",
  riskLevel:"Risk level",mitigation:"Mitigation",targetLoi:"Target LOI",targetLease:"Target lease",fdobQuarter:"Opening quarter",
  fdob:"First day of business",ldoo:"Last day of operations",closedDate:"Closed date",closeReason:"Closing reason",
  revisitBy:"Revisit by",notes:"Notes",confidence:"Confidence (%)",operational:"Operational",site:"Group name",
  siteId:"Linked tracker site",enabled:"Include in outlook",rating:"Charger rating",comments:"Comments",
  referralId:"Acquisition referral ID",caseId:"Acquisition case ID",charging:"Charging",fdr:"FD&R",parking:"Parking"
};
export const display=(v:Value|undefined)=> v===null||v===undefined||v===""?"—":typeof v==="boolean"?(v?"Yes":"No"):typeof v==="number"?Number(v.toFixed(2)).toLocaleString("en-US"):String(v);
export const monthLabel=(month:string)=>new Date(month+"-01T00:00:00Z").toLocaleDateString("en-US",{month:"short",year:"numeric",timeZone:"UTC"});
export const monthLabels=Object.fromEntries(months.map(m=>[m,monthLabel(m)]));
export const gap=(qty:number,demand:number|null)=>demand===null?null:qty-demand;
export function Balance({value}:{value:number|null}){
  return <span className={value===null?"tv-muted":value<0?"tv-short":"tv-covered"}>{value!==null&&value>0?"+":""}{display(value)}</span>;
}
export const patch=(row:Row,changes:Fields):Patch=>({
  id:row.id,kind:row.kind,changes,
  expected:Object.fromEntries(Object.keys(changes).map(k=>[k,row.versions[k]??0]))
});
export function Choice({label,value,set,options,blank,disabled=false}:{
  label:string;value:string;set:(v:string)=>void;options:readonly string[];blank?:string;disabled?:boolean;
}){
  return <label className="tv-label">{label}
    <select className="secondary" value={value} disabled={disabled} onChange={e=>set(e.target.value)}>
      {blank&&<option value="">{blank}</option>}
      {options.map(o=><option key={o} value={o}>{monthLabels[o]||labels[o]||o}</option>)}
    </select>
  </label>;
}
export function Period({c,lock=false}:{c:Context;lock?:boolean}){
  return <div className="tv-tools">
    <Choice label="Market" value={c.market} options={markets} set={c.setMarket} disabled={lock}/>
    <Choice label="Month" value={c.month} options={months} set={c.setMonth}/>
  </div>;
}
export function matches(r:Row,q:string){
  return !q.trim()||Object.values(r.fields).some(v=>v!=null&&String(v).toLowerCase().includes(q.trim().toLowerCase()));
}
