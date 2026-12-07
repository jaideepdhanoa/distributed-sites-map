import { reviewDepotLayout, type DepotLayout } from "@/lib/acquisition/depotLayout";
import { assessmentUses, type AssessmentUse } from "@/lib/acquisition/useAssessment";
import type { Point } from "@/lib/spaces/options";

const uses:AssessmentUse[]=["parking","service","charging"];
const colors={parking:"#52705d",service:"#875638",charging:"#466786"} as const;
const supportedFill={parking:"#b7d0bb",service:"#d8b69e",charging:"#acc6db"} as const;
const points=(polygon:Point[])=>polygon.map(point=>point.join(",")).join(" ");
const cm=(value:number)=>Number((value/100).toFixed(2))+" m";
const sourceBasis={"dimensioned-plan":"Dimensioned plan","measured-survey":"Measured survey",illustrative:"Illustrative geometry"};

export default function DepotLayoutReview({plan}:{plan:DepotLayout}) {
  const {rows,counts}=reviewDepotLayout(plan);
  const shapes=[plan.footprint,...plan.protected.map(p=>p.polygon),...(plan.gate?[plan.gate]:[]),...rows.flatMap(row=>[row.aisle,...(row.connector?[row.connector]:[]),...row.slots.map(s=>s.outline)])];
  const vertices=shapes.flat();
  const x=vertices.map(p=>p[0]),y=vertices.map(p=>p[1]);
  const minX=Math.min(...x),minY=Math.min(...y),width=Math.max(...x)-minX,height=Math.max(...y)-minY;
  const padding=Math.max(width,height)*0.025;
  return <section className="depot-layout-review" aria-label="Combined depot layout">
    <h4>Combined depot layout</h4>
    <p>{sourceBasis[plan.basis]} · Page {plan.page} · {plan.scaleBasis}</p>
    <p><strong>Vehicle</strong> · {plan.vehicle}{plan.vehicleEnvelope && " · "+cm(plan.vehicleEnvelope.lengthCm)+" × "+cm(plan.vehicleEnvelope.widthCm)+" · "+cm(plan.vehicleEnvelope.minPassageCm)+" passage"}<br/><strong>Operating period</strong> · {plan.operatingPeriod}</p>
    <figure>
      <svg viewBox={[minX-padding,minY-padding,width+2*padding,height+2*padding].join(" ")} role="img" aria-label="Concurrent parking, service and charging layout with protected areas and proposed vehicle routes">
        <polygon points={points(plan.footprint)} fill="#f6f5ec" stroke="#5c625a" vectorEffect="non-scaling-stroke"/>
        {plan.protected.map((p,i)=><polygon key={i} points={points(p.polygon)} fill="#c4b4a4"><title>{p.label}</title></polygon>)}
        {rows.map((row,i)=><g key={i} fill="#c8d7da">{row.connector && <polygon points={points(row.connector)}/>}<polygon points={points(row.aisle)}/></g>)}
        {plan.gate && <polygon points={points(plan.gate)} fill="#7c9399"><title>Gate</title></polygon>}
        {rows.map(row=><g key={row.label}><title>{row.label}</title>{row.slots.map((slot,i)=><polygon key={i} points={points(slot.outline)}
          fill={slot.outcome==="supported"?supportedFill[row.use]:slot.outcome==="excluded"?"#c98273":"#fbf4df"} stroke={colors[row.use]} vectorEffect="non-scaling-stroke">
          <title>{row.label+" · Position "+(i+1)+" · "+slot.outcome}</title></polygon>)}</g>)}
      </svg>
      <figcaption>Proposed positions share one footprint. Cream positions are conditional, red positions are excluded, and blue-grey areas carry vehicles.</figcaption>
    </figure>
    <table><caption>Positions in this operating mix</caption><thead><tr><th scope="col">Use</th><th scope="col">Supported</th><th scope="col">Conditional</th><th scope="col">Excluded</th></tr></thead>
      <tbody>{uses.map(use=>{const n=counts[use];return <tr key={use}><th scope="row">{assessmentUses[use]}</th>{n?<><td>{n.supported}</td><td>{n.conditional}</td><td>{n.excluded}</td></>:<td colSpan={3}>Unassessed</td>}</tr>;})}</tbody></table>
    <details className="disclosure"><summary className="disclosure">Measurements, rights and route checks</summary>
      {([["Footprint control",plan.control],["Gate and circulation",plan.circulation],["Retained operations",plan.retainedOperations]] as const).map(([label,check])=><p key={label}><strong>{label}</strong> · {check.status} · {check.detail}</p>)}
      {plan.netChargingSupply && <p><strong>Net committed charging supply</strong> · {plan.netChargingSupply.kw} kW · {plan.netChargingSupply.evidence}</p>}
      {!!plan.protected.length && <p><strong>Keep clear</strong> · {plan.protected.map(p=>p.label).join(", ")}</p>}
      {rows.map((row,i)=><div key={row.label}><strong>{row.label}</strong><p>{row.slots.length} proposed · {cm(row.pitchCm)} frontage × {cm(row.depthCm)} depth · {cm(row.aisleCm)} aisle{plan.rows[i].kwPerPosition!==undefined && " · "+plan.rows[i].kwPerPosition+" kW per position"}</p>
        {plan.rows[i].sweptPath && <p>Vehicle swept path · {plan.rows[i].sweptPath.status} · {plan.rows[i].sweptPath.detail}</p>}
        <p>Area rights · {row.rights.status} · {row.rights.detail}<br/>Working clearance and equipment · {row.operationalFit.status} · {row.operationalFit.detail}</p>
        {!!row.reasons.length && <ul>{row.reasons.map(reason=><li key={reason}>{reason}</li>)}</ul>}</div>)}
    </details>
  </section>;
}
