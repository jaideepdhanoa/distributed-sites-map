import { layoutAnnotations, type LayoutGuideInput } from "@/lib/spaces/layoutAnnotations";

const ink="#112b30";
const fills={
  approach:"#57e4e1", turn:"#ffc669", area:"#d3f7e9", clear:"#fff0e3",
  aisle:"#ffd381", stall:"#094a73",
};

/** The map and the original aerial render the same projected geometry. */
export function LayoutGuide(props: LayoutGuideInput) {
  const {arrows, turns, labels}=layoutAnnotations(props);
  const scale=props.unit ?? 1;
  return <g pointerEvents="none" data-testid="layout-guide" fontFamily="system-ui, sans-serif" fontWeight="700">
    {arrows.map(({center:[x,y],degrees},i)=>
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
        {(ay<y || ay>y+height) &&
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

export function GuideToggle({shown, onChange}: {shown:boolean; onChange:(next:boolean)=>void}) {
  return <button type="button" className="paper-btn" aria-pressed={shown}
    title="Show or hide area labels, stall numbers and proposed directions"
    onClick={()=>onChange(!shown)}>{shown ? "Hide guide" : "Show guide"}</button>;
}
