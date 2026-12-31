import { useEffect, useRef } from "react";
import { geodesicInverse } from "@/lib/spaces/measure";
import { layoutAnnotations, type LayoutGuideInput } from "@/lib/spaces/layoutAnnotations";
import type { Aerial, Point } from "@/lib/spaces/options";

type Props=Pick<LayoutGuideInput,"zones"|"active"|"sketch"|"mode"> & {image:Aerial; box:number[]};

/** Work in the cropped SVG frame. Plans may have a calibrated scale without a known orientation. */
export function aerialReference({image,box,zones,active,sketch,mode}:Props) {
  const [x,y,width,height]=box;
  if (image.kind==="site-photo" || ![x,y,width,height,image.width,image.height].every(Number.isFinite)
    || Math.min(width,height,image.width,image.height)<=0) return null;
  const unit=Math.min(width,height)/360;
  let meters=image.metersPerPixel ?? 0;
  const bounds=!image.kind && image.bounds;
  if (bounds) {
    const [west,north,east,south]=bounds;
    if (!bounds.every(Number.isFinite) || west>=east || north<=south || west< -180 || east>180 ||
      north>90 || south< -90 || east-west>=180) return null;
    const lat=north+(south-north)*(y+height/2)/image.height;
    meters=geodesicInverse({lng:west,lat},{lng:east,lat}).meters/image.width;
  }
  if (!(meters>0 && Number.isFinite(meters))) return null;
  const maxBarFeet=78*unit*meters/0.3048;
  const step=10**Math.floor(Math.log10(maxBarFeet));
  const feet=[5,2,1].map(n=>step*n).find(n=>n<=maxBarFeet);
  if (!feet || feet<1) return null;
  const length=feet*0.3048/meters/unit;
  const offset=bounds ? 28 : 8;
  const w=offset+Math.max(48,length)+8, h=34;
  const project=([px,py]:Point):Point=>[px*image.width/100,py*image.height/100];
  const {labels,route}=layoutAnnotations({zones,active,sketch,mode,project,unit,viewport:{x,y,width,height}});
  const occupied=labels.map(l=>({left:l.x,top:l.y,right:l.x+l.width,bottom:l.y+l.height}));
  function avoid(points:Point[]) {
    const xs=points.map(p=>p[0]), ys=points.map(p=>p[1]);
    occupied.push({left:Math.min(...xs),top:Math.min(...ys),right:Math.max(...xs),bottom:Math.max(...ys)});
  }
  for (const ring of [...zones.map(z=>z.points),...sketch?.stalls ?? [],...sketch?.aisles ?? []]) avoid(ring.map(project));
  for (let i=1;i<route.length;i++) avoid([route[i-1],route[i]]);
  for (const top of [y+height-(h+6)*unit,y+6*unit]) {
    for (const left of [x+6*unit,x+width-(w+6)*unit]) {
      if (occupied.some(b=>b.left<left+(w+4)*unit && b.right>left-4*unit &&
        b.top<top+(h+4)*unit && b.bottom>top-4*unit)) continue;
      return {left,top,unit,w,h,offset,north:Boolean(bounds),length,feet};
    }
  }
  return null;
}

export function AerialReference(props:Props) {
  const mark=aerialReference(props);
  const layer=useRef<SVGGElement>(null);
  const unit=mark?.unit;
  useEffect(()=>{
    const group=layer.current, svg=group?.ownerSVGElement;
    if (!group || !svg || !unit || typeof ResizeObserver==="undefined") return;
    const size=()=>{group.style.visibility=(group.getScreenCTM()?.a ?? 0)<0.6 ? "hidden":"visible";};
    const observer=new ResizeObserver(size);
    observer.observe(svg);
    size();
    return ()=>observer.disconnect();
  },[unit]);
  if (!mark) return null;
  const {left,top,w,h,offset,north,length,feet}=mark;
  const mid=(offset+w-8)/2;
  return <g ref={layer} transform={"translate("+left+" "+top+") scale("+unit+")"}
    pointerEvents="none" fill="white" fontSize={11} fontWeight={700} textAnchor="middle">
    <title>{(north ? "North is up. " : "")+"Scale bar in feet"}</title>
    <rect width={w} height={h} rx={5} fill="#112b30" fillOpacity={.93}/>
    {north && <><text x={14} y={13}>N</text><path d="M14 15 L20 29 L14 26 L8 29 Z" fill="#57e4e1"/></>}
    <text x={mid} y={14}>{feet+" ft"}</text>
    <path d={"M"+(mid-length/2)+" 19 v6 h"+length+" v-6"} fill="none" stroke="white" strokeWidth={2}/>
  </g>;
}
