"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { visitGate } from "@/lib/selection/visitShortlist";
import { VisitAssessment, visitLabels } from "./VisitAssessment";
import { VisitBooking, useVisitRegister } from "./VisitBooking";
import { VisitBrokerWork } from "./VisitBrokerWork";

type Props = {siteId:string; recordActions?:boolean};

export default function SiteVisit(props:Props) {
  return <SiteVisitRecord key={props.siteId} {...props}/>;
}

function SiteVisitRecord({siteId,recordActions=true}:Props) {
  const coordination=useVisitRegister(siteId);
  const path=usePathname(),params=useSearchParams();
  const {register}=coordination;
  if (!register) return coordination.failed ?
    <p role="alert">Visit choices and booking records are unavailable. <button type="button" className="text-link" onClick={coordination.reload}>Retry visit records</button></p> :
    <p role="status">Loading site visit…</p>;
  const {row,recommendation}=register, visit=register.visits[siteId];
  const current=row?.id===siteId && recommendation?.siteId===siteId ? recommendation : null;
  if (!current && !visit) return <p>No active fieldwork recommendation is on file for this site.</p>;
  const origin=path+(params.size ? "?"+params : "");
  const activity=new URLSearchParams(params.toString());
  activity.set("site",siteId);
  activity.set("panel","activity");
  activity.set("sheet","full");
  const gate=current && visitGate(current,visit);
  return <div className="visit-card">
    {row && current && <>
      <h3>{row.name} · Site visit</h3>
      <p><strong className={"visit-state "+current.status}>{visitLabels[current.status]}{current.rank!=null && " · #"+current.rank+" in market"}</strong></p>
      <p><b>Next check</b> · {current.nextCheck}</p>
    </>}
    <h3>Visit coordination</h3>
    {gate && <p><b>Booking readiness</b> · {gate.status}</p>}
    {gate && gate.reason!==current?.nextCheck && <p>{gate.reason}</p>}
    <VisitBooking siteId={siteId} register={register} visit={visit} readOnly={!current}
      held={!current || current.status!=="recommended" || visit?.choice?.decision==="Pass"} updated={coordination.updated} reload={coordination.reload}/>
    {recordActions && <>
      <p><a className="text-link" href={"/?"+activity}>Review site contacts and correspondence</a></p>
      <VisitBrokerWork kind="deal" recordId={siteId} canWrite={Boolean(current && register.canChoose)}/>
    </>}
    {row && current && <VisitAssessment row={row} recommendation={current} origin={origin} showNextCheck={false}/>}
  </div>;
}
