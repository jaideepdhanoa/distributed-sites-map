import type { FleetAreaDiagram } from "@/lib/selection/fleetAreaDiagram";

export default function FleetBoundaryDiagram({ diagram }: { diagram: FleetAreaDiagram }) {
  const edge = diagram.nearest;
  return <figure className="fleet-boundary-diagram">
    <svg viewBox="0 0 288 136" role="img" aria-label={edge
      ? "Referral pin and the straight-line gap to the closest mapped boundary segment"
      : "Referral pin inside the mapped fleet operating area"}>
      <rect width="288" height="136" fill="#f4f3ea"/>
      {diagram.paths.map((d,i)=><path key={i} d={d} fill={edge ? "none" : "#dbe9d7"} fillRule="evenodd"
        stroke="#477660" strokeWidth={edge ? 3 : 1.5} strokeLinejoin="round" strokeLinecap="round"/>)}
      {edge && <><line x1={diagram.pin[0]} y1={diagram.pin[1]} x2={edge[0]} y2={edge[1]}
          stroke="#54625b" strokeWidth="2" strokeDasharray="4 3"/>
        <circle cx={edge[0]} cy={edge[1]} r="3.5" fill="#fffdf7" stroke="#477660" strokeWidth="2"/></>}
      <circle cx={diagram.pin[0]} cy={diagram.pin[1]} r="5.5" fill="#a04429" stroke="white" strokeWidth="2"/>
    </svg>
    <figcaption><span><i className="fleet-diagram-pin"/>Referral pin</span>
      <span><i className="fleet-diagram-edge"/>{edge ? "Closest boundary segment" : "Fleet operating area"}</span>
      <span>North up</span></figcaption>
  </figure>;
}
