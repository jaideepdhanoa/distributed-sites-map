import { useId, useState } from "react";
import type { Aerial, Zone, Point } from "@/lib/spaces/options";
import { spaceMapColors } from "@/lib/spaces/mapColors";
import { AerialReference } from "./AerialReference";
import { LayoutGuide } from "./LayoutGuide";
import type { GuideMode } from "@/lib/spaces/layoutAnnotations";
import { VehicleApproach, ApproachPins, approachLines, type ApproachDetails } from "./VehicleApproach";
import { kinds } from "@/lib/spaces/options";

export default function OptionAerial({ image, zones, sketch, route:trial, parcel, pin, onPin, focus, active, labels=false, guide=labels || Boolean(sketch), mode, thumbnail=false, orientationEdge, reviewed = [], onSelect, onPoint, corner, onCorner, inspectClear=false }: ApproachDetails & {
  mode?: GuideMode; guide?: boolean; inspectClear?: boolean; focus?: Zone[]; sketch?: import("@/lib/spaces/parcelLayout").Sketch | null; image: Aerial; zones: Zone[]; active?: string; labels?:boolean; thumbnail?:boolean; orientationEdge?:number | null; reviewed?: string[]; onSelect?: (area: string, zone: Zone) => void; onPoint?: (point: Point, corner?: number) => void; corner?: number; onCorner?: (corner: number) => void;
}) {
  const frameLabel = image.kind === "site-plan" ? "Site plan" : image.kind === "site-photo" ? "Site photo" : "Site aerial";
  const route=trial?.frameId===image.id ? trial : undefined;
  const lines=approachLines(sketch,route);
  const pins=lines.length>0 && guide && !onPoint && !thumbnail && route && onPin && (pin!=null || (mode ?? "clean")!=="clean");
  const project=([x,y]:Point):Point=>[x*image.width/100,y*image.height/100];
  const points=focus?.flatMap(z=>z.points);
  if (points?.length && parcel) points.push(...parcel);
  if (points?.length && sketch) points.push(...lines.flat(), ...(route?.checks.map(check=>check.p) ?? []), ...(route?.band ?? []), ...(route?.obstacles?.flat() ?? []),
    ...sketch.aisles.flat(),...sketch.stalls.flat());
  let box=[0,0,image.width,image.height];
  if(points?.length) {
    const xs=points.map(p=>p[0]),ys=points.map(p=>p[1]);
    const margin=Math.max(3,(Math.max(...xs)-Math.min(...xs))*.12,(Math.max(...ys)-Math.min(...ys))*.12);
    const left=Math.max(0,Math.min(...xs)-margin),top=Math.max(0,Math.min(...ys)-margin);
    box=[left*image.width/100,top*image.height/100,(Math.min(100,Math.max(...xs)+margin)-left)*image.width/100,
      (Math.min(100,Math.max(...ys)+margin)-top)*image.height/100];
  }
  const drawingSize=Math.min(box[2],box[3]);
  const pattern = useId().replace(/:/g, "");
  const [failed, setFailed] = useState("");
  function position(svg: SVGSVGElement, x: number, y: number): Point | undefined {
    const matrix = svg.getScreenCTM();
    if (!matrix) return;
    const pt = new DOMPoint(x, y).matrixTransform(matrix.inverse());
    if (pt.x < 0 || pt.y < 0 || pt.x > image.width || pt.y > image.height) return;
    return [Math.round(pt.x * 1000 / image.width) / 10, Math.round(pt.y * 1000 / image.height) / 10];
  }
  const imageUnavailable = failed === image.id;
  const retryImage = <button type="button" className="text-link" onClick={() => setFailed("")}>Retry image</button>;
  if (imageUnavailable && thumbnail) return <small role="status">Aerial unavailable</small>;
  if (imageUnavailable && (!sketch || onPoint))
    return <p role="status">The source image could not be displayed. {retryImage}</p>;
  return <figure className="option-aerial">
    {imageUnavailable && <p role="status">Source image unavailable. Showing the layout on a plain background. {retryImage}</p>}
    <svg viewBox={box.join(" ")} role={pins ? "group" : "img"} aria-label={imageUnavailable ? "Layout drawing without source image" : zones.length ? frameLabel + " showing " + zones.map(z => z.label).join(", ") : frameLabel}
      onClick={onPoint ? event => {
        const point = position(event.currentTarget, event.clientX, event.clientY);
        if (point) onPoint(point);
      } : undefined}>
      <defs><pattern id={pattern} width="10" height="10" patternUnits="userSpaceOnUse"><path d="M-2 2L2 -2M0 10L10 0M8 12L12 8" stroke="white" strokeWidth="2.5" /></pattern></defs>
      {imageUnavailable
        ? <rect width={image.width} height={image.height} fill="#555a58" />
        : <image onError={() => setFailed(image.id)} href={image.src} width={image.width} height={image.height} />}
      {zones.map((z, i) => {
        const clear = z.kind === "clear", selected = !active || active === z.label;
        const points = z.points.map(([x,y]) => [x * image.width / 100, y * image.height / 100].join(",")).join(" ");
        const amber = labels && active === z.label && !clear;
        const fill = clear ? "url(#" + pattern + ")" : amber ? spaceMapColors.focused : z.kind === "bay" ? spaceMapColors.bay : spaceMapColors.outdoor;
        return <g key={z.label + i} opacity={clear || selected ? 1 : .65} onClick={(!clear || inspectClear) && onSelect ? () => onSelect(z.label, z) : undefined} style={(!clear || inspectClear) && onSelect ? { cursor: "pointer" } : undefined}><title>{z.label+" · "+kinds[z.kind].label}</title>
          <polygon points={points} fill={fill} fillOpacity={clear ? .7 : .35} stroke="#152b27" strokeWidth="4" vectorEffect="non-scaling-stroke" />
          <polygon points={points} fill="none" stroke={clear ? "#fff" : amber ? "#ffe08b" : z.kind === "bay" ? "#ffe49a" : "#abffe0"} strokeWidth="2"
            strokeDasharray={clear || reviewed.includes(z.label) ? undefined : "6 4"} vectorEffect="non-scaling-stroke" />
          {selected && !clear && orientationEdge != null && z.points[orientationEdge] && (() => {
            const a = z.points[orientationEdge], b = z.points[(orientationEdge+1) % z.points.length];
            return <g pointerEvents="none"><line x1={a[0]*image.width/100} y1={a[1]*image.height/100} x2={b[0]*image.width/100} y2={b[1]*image.height/100}
              stroke="#ffe08b" strokeWidth="5" vectorEffect="non-scaling-stroke"/>
              <text x={(a[0]+b[0])*image.width/200} y={(a[1]+b[1])*image.height/200} textAnchor="middle" fill="white" stroke="#17261e"
                strokeWidth={drawingSize*.009} paintOrder="stroke" fontWeight="700" fontSize={drawingSize*.035}>Edge {orientationEdge+1}</text></g>;
          })()}
        </g>;
      })}
      {sketch && (["aisles","stalls"] as const).map(key=>sketch[key].map((ring,i)=>
        <polygon key={key+i} pointerEvents="none" points={ring.map(([x,y])=>[x*image.width/100,y*image.height/100].join(",")).join(" ")}
          fill={key==="stalls"?spaceMapColors.stalls:spaceMapColors.aisles} fillOpacity={.66} stroke="white" strokeWidth={1.4} vectorEffect="non-scaling-stroke" />))}
      <VehicleApproach lines={lines} route={route} parcel={zones.length || sketch ? parcel : undefined} project={project} unit={drawingSize/360}
        guide={guide && !onPoint && !thumbnail} />
      {guide && !onPoint && !thumbnail && <LayoutGuide mode={mode} zones={zones} active={active} sketch={sketch}
        project={project} directions={false}
        viewport={{x:box[0],y:box[1],width:box[2],height:box[3]}} unit={drawingSize/360} />}
      {guide && !onPoint && !thumbnail && !imageUnavailable && orientationEdge == null &&
        <AerialReference mode={mode ?? "clean"} image={image} box={box} zones={zones} active={active} sketch={sketch} />}
      {pins && <ApproachPins route={route} project={project} pin={pin} onPin={onPin} unit={drawingSize/360}/>}
      {onPoint && zones.find(z => z.label === active)?.points.map(([x,y], index) => (
        <g key={index} transform={`translate(${x * image.width / 100},${y * image.height / 100})`}
          style={{touchAction:"none",cursor:"grab"}} onClick={event => event.stopPropagation()}
          onPointerDown={event => { event.preventDefault(); onCorner?.(index); event.currentTarget.setPointerCapture(event.pointerId); }}
          onPointerMove={event => {
            const svg = event.currentTarget.ownerSVGElement;
            if (!svg || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
            const point = position(svg, event.clientX, event.clientY);
            if (point) onPoint(point, index);
          }}>
          <circle r={drawingSize * .04} fill="transparent" />
          <circle r={drawingSize * .013} fill={index === corner ? "#ffe49a" : "white"} stroke="#152b27" strokeWidth="2" vectorEffect="non-scaling-stroke" />
        </g>
      ))}
    </svg>
    <figcaption>{image.source} · {image.kind === "site-plan" ? "Filed " : ""}{image.date || "Date unknown"}{image.documentUrl && <> · <a href={image.documentUrl} target="_blank" rel="noopener noreferrer" className="text-link">Open source</a></>}</figcaption>
  </figure>;
}
