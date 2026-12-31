import { kinds } from "@/lib/spaces/options";
import { layoutAnnotations, zoneLabel, aisleLabel, filedApproach, type LayoutGuideInput, type GuideMode } from "@/lib/spaces/layoutAnnotations";

const ink="#112b30";
const fills={
  approach:"#57e4e1", turn:"#ffc669", area:"#d3f7e9", clear:"#fff0e3",
  aisle:"#ffd381", stall:"#094a73",
};

/** The map and the original aerial render the same projected geometry. */
export function LayoutGuide(props: LayoutGuideInput & {directions?: boolean}) {
  const mode=props.mode ?? "clean";
  const {arrows, turns, labels}=layoutAnnotations({...props,mode});
  const scale=props.unit ?? 1;
  return <g pointerEvents="none" data-testid="layout-guide" data-mode={mode} fontFamily="system-ui, sans-serif" fontWeight="700">
    {props.directions!==false && arrows.map(({center:[x,y],degrees},i)=>
      <path key={"a"+i} d="M-6 -6 L7 0 L-6 6 L-3 0 Z" transform={"translate("+x+" "+y+") rotate("+degrees+") scale("+scale+")"}
        fill={fills.approach} stroke={ink} strokeWidth="1.5" strokeLinejoin="round">
        <title>Proposed approach direction</title>
      </path>)}
    {turns.map(([x,y],i)=>
      <circle key={"t"+i} cx={x} cy={y} r={4.5*scale} fill={fills.turn} stroke={ink} strokeWidth={1.5*scale}>
        <title>Check turning clearance</title>
      </circle>)}
    {labels.map(({kind,title,text,anchor:[ax,ay],x,y,width,height},i)=>{
      const cx=x+width/2, cy=y+height/2;
      const stall=kind==="stall";
      return <g key={"l"+i} data-guide={kind}>
        <title>{title}</title>
        {(ay<y || ay>y+height || ax<x || ax>x+width) &&
          <line x1={ax} y1={ay} x2={cx} y2={cy} stroke={ink} strokeWidth={1.35*scale} />}
        <rect x={x} y={y} width={width} height={height} rx={scale*4}
          stroke={stall ? "#ffffff" : ink} strokeWidth={scale} fill={fills[kind]} />
        <text x={cx} y={cy} textAnchor="middle" dominantBaseline="central" fontSize={(stall?9:11)*scale}
          fill={stall ? "#ffffff" : ink} textLength={Math.min(width-4*scale,text.length*6.45*scale)}
          lengthAdjust="spacingAndGlyphs">{text}</text>
      </g>;
    })}
  </g>;
}

const guideNames={clean:"Clean",annotated:"Annotated",engineering:"Engineering"} as const;
export function GuideModes({mode,onMode}: {mode:GuideMode; onMode:(mode:GuideMode)=>void}) {
  return <div role="group" aria-label="Drawing detail" className="space-tabs"
    style={{display:"flex",width:"100%",maxWidth:380,marginBlock:6}}>
    {(["clean","annotated","engineering"] as const).map(value=>
      <button key={value} type="button" className={mode===value ? "segmented on" : "segmented"}
        style={{minHeight:44,flex:"1 1 auto",paddingInline:4,fontSize:12}}
        aria-pressed={mode===value} onClick={()=>onMode(value)}>{guideNames[value]}</button>)}
  </div>;
}

export function GuideToggle({shown, onChange}: {shown:boolean; onChange:(next:boolean)=>void}) {
  return <button type="button" className="paper-btn" aria-pressed={shown}
    title="Show or hide area labels, stall numbers and proposed directions"
    onClick={()=>onChange(!shown)}>{shown ? "Hide guide" : "Show guide"}</button>;
}

/** Keep the complete wording available even when leaders collide at a small zoom. */
export function DrawingLabels({zones,sketch}: Pick<LayoutGuideInput,"zones"|"sketch">) {
  if (!zones.length && !sketch) return null;
  return <details className="disclosure" data-testid="drawing-labels" style={{margin:"8px 0",fontSize:13,lineHeight:1.45,overflowWrap:"anywhere"}}>
    <summary className="disclosure" style={{cursor:"pointer",fontWeight:700}}>All drawing labels</summary>
    {sketch && <p>{filedApproach(sketch).length
      ? "Proposed entry → check turns → check return. Confirm the exit separately."
      : "Entry, turns and exit need a traced path."}</p>}
    <ul style={{paddingLeft:18,marginBlock:6}}>
      {zones.map((z,i)=><li key={"z"+i}>
        <strong>{zoneLabel(z,sketch)}</strong>{z.kind!=="clear" && <> · {kinds[z.kind].label}</>}
        {z.check && <div>{z.check}</div>}
      </li>)}
      {sketch?.guideRows?.map((row,i)=><li key={"r"+i}>
        <strong>{aisleLabel(row,i)}</strong> · {row.area} · {row.count} at {row.angle}° · modeled width
      </li>)}
    </ul>
    {sketch && <small>Engineering view uses letters for banks and numbers for individual stalls. Confirm clear width and use rights on site.</small>}
  </details>;
}
