import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import DepotDeskAssessments from "../../app/acquisition/DepotDeskAssessments";
import type { DepotDocumentView } from "../../lib/acquisition/depotDocuments";
import { depotLayout, reviewDepotLayout, type DepotLayout } from "../../lib/acquisition/depotLayout";
import {baseRow, box, pending, plan} from "../helpers/depotLayoutFixture";
import type { Point } from "../../lib/spaces/options";
test("one concurrent mix tests footprint, retained activity, connected access and distinct operational positions",()=>{
  const run=(delta:Partial<DepotLayout>)=>reviewDepotLayout({...plan,...delta}).counts;
  assert.deepEqual(run({}).parking,{supported:2,conditional:0,excluded:0});
  assert.equal(run({}).service,null);
  assert.equal(run({control:pending}).parking?.conditional,2);
  assert.equal(run({basis:"illustrative"}).parking?.conditional,2);
  assert.equal(run({rows:[{...baseRow,sweptPath:undefined}]}).parking?.conditional,2);
  assert.equal(run({vehicleEnvelope:{widthCm:250,lengthCm:300,minPassageCm:250}}).parking?.excluded,2);
  assert.equal(run({vehicleEnvelope:undefined}).parking?.conditional,2);
  assert.equal(run({gate:box(50,0,51,160)}).parking?.excluded,2,"a narrow join cannot carry the vehicle");
  assert.equal(run({gate:box(100,5,240,190)}).parking?.conditional,2,"interior gate needs a connection to the site perimeter");
  assert.equal(run({gate:undefined}).parking?.conditional,2);
  assert.equal(run({gate:box(50,0,50,20)}).parking?.excluded,2,"corner-only gate contact");
  assert.equal(run({retainedOperations:{status:"unavailable",detail:"Active loading."}}).parking?.excluded,2);
  assert.equal(run({protected:[{label:"Keep clear",polygon:box(200,570,40,40)}]}).parking?.excluded,1);
  assert.equal(run({protected:[{label:"Keep clear",polygon:box(200,300,40,40)}]}).parking?.excluded,2);
  assert.equal(run({footprint:box(0,0,450,1300)}).parking?.excluded,2,"continuous aisle goes outside the premises");
  const competing={...baseRow,label:"Alternative service bay",use:"service" as const,positions:1};
  const counts=run({rows:[baseRow,competing]});
  assert.equal(counts.parking?.supported,1);assert.equal(counts.service?.supported,0);
  const routeConflict=run({rows:[baseRow,{...competing,origin:[200,270],direction:"south"}]});
  assert.equal(routeConflict.parking?.supported,0);
});
test("opposite rows can use a common clear aisle; charging needs sufficient net supply at simultaneous load",()=>{
  const charger={...baseRow,label:"Charging",use:"charging" as const,origin:[100,260] as Point,side:"left" as const,depthCm:150,kwPerPosition:30};
  const commonRoute=box(100,260,240,240);
  const rows=[{...baseRow,connector:commonRoute},{...charger,connector:commonRoute}];
  const gate=box(0,270,270,220);
  assert.equal(reviewDepotLayout({...plan,gate,rows}).counts.charging?.conditional,2);
  const netChargingSupply={kw:60,evidence:"Example committed supply net of simultaneous service and retained loads."};
  assert.equal(reviewDepotLayout({...plan,gate,rows,netChargingSupply}).counts.charging?.supported,2);
  assert.equal(reviewDepotLayout({...plan,gate,rows,netChargingSupply:{...netChargingSupply,kw:59}}).counts.charging?.excluded,2);
  assert.equal(reviewDepotLayout({...plan,gate,rows:[{...rows[1],kwPerPosition:undefined}],netChargingSupply}).counts.charging?.conditional,2);
});
test("rejects intersecting, folded or repeated polygons and oversized scenarios",()=>{
  assert.ok(depotLayout.safeParse(plan).success);
  for(const footprint of [[[0,0],[100,100],[100,0],[0,100]],[[0,0],[10,0],[5,0],[10,10]],[[0,0],[0,0],[20,10]]]) {
    assert.equal(depotLayout.safeParse({...plan,footprint}).success,false);
  }
  assert.equal(depotLayout.safeParse({...plan,rows:[baseRow,baseRow]}).success,false);
  assert.equal(depotLayout.safeParse({...plan,rows:[{...baseRow,positions:130},{...baseRow,label:"Second",positions:130}]}).success,false);
});
test("authorized native assessment renders visual mix, unknown uses and measurements; withheld views reveal none",()=>{
  const entry={kind:"source-review" as const,asOf:"2030-01-01",citations:[],note:"Reviewed plan.",question:"Confirm the approach.",layout:plan,withheld:false};
  const original={id:plan.jobId,resultId:plan.resultId,documentHref:"https://example.org/synthetic.pdf",status:"extracted",pages:[{page:1,match:"matched"}]} as DepotDocumentView;
  const render=(withheld:boolean,documents=[original])=>renderToStaticMarkup(createElement(DepotDeskAssessments,{assessments:[{...entry,withheld}],documents}));
  const shown=render(false);
  for(const text of ["Combined depot layout","<svg","Test parking","Positions in this operating mix","Unassessed",plan.scaleBasis]) assert.ok(shown.includes(text));
  assert.match(shown,/synthetic.pdf#page=1/);
  assert.doesNotMatch(render(false,[]),/Combined depot layout/);
  assert.doesNotMatch(render(true),/Combined depot layout|Test parking|Fictional dimension/);
});
