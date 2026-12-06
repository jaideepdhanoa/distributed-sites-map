// North-up local projection for the small review graphic. Only screen coordinates
// are returned. The source outline remains in the authorized map snapshot.
type XY = [number, number];
export type FleetAreaDiagram = {
  pin: XY;
  paths: string[];
  nearest?: XY;
};

const width = 288, height = 136;
function viewport(points: XY[], origin: XY, minimumSpan: number) {
  const longitudeScale = Math.cos(origin[1] * Math.PI / 180);
  let left = 0, right = 0, top = 0, bottom = 0;
  for (const [x,y] of points) {
    const east = (x-origin[0])*longitudeScale, north = y-origin[1];
    left = Math.min(left,east); right = Math.max(right,east);
    bottom = Math.min(bottom,north); top = Math.max(top,north);
  }
  const scale = Math.min((width-44)/Math.max(minimumSpan,right-left), (height-38)/Math.max(minimumSpan,top-bottom));
  return ([x,y]:XY):XY => [
    Math.round(width/2 + ((x-origin[0])*longitudeScale-(left+right)/2)*scale),
    Math.round(height/2 - ((y-origin[1])-(bottom+top)/2)*scale),
  ];
}

// Trim a real line segment to the local graphic. Extending the drawing frame by
// two pixels keeps cropped edges clear of the coast / boundary convention.
function clipLine(a:XY,b:XY):[XY,XY] | undefined {
  let from=0, to=1;
  const dx=b[0]-a[0], dy=b[1]-a[1];
  for (const [p,q] of [[-dx,a[0]+2],[dx,width+2-a[0]],[-dy,a[1]+2],[dy,height+2-a[1]]]) {
    if (!p) { if (q<0) return; continue; }
    const ratio=q/p;
    if (p<0) from=Math.max(from,ratio); else to=Math.min(to,ratio);
    if (from>to) return;
  }
  const at=(t:number):XY=>[Math.round(a[0]+dx*t),Math.round(a[1]+dy*t)];
  return [at(from),at(to)];
}

export function localBoundaryDiagram(pin:XY, nearest:XY, ring:XY[], index:number):FleetAreaDiagram {
  // Around an outside pin, zoom to the pin and closest point. Include the
  // neighboring segments when the closest point is a vertex or the edge is short.
  const project=viewport([nearest],pin,.0015);
  const parts:string[]=[];
  const segments=ring.length-1;
  const included=new Set<number>();
  for(let offset=-2;offset<=2;offset++) {
    const at=(index-1+offset+segments)%segments;
    if(included.has(at)) continue;
    included.add(at);
    const line=clipLine(project(ring[at]),project(ring[at+1]));
    if(line) parts.push("M"+line[0].join(",")+"L"+line[1].join(","));
  }
  return {pin:project(pin),nearest:project(nearest),paths:parts};
}

export function coveredAreaDiagram(pin:XY, shapes:XY[][][]):FleetAreaDiagram {
  const points=shapes.flatMap(polygon=>polygon[0]);
  const project=viewport(points,pin,.0015);
  const paths=shapes.map(polygon=>polygon.map(ring=>{
    let path="",previous="";
    for(const value of ring) {
      const position=project(value).join(",");
      if(position!==previous) {path+=(path?"L":"M")+position; previous=position;}
    }
    return path+"Z";
  }).join("")).filter(Boolean);
  return {pin:project(pin),paths};
}
