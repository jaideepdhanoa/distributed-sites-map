import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {attachPhotoProposals,decisionPhotoChecks} from "../../lib/spaces/photoAnchors";
import {currentPhotoChecks,applyPhotoChecks,type PhotoCheck} from "../../lib/spaces/photoChecks";
import {photoFields} from "../../lib/spaces/photoFields";
import {pipelineFit,type PipelineFit} from "../../lib/spaces/pipelineFit";
import type {Assessment,Zone} from "../../lib/spaces/options";
import type {GroundReceipt} from "../../lib/spaces/automatedGround";
import {caseWithSpaceEvidence,pricingFitReview} from "../../lib/charging/fitEvidence";
import type {DealProps} from "../../lib/types";
import type {Inputs} from "../../lib/charging/model";
const box=(id:string,x:number):Zone=>({id,kind:"parking",label:id,points:[[x,10],[x+22,10],[x+22,40],[x,40]]});
const west=box("West",10), east=box("East",50);
const row:Assessment={revision:"111111111111",status:"reviewed",cohort:"active",recorded:null,baseline:"recorded",segment:"Wash",summary:"Synthetic",
  image:{id:"1111111111111111",src:"",source:"Synthetic owned aerial",date:"2026-01-01",width:200,height:200,metersPerPixel:.3048},zones:[west,east]};
const item=(effect:"candidate"|"constraint"|"unseen",area="West")=>({area,effect,date:"2026-05-01",sourceUrl:"https://kartaview.org/details/12/1",attribution:"Example contributor",observation:"Physical landmark beside the entrance.",nextCheck:"Check peak use at the entrance."});
const receipt=(f:ReturnType<typeof item>[]):GroundReceipt=>({status:"reviewed",findings:f});
const key=(f:ReturnType<typeof item>)=>createHash("sha256").update(JSON.stringify([f.sourceUrl,f.date,f.attribution,null,null,f.area,f.effect,f.observation,f.nextCheck])).digest("hex");
const base:PipelineFit={count:4,value:"4 spaces",basis:"Earlier drawn case",layouts:[
 {stalls:4,mixId:"west",parts:[{area:"West",stalls:4}],condition:"West"},
 {stalls:3,mixId:"east",parts:[{area:"East",stalls:3}],condition:"East"}]};
test("photo text alone cannot map to an identically named area or grant slots; no unseen or duplicate checks",()=>{
 const f=item("constraint"),seen=receipt([f,f,item("unseen")]);const checked=decisionPhotoChecks(seen,[],row);
 assert.equal(checked.length,1);assert.equal(checked[0].anchored,false);
 assert.equal(applyPhotoChecks(base,currentPhotoChecks({...row,photoChecks:checked})).count,4);
 assert.equal(pipelineFit(undefined,{...row,zones:[],photoChecks:checked},true,null).count,null);
});
test("confirmed polygon match affects only the named mix; geometry edits orphan it and a later field inspection settles it",()=>{
 const f=item("constraint");const field=photoFields(row).find(z=>z.zone.id==="West")!;
 const checked=decisionPhotoChecks(receipt([f]),[{id:key(f),field:field.id,landmark:"Two corroborating physical features"}],row);
 const assessed={...row,photoChecks:checked};const result=applyPhotoChecks(base,currentPhotoChecks(assessed));
 assert.equal(result.count,3);assert.equal(result.layouts?.[0].groundFit?.status,"conditional");assert.equal(result.layouts?.[1].groundFit,undefined);
 assert.equal(currentPhotoChecks(assessed,[box("West",20),east])[0].anchored,false);
 const inspected:Assessment={...assessed,groundEvidence:{observations:[{id:"x",area:"West",areaId:"West",revision:row.revision,finding:"supports",detail:"Measured the spaces at the gate.",stalls:[4,4],source:{kind:"field-measurement",permission:"permitted",reference:"Visit measurement",date:"2026-06-01"}}]}};
 assert.deepEqual(currentPhotoChecks(inspected),[]);
 const deal={chargingSpace:result} as DealProps;
 const sel={mixId:"west",values:{stalls:4},evidence:{stalls:{status:"verified",source:"Older report",date:"2026-01-01"}}} as Inputs;
 assert.equal(caseWithSpaceEvidence(deal,sel).values.stalls,null);
 assert.equal(caseWithSpaceEvidence(deal,{...sel,mixId:"east",values:{...sel.values,stalls:3}}).values.stalls,3);
});
test("later unlocated candidate keeps a historical zero open but cannot price it",()=>{
 const site={chargingSpace:{...base,photoChecks:currentPhotoChecks({...row,photoChecks:decisionPhotoChecks(receipt([item("candidate")]))})}} as DealProps;
 const sel={allOptionsReviewed:true,siteMaximumStalls:0,values:{stalls:0},evidence:{stalls:{source:"Measured existing lot",date:"2026-01-01",status:"verified"}}} as Inputs;
 assert.equal(pricingFitReview(site,sel)?.status,"unmeasured");
});
test("new parcel-backed candidate runs through the polygon solver as a conditional conversion and never a field-verified count",()=>{
 const initial={...row,zones:[],recorded:0};const f=item("candidate","Rear parking");
 const proposed={lead:key(f),zone:{...west,label:"Rear parking"},landmark:"Visible fence corner and doors"};
 const filing=attachPhotoProposals(initial,[{id:key(f),effect:"candidate"}],[],[proposed,proposed]);
 assert.equal(filing.zones.length,1);
 const geometry={...initial,zones:filing.zones};
 const checked=decisionPhotoChecks(receipt([f]),filing.links,geometry).map(c=>({...c,proposed:true}));
 const assessment={...geometry,photoChecks:checked};
 const site={id:"PIPE-PHX-0001",name:"Example",market:"PHX",cohort:"active" as const,revision:row.revision,center:null,frame:row.image!,zones:filing.zones.map(z=>({...z,edited:false}))};
 const fit=pipelineFit(site,assessment,true,0);
 assert.ok((fit.groundFit?.high ?? 0)>0);assert.equal(fit.groundFit?.low,0);assert.equal(fit.count,null);
 assert.ok(fit.layouts!.every(l=>l.groundFit?.status==="conditional"));
});
test("a shared-approach constraint targets dependent case edges and preserves an independent route",()=>{
 const route="Service frontage";
 const lane:Zone["points"]=[[5,50],[90,50],[90,60],[5,60]];
 const zones=[{...west,approaches:[{edge:0,id:route}],driveAisle:lane},{...east,approaches:[{edge:1,id:route}],driveAisle:lane}];
 const assessment={...row,zones};
 const field=photoFields(assessment).find(f=>f.route===route)!;assert.ok(field);
 const f=item("constraint",route);
 const checks=decisionPhotoChecks(receipt([f]),[{field:field.id,id:key(f),landmark:"Gate and loading curb."}],assessment);
 const enriched={...base,layouts:[...base.layouts!.map(l=>({...l,approachesByArea:{[l.parts![0].area]:[route]}})),
 {...base.layouts![0],mixId:"independent",approachesByArea:{West:["Unrelated aisle"]}}]};
 const output=applyPhotoChecks(enriched,currentPhotoChecks({...assessment,photoChecks:checks}));
 assert.deepEqual(output.layouts?.map(l=>l.groundFit?.status),["conditional","conditional",undefined]);
});


test("historical observations stay visible without changing a current measured count or introducing a price",()=>{
 const old={...item("constraint"),date:"2017-06-21"};
 const field=photoFields(row).find(z=>z.zone.id==="West")!;
 const checked=decisionPhotoChecks(receipt([old]),[{field:field.id,id:key(old),landmark:"Confirmed physical anchor."}],row);
 const output=applyPhotoChecks(base,currentPhotoChecks({...row,photoChecks:checked}));
 assert.equal(output.photoChecks?.[0].anchored,true);assert.equal(output.photoChecks?.[0].date,old.date);
 assert.deepEqual(output.layouts,base.layouts);assert.equal(output.count,base.count);
});
