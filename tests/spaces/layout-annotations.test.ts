import assert from "node:assert/strict";
import test from "node:test";
import { filedApproach, layoutAnnotations, namedSketch } from "../../lib/spaces/layoutAnnotations";
import type { Point, Zone } from "../../lib/spaces/options";
import type { Sketch } from "../../lib/spaces/parcelLayout";

const viewport={x:0,y:0,width:520,height:340};
const project=([x,y]:Point):Point=>[x*5,y*3];
const zones:Zone[]=[
  {kind:"clear",label:"Wash queue",points:[[5,60],[40,60],[40,80],[5,80]]},
  {kind:"parking",label:"Outer row",points:[[60,20],[90,20],[90,60],[60,60]]},
];
const sketch:Sketch={
  stalls:[[[60,20],[65,20],[65,40],[60,40]],[[65,20],[70,20],[70,40],[65,40]]],
  aisles:[[[60,40],[90,40],[90,60],[60,60]]],
};
const input={zones,sketch,viewport,project};

test("Aisles and keep-clear areas do not imply a route or a legal exit",()=>{
  const result=layoutAnnotations(input);
  assert.deepEqual(result.arrows,[]);
  assert.deepEqual(result.turns,[]);
  const text=result.labels.map(l=>l.text);
  for (const item of ["Wash queue · keep clear","Outer row","Drive aisle","1","2"]) assert.ok(text.includes(item));
  assert.ok(!text.some(t=>/entry|exit/i.test(t)));
  assert.equal(layoutAnnotations({...input,sketch:null}).labels.length,2);
});

test("Arrows follow the filed point order and only existing bends get a turn check",()=>{
  const approach:Point[]=[[20,10],[20,10],[40,10],[40,45],[40,55]];
  const result=layoutAnnotations({...input,sketch:{...sketch,approach}});
  assert.deepEqual(result.route,[[100,30],[200,30],[200,135],[200,165]]);
  assert.deepEqual(result.turns,[[200,30]]);
  assert.deepEqual(result.arrows.map(a=>a.degrees),[0,90,90]);
  assert.deepEqual(result.arrows[0].center,[150,30]);
  assert.ok(result.labels.some(l=>l.text==="Check turn"));
  assert.equal(approach.length,5);
});

test("Discard incomplete routes instead of connecting across missing positions",()=>{
  for (const approach of [[],[[10,2]],[[20,5],[20,5]],[[10,2],[NaN,4],[40,6]]] as Point[][]) {
    assert.deepEqual(filedApproach({...sketch,approach}),[]);
  }
});

test("Dense labels stay inside the viewport, avoid one another and respect zoom",()=>{
  const dense=Array.from({length:10},(_,i)=>({...zones[1],label:"Area "+i}));
  const {labels}=layoutAnnotations({...input,zones:dense,active:"Area 9",sketch:null});
  assert.equal(labels[0].text,"Area 9");
  assert.ok(labels.length<dense.length);
  labels.forEach((a,i)=>{
    assert.ok(a.x>=0 && a.y>=0 && a.x+a.width<=viewport.width && a.y+a.height<=viewport.height);
    for (const b of labels.slice(i+1))
      assert.ok(a.x+a.width<=b.x || b.x+b.width<=a.x || a.y+a.height<=b.y || b.y+b.height<=a.y);
  });
  const zoomedOut=layoutAnnotations({...input,project:p=>p});
  assert.ok(!zoomedOut.labels.some(l=>l.kind==="stall"));
});

test("Protected entry and exit labels reflect recorded uses only",()=>{
  const labels=(label:string)=>layoutAnnotations({...input,sketch:null,zones:[{...zones[0],label}]}).labels.map(l=>l.text);
  assert.deepEqual(labels("Existing bay exit"),["Existing bay exit · keep clear"]);
  assert.deepEqual(labels("Entry"),["Entry · keep clear"]);
  assert.deepEqual(labels("Fire lane"),["Fire lane · keep clear"]);
});

test("Named bank, stall count and modeled shared aisle follow only a matching drawing",()=>{
  const rows=[{area:"Outer row",count:2,angle:90 as const,sharedAisle:true}];
  const labels=layoutAnnotations({...input,sketch:namedSketch(sketch,rows)}).labels.map(l=>l.text);
  assert.ok(labels.includes("A · 2 · Outer row"));
  assert.ok(labels.includes("A · 24 ft shared aisle"));
  assert.equal(namedSketch(sketch,[{...rows[0],count:3}])?.guideRows,undefined);
});

test("Clean groups adjacent openings, protects geometry and never borrows another row's count",()=>{
  const ring=(x:number,y:number,w=18,h=34):Point[]=>[[x,y],[x+w,y],[x+w,y+h],[x,y+h]];
  const bays:Zone[]=["East","West","Central"].map((side,i)=>({
    kind:"bay",label:side+" opening of covered wash bank",points:ring([136,110,365][i],130)
  }));
  const rows=bays.map(z=>({area:z.label,angle:90 as const,count:1,sharedAisle:true}));
  const plan={stalls:bays.map(z=>z.points),aisles:bays.map(z=>ring(z.points[0][0],164)),approach:[[50,50],[235,50],[235,280]] as Point[]};
  const args={project:(p:Point)=>p,viewport,zones:[...bays,zones[0]],sketch:namedSketch(plan,rows)};
  const clean=layoutAnnotations({...args,mode:"clean"});
  assert.deepEqual(clean.labels.map(l=>l.text),["Covered bays · 2","Covered bays · 1"]);
  assert.equal(clean.arrows.length,0);
  for (const l of clean.labels) for (const box of [...plan.stalls,...plan.aisles])
    assert.ok(l.x>=box[1][0] || l.x+l.width<=box[0][0] || l.y>=box[2][1] || l.y+l.height<=box[0][1]);
  const marked=layoutAnnotations({...args,mode:"annotated"});
  assert.equal(marked.arrows.length,2);
  assert.equal(marked.turns.length,1);
  assert.ok(marked.labels.some(l=>l.kind==="clear"));
  assert.ok(!marked.labels.some(l=>l.kind==="stall" || l.text.includes(" ft ")));
  const detail=layoutAnnotations({...args,mode:"engineering"});
  assert.equal(detail.labels.filter(l=>l.kind==="aisle").length,2);
  assert.ok(detail.labels.some(l=>l.text==="A/B · 24 ft shared aisle"));
  assert.equal(detail.labels.filter(l=>l.kind==="stall").length,3);
  assert.deepEqual(layoutAnnotations({...args,mode:"clean",sketch:null}).labels,[]);
  assert.equal(layoutAnnotations({...args,mode:"clean",sketch:null,active:bays[0].label}).labels.length,1);
});

test("Facing banks share an access warning only on overlapping pavement",()=>{
  const ring=(x:number,y:number):Point[]=>[[x,y],[x+55,y],[x+55,y+38],[x,y+38]];
  const rows=["Court","Canopy"].map(area=>({area,angle:90 as const,count:1,sharedAisle:true}));
  function count(y:number,mode:"annotated"|"engineering") {
    const plan={stalls:[ring(220,60),ring(220,y+38)],aisles:[ring(220,98),ring(220,y)]};
    const result=layoutAnnotations({zones:[],sketch:namedSketch(plan,rows),project:p=>p,viewport,mode});
    return result.labels.filter(l=>l.kind==="aisle").length;
  }
  assert.equal(count(120,"annotated"),1);
  assert.equal(count(120,"engineering"),2);
  assert.equal(count(136,"annotated"),2);
  assert.equal(count(190,"annotated"),2);
});

test("Untraced approaches stay untraced in each display mode",()=>{
  for (const mode of ["clean","annotated","engineering"] as const) {
    const guide=layoutAnnotations({...input,mode});
    assert.deepEqual(guide.arrows,[]);
    assert.deepEqual(guide.turns,[]);
    assert.ok(!guide.labels.some(l=>l.kind==="approach"));
  }
});
