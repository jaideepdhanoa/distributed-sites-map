"use client";

import { useEffect, useRef, type FormEvent } from "react";
import type { PurchaseAssumptions } from "@/lib/purchaseReview";
import { defaultListAssumptions, type ListAssumptions } from "@/lib/charging/preliminary";
import { amounts } from "@/lib/charging/model";
import { WorkingAcquisitionLayout } from "./WorkingAcquisitionLayout";
import { hasListChanges, proxyReading, type listScreen } from "@/lib/charging/listScreen";
import {listTrialHash} from "@/lib/charging/listTrial";
import {explanationUrl} from "@/lib/charging/evidence";
import { ChargingLink } from "./ChargingLink";

export function PipelineChargingDialog({onClose, assumptions, workbook, apply, site}:{
  onClose:()=>void; assumptions:ListAssumptions; workbook?:PurchaseAssumptions;
  apply:(next:ListAssumptions)=>void;
  site?:{id:string; name:string; screen:ReturnType<typeof listScreen>; revision?:string|null; next?:string};
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current!; d.showModal(); return () => d.close(); }, []);
  const c = workbook?.charging;
  const layout = site?.screen.estimate && "layouts" in site.screen.estimate ? site.screen.estimate.layouts[0] : undefined;
  const annual = workbook?.horizon && workbook?.demand && c?.charges ? c.charges / workbook.horizon / workbook.demand : null;
  const optional = (n?:number|null) => n == null ? "Workbook value" : String(n);
  function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const read = (key:string) => data.get(key) ? Number(data.get(key)) : undefined;
    apply({...defaultListAssumptions, creditCash:data.has("creditCash"),
      upgrade:read("upgrade"), unitBuild:read("unitBuild"), attendant:read("attendant")});
  }
  return <dialog ref={ref} className="pipeline-cost-dialog" aria-labelledby="pipeline-cost-title" onCancel={onClose}>
    <div className="popover-head"><h2 id="pipeline-cost-title">{site ? site.name : "Cost assumptions"}</h2>
      <button type="button" className="close" aria-label="Close cost assumptions" onClick={onClose}>×</button></div>
    {site?.screen.workingLayout ? <WorkingAcquisitionLayout site={site.id} working={site.screen.workingLayout} trial={hasListChanges(assumptions)}/>
      : site ? <>
      {layout && <section className="preliminary-cost" aria-label="Preliminary site cost">
        <h3>Lowest base cost per completed charge</h3>
        <dl className="short-case-costs">
          <div><dt>Base · {amounts(layout.base.upgrade)} utility upgrade</dt><dd>{amounts(layout.base.perCharge,2)} / charge</dd></div>
          <div><dt>Higher utility · {amounts(layout.downside.upgrade)} upgrade (+50%)</dt><dd>{amounts(layout.downside.perCharge,2)} / charge</dd></div>
        </dl>
        <p>Only the utility upgrade changes. Both estimates use {layout.stalls} stalls at the same utilization, with the same price, construction and operating cash.</p><p>{site.screen.cost.basis}</p>
        <p>{layout.ledger.terms === "lease" ? "Monthly rent modeled" : "Purchase price modeled"} · {amounts(layout.ledger.inputs.price)} · {layout.ledger.priceBasis}</p>
        <p>{amounts(layout.base.annualCost)} annual net cost ÷ {Math.round(layout.base.sessions).toLocaleString("en-US")} annual charges</p>
        <a className="text-link" href={explanationUrl(site.id,undefined,window.location.pathname+window.location.search)+"&basis=list"+(layout.mixId ? "&layout="+encodeURIComponent(layout.mixId) : "")+listTrialHash(assumptions)}>Open unit economics ledger</a>
      </section>}
      {!site.screen.estimate && <p>{site.screen.cost.value} · {site.screen.cost.basis}</p>}
      {site.screen.proxy != null && <p>Workbook depot proxy · {amounts(site.screen.proxy,2)} per charge, excluding electricity.</p>}
      {proxyReading(site.screen) && <p>{proxyReading(site.screen)}</p>}
      {site.next && <p><b>Next check</b> · {site.next}</p>}
      <ChargingLink site={site.id} revision={site.revision} basis="detail">Open detailed site case</ChargingLink>
    </> : <form onSubmit={submit}>
      <p>Compare annual net cost divided by completed charges. Trial assumptions apply for this session. Each shared acquisition layout keeps its filed stall count.</p>
      <div className="pipeline-assumption-fields">
        <label>Utility upgrade ($)<input className="field" name="upgrade" type="number" min="0" max="1000000000" step="any" placeholder={optional(c?.upgrade)} defaultValue={assumptions.upgrade}/></label>
        <label>Construction per stall ($)<input className="field" name="unitBuild" type="number" min="0" max="1000000000" step="any" placeholder={optional(c?.unitBuild)} defaultValue={assumptions.unitBuild}/></label>
        <label>Annual staffing per 24-hour post ($)<input className="field" name="attendant" type="number" min="0" max="1000000000" step="any" placeholder={optional(c?.attendant)} defaultValue={assumptions.attendant}/></label>
      </div>
      <label className="pipeline-cash-option"><input className="check" type="checkbox" name="creditCash" defaultChecked={assumptions.creditCash}/>Credit retained annual business income where supported</label>
      <p>{annual != null && <>Workbook volume is {Math.round(annual).toLocaleString("en-US")} charges per stall per year. </>}Every layout uses the same utilization per stall. Shared acquisition cases show their filed utility budgets. Other estimates compare the starting upgrade with a 50% higher upgrade at the same stall count. Electricity and utility demand charges are excluded.</p>
      <div className="pipeline-dialog-actions"><button className="primary" type="submit">Apply to list</button><button type="button" className="text-link" onClick={()=>apply(defaultListAssumptions)}>Restore defaults</button></div>
    </form>}
  </dialog>;
}
