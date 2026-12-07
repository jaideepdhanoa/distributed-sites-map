import assert from "node:assert/strict";
import test from "node:test";
import {createElement} from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {layoutSourcePages} from "../../lib/acquisition/depotLayoutReadiness";
import DepotLayoutReadiness from "../../app/acquisition/DepotLayoutReadiness";
import type { DepotDocumentView, DepotDocumentPage } from "../../lib/acquisition/depotDocuments";

const page=(number:number,texts:string[]):DepotDocumentPage=>({page:number,width:600,height:400,source:"ocr",match:"matched",imageHref:null,
  regions:texts.map(text=>({kind:"plan",text,box:[0.1,0.1,0.8,0.6]}))});
const doc:DepotDocumentView={id:"job-a",siteId:"site-a",resultId:"result-a",status:"extracted",rightsBasis:"Synthetic review",
  title:"Example offer",premises:"Offered yard",origin:"publisher",matchBasis:null,sourceDate:null,sourceHref:null,
  documentHref:null,reason:null,sourceLabel:"Example",revision:"r1",pages:[]};

test("identifies cues by exact current page and passage without assigning geometry or combining documents",()=>{
  const evidence={...doc,pages:[page(1,["Site plan","Scale 1:250","Gate width shown","Vehicle envelope","Loading apron"]),
    page(2,["Yard plan; 24 parking spaces","Warehouse clear height 30 ft","Standalone 90 m"]),
    page(3,["Requested floor plan","Check whether there is a swept path","Open question: vehicle length?"]),
    {...page(4,["Drawing scale 1:300"]),match:"unresolved" as const},page(5,["Vicinity map","Site plan","Scale 1:200"]),
    page(6,["Site plan","Not to scale","Scale 1:250"]),page(7,["Site plan available on request","No gate width is shown"]) ]};
  const rows=layoutSourcePages(evidence);
  assert.deepEqual(rows.map(p=>[p.page,p.drawingCandidate]),[[1,true],[2,false],[6,false]]);
  assert.equal(rows[0].passages.scale,1);assert.equal(rows[0].passages.route,2);assert.equal(rows[0].passages.operations,4);
  assert.equal(rows[1].passages.scale,undefined);assert.equal(rows[2].passages.scale,undefined);
  assert.deepEqual(rows[0].passages,{drawing:0,scale:1,route:2,vehicle:3,operations:4});
  for(const denied of [{...evidence,status:"revoked" as const},{...evidence,status:"queued" as const},{...evidence,resultId:null},{...evidence,rightsBasis:null}]) assert.deepEqual(layoutSourcePages(denied),[]);
});
test("navigation is pinned to the actual offer, original revision, page and region; only an exact saved layout displays as filed",()=>{
  const pages=layoutSourcePages({...doc,pages:[page(2,["Site plan","Dimension line 12.5 metres","Swept path drawing"])]});
  const render=(filed:{jobId:string;resultId:string;page:number}[],siteId?:string)=>renderToStaticMarkup(createElement(DepotLayoutReadiness,{siteId,pages,filed,onSelect:()=>{}}));
  const normal=render([{jobId:doc.id,resultId:"obsolete",page:2}],doc.siteId);
  for(const text of ["Drawing to check for scale","Still to locate","operating rights","/properties/site-a?section=evidence","result=result-a","docPage=2","passage=1"]) assert.ok(normal.includes(text));
  assert.doesNotMatch(normal,/Reviewed layout filed|supported positions/);
  assert.match(render([{jobId:doc.id,resultId:doc.resultId!,page:2}],doc.siteId),/Reviewed layout filed/);
  assert.doesNotMatch(render([],undefined),/\/properties\/site-a|job-a|result-a/);
});

test("matches native plan and route labels and a bare scaled notation only in drawing context",()=>{
  const pages=layoutSourcePages({...doc,pages:[page(1,["配置図","１：２００","設計車両のホイールベース","車両動線"]),
    page(2,["Plano de planta","Escala 1:200","Radio de giro"]),page(3,["１：２００"]),page(4,["配置図","縮尺不明","１：２００"]),
    page(5,["Plano de planta sin escala","Escala 1:200"])]});
  assert.deepEqual(pages.map(p=>[p.page,p.drawingCandidate]),[[1,true],[2,true],[4,false],[5,false]]);
  assert.equal(pages[0].passages.vehicle,2);
  assert.equal(pages[1].passages.route,2);
});
test("separates locator inset scales from an independently bounded plan on the same page",()=>{
  const p=page(1,["Vicinity map","Scale 1:500","Site plan","Gate width shown"]);
  p.regions[0].box=[0.6,0.2,0.9,0.35];
  p.regions[1].box=[0.6,0.4,0.9,0.45];
  p.regions[2].box=[0.01,0.01,0.4,0.15];
  p.regions[3].box=[0.1,0.2,0.4,0.25];
  const read=()=>layoutSourcePages({...doc,pages:[p]})[0];
  assert.equal(read().passages.drawing,2);
  assert.equal(read().passages.route,3);
  assert.equal(read().passages.scale,undefined);
  p.regions[2].text="Site plan scale 1:200";
  assert.equal(read().passages.scale,2);assert.equal(read().drawingCandidate,true);
});
