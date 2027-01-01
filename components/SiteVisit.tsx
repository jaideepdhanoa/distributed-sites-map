"use client";

import { useEffect, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { visitGate } from "@/lib/selection/visitShortlist";
import { visitDisplayNote } from "@/lib/visitDisplay";
import { VisitAssessment, VisitChecks, visitLabels } from "./VisitAssessment";
import { VisitBooking, useVisitRegister } from "./VisitBooking";
import { VisitBrokerWork } from "./VisitBrokerWork";

function useVisitActivity(siteId: string) {
  const [note, setNote] = useState("");
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 15000);
    Promise.all([
      fetch(`/api/data/timeline?id=${encodeURIComponent(siteId)}`, { signal: controller.signal, cache: "no-store" }),
      fetch(`/api/data/comms?id=${encodeURIComponent(siteId)}`, { signal: controller.signal, cache: "no-store" }),
    ]).then(async ([timelineResponse, commsResponse]) => {
      if (!timelineResponse.ok && !commsResponse.ok) throw new Error("unavailable");
      const timeline = timelineResponse.ok ? await timelineResponse.json() as { items?: { type?: string; summary?: string; date?: string }[] } : { items: [] };
      const comms = commsResponse.ok ? await commsResponse.json() as { rows?: { at?: string; summary?: string; person?: string }[]; internal?: { at?: string; summary?: string; person?: string }[] } : { rows: [], internal: [] };
      setNote(visitDisplayNote(
        (timeline.items || []).map((item) => ({ at: item.date, summary: item.summary, type: item.type })),
        [...(comms.rows || []), ...(comms.internal || [])],
      ));
      setState("ready");
    }).catch(() => setState("error"));
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [siteId]);
  return { note, state };
}

type Props = {siteId:string; recordActions?:boolean};

export default function SiteVisit(props:Props) {
  return <SiteVisitRecord key={props.siteId} {...props}/>;
}

function SiteVisitRecord({siteId,recordActions=true}:Props) {
  const coordination=useVisitRegister(siteId);
  const activity=useVisitActivity(siteId);
  const path=usePathname(),params=useSearchParams();
  const {register}=coordination;
  const activityNote = activity.state === "loading" ? <p className="skeleton-block" aria-busy="true" role="status"><span className="skeleton" /><span className="sr">Loading the activity log</span></p>
    : activity.state === "error" ? <p role="status">The activity log could not be checked. The booking fields below are the fieldwork register.</p>
    : activity.note ? <p><b>Activity log</b> · {activity.note}</p>
    : <p className="layer-meta">No visit is recorded in the activity log.</p>;
  if (!register) return coordination.failed ?
    <p role="alert">Visit choices and booking records are unavailable. <button type="button" className="text-link" onClick={coordination.reload}>Retry visit records</button></p> :
    <div role="status" aria-busy="true" className="skeleton-block"><span className="skeleton" /><span className="skeleton short" /><span className="sr">Loading site visit</span></div>;
  const {row,recommendation}=register, visit=register.visits[siteId];
  const current=row?.id===siteId && recommendation?.siteId===siteId ? recommendation : null;
  if (!current && !visit) return <p>No active fieldwork recommendation is on file for this site.</p>;
  const origin=path+(params.size ? "?"+params : "");
  const activityQuery=new URLSearchParams(params.toString());
  activityQuery.set("site",siteId);
  activityQuery.set("panel","activity");
  activityQuery.set("sheet","full");
  const gate=current && visitGate(current,visit);
  return <div className="visit-card">
    {row && current && <>
      <h3>{row.name} · Site visit</h3>
      <p><strong className={"visit-state "+current.status}>{activity.note ? "Visit recorded in the activity log" : visitLabels[current.status]}{current.rank!=null && " · #"+current.rank+" in market"}</strong></p>
      {activity.note && <p>{activity.note}</p>}
      <p><b>Next check</b> · {current.nextCheck}</p>
      <VisitChecks row={row} recommendation={current}/>
    </>}
    <h3>Visit coordination</h3>
    {activityNote}
    <p className="layer-meta">Booking fields are the fieldwork register. They can lag the activity log.</p>
    {gate && <p><b>Booking readiness</b> · {gate.status}</p>}
    {gate && gate.reason!==current?.nextCheck && <p>{gate.reason}</p>}
    <VisitBooking siteId={siteId} register={register} visit={visit} readOnly={!current} activityConfirmed={Boolean(activity.note)}
      held={current?.status!=="recommended" || current.screen?.state!=="clear" || current.screen.scopeKey!==visit?.evidence?.scopeKey || visit?.choice?.decision==="Pass"}
      updated={coordination.updated} reload={coordination.reload} readBack={coordination.readBack}/>
    {recordActions && <>
      <p><a className="text-link" href={"/?"+activityQuery}>Review site contacts and correspondence</a></p>
      <VisitBrokerWork kind="deal" recordId={siteId} canWrite={Boolean(current && register.canChoose)}/>
    </>}
    {row && current && <VisitAssessment row={row} recommendation={current} origin={origin} showNextCheck={false} showChecks={false}/>}
  </div>;
}
