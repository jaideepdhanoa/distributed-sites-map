import test from "node:test";
import assert from "node:assert/strict";
import {assessedParcel} from "../../lib/spaces/assessedMix";
import {buildCombinationCatalog,resolveCombination} from "../../lib/spaces/areaCombination";
import {reviewExpansion,reviewExpansionBelow} from "../../lib/spaces/expansionReview";
import type {Assessment,Zone} from "../../lib/spaces/options";
import {reviewPipelineExpansion} from "../../lib/spaces/pipelineExpansion";
import type {MapSpaceSite} from "../../lib/spaces/mapCatalog";
import type {ParcelCase} from "../../lib/spaces/parcelLayout";

const frame={width:200,height:200,metersPerPixel:0.3048};
const lot=(label:string,x:number,y:number,kind:Zone["kind"]="parking"):Zone=>
  ({label,kind,points:[[x,y],[x+24,y],[x+24,y+24],[x,y+24]]});
const term=(labels:string[],count:number):ParcelCase=>({name:"Layout "+count,condition:"Release the outlined rows.",
  rows:labels.map(area=>({area,count,edge:0,angle:90}))});
function example(zones:Zone[],filed:ParcelCase[]) {
  const assessment={status:"reviewed",zones,parcelCases:filed} as Assessment;
  const {cases,groups}=assessedParcel(zones,frame,assessment);
  const catalog=buildCombinationCatalog(zones,frame,assessment,cases,groups);
  return {cases,catalog};
}

test("replays multi-area improvements against a real measured seed and retains the original drawing",()=>{
  const lots=[lot("A",4,25),lot("B",38,25),lot("C",72,25)];
  const {cases,catalog}=example(lots,[term(lots.map(l=>l.label),2)]);
  const reference=cases[0], original=JSON.stringify(cases);
  const review=reviewExpansion(catalog,reference);
  assert.equal(review.baseStalls,6);
  const parking=review.branches.find(b=>b.scope==="Parking and existing pads")!;
  assert.ok(parking && parking.stalls>review.baseStalls);
  assert.ok(parking.changes.length>=2);
  assert.equal(parking.delta,parking.stalls-parking.baseStalls);
  assert.equal(parking.aboveKnown,parking.stalls-parking.knownStalls);
  assert.equal(parking.matchedMix,undefined);
  assert.match(parking.rights,/pending/);
  assert.match(parking.condition,/curbs/);
  const replay=resolveCombination(catalog,parking.ids,cases.find(c=>c.mixId===parking.baseMix));
  assert.equal(replay.valid,true);
  assert.equal(replay.stalls,parking.stalls);
  assert.deepEqual(reviewExpansion(catalog,reference),review);
  assert.equal(JSON.stringify(cases),original);
});

test("reports separate parking and bay-conversion branches with gains above the best prior branch drawing",()=>{
  const parking=[lot("First",3,20),lot("Second",36,20)];
  const shop={...lot("Bay",73,40,"bay"),points:[[73,40],[93,40],[93,51],[73,51]]} as Zone;
  const {cases,catalog}=example([...parking,shop],[term(parking.map(l=>l.label),1),term(parking.map(l=>l.label),3)]);
  const reference=cases.find(c=>!c.system && c.name==="Layout 1")!;
  const review=reviewExpansion(catalog,reference,{maxStates:120});
  assert.ok(review.branches.some(b=>b.scope==="Parking and existing pads" && b.knownStalls===6));
  assert.ok(review.branches.some(b=>b.scope.includes("Bay conversion") && b.knownStalls>6));
  for(const branch of review.branches) {
    assert.ok(branch.aboveKnown>0);
    assert.equal(branch.hasFiledBranch,true);
    const source=cases.find(c=>c.mixId===branch.baseMix)!;
    assert.equal(resolveCombination(catalog,branch.ids,source).stalls,branch.stalls);
  }
});

test("keeps the search bounded and an unknown reference explicitly unavailable",()=>{
  const zones=[lot("First",5,25),lot("Second",55,25)];
  const {cases,catalog}=example(zones,[term(["First","Second"],2)]);
  const zero=reviewExpansion(catalog,cases[0],{maxStates:0});
  assert.equal(zero.tested,0);
  assert.equal(zero.limited,true);
  assert.deepEqual(zero.branches,[]);
  const shallow=reviewExpansion(catalog,cases[0],{maxDepth:0,maxStates:1});
  assert.equal(shallow.tested,1);
  assert.equal(shallow.limited,true);
  assert.deepEqual(shallow.branches,[]);
  const stale=reviewExpansion(catalog,{...cases[0],mixId:"stale"});
  assert.equal(stale.tested,0);
  assert.match(stale.reason ?? "",/reference drawing/i);
});

test("does not count a held, unavailable or mutually exclusive outline as an independent gain",()=>{
  const initial=lot("In use",10,30);
  const zones=[initial,{...initial,label:"Overlapping use"},
    {...lot("Hold",40,30),fitHold:"footprint" as const},
    {...lot("Exclusive",70,30),useRight:{status:"unavailable" as const,detail:"Retained by tenant."}}];
  const {cases,catalog}=example(zones,[]);
  const result=reviewExpansion(catalog,cases[0]);
  for(const branch of result.branches) {
    const replay=resolveCombination(catalog,branch.ids,cases.find(c=>c.mixId===branch.baseMix));
    assert.ok(replay.valid);
    assert.ok(replay.components.every(p=>!["Hold","Exclusive"].includes(p.area)));
  }
  assert.deepEqual(result.branches,[]);
});

test("shortens actual expanded rows to a pre-service-step count and preserves source releases",()=>{
  const lots=[lot("Court A",3,20),lot("Court B",36,20),lot("Court C",70,20)];
  const {cases,catalog}=example(lots,[term(lots.map(l=>l.label),3)]);
  const reference=cases[0],review=reviewExpansion(catalog,reference);
  const largest=review.branches.find(b=>b.scope==="Parking and existing pads")!;
  assert.equal(largest.stalls,15);
  const base=cases.find(c=>c.mixId===largest.baseMix)!;
  const smaller=reviewExpansionBelow(catalog,largest,base,14)!;
  assert.equal(smaller.limitedByService,true);
  assert.equal(smaller.baseMix,largest.baseMix);
  assert.equal(smaller.stalls,14);
  const replay=resolveCombination(catalog,smaller.ids,base);
  assert.ok(replay.valid);
  assert.equal(replay.stalls,14);
  assert.deepEqual(replay.components.map(p=>p.area).sort(),lots.map(z=>z.label).sort());
  assert.ok(replay.components.every(c=>c.stalls>=3));
  assert.equal(reviewExpansionBelow(catalog,largest,base,9),undefined);
  assert.equal(reviewExpansionBelow(catalog,largest,base,16),undefined);
});

test("the Pipeline view returns separate snapshots and map geometry for both service load bands",()=>{
  const lots=[lot("First",3,20),lot("Second",36,20),lot("Third",70,20)];
  const image={...frame,id:"test-frame",source:"Synthetic test drawing",src:"",date:"2025"};
  const assessment={status:"reviewed",revision:"first",image,zones:lots,parcelCases:[term(lots.map(l=>l.label),3)]} as Assessment;
  const site={id:"PIPE-PHX-9999",cohort:"active",pipelineTrack:"charging",revision:assessment.revision,
    frame:image,zones:lots.map(zone=>({...zone,edited:false}))} as MapSpaceSite;
  const result=reviewPipelineExpansion(site,assessment);
  assert.equal(result.status,"reviewed");
  const bands=result.branches.filter(row=>row.scope==="Parking and existing pads");
  assert.deepEqual(bands.map(r=>r.stalls),[15,14]);
  assert.equal(bands[1].cost.requiredKw,2380);
  assert.equal(bands[1].cost.status,"withheld");
  assert.notEqual(bands[0].snapshot,bands[1].snapshot);
  for(const b of bands){
    const query=new URLSearchParams(b.href.slice(2));
    assert.equal(query.get("expansion"),b.snapshot);
    assert.deepEqual(query.getAll("part"),b.ids);
    assert.equal(query.get("mix"),b.baseMix);
  }
  assert.equal(reviewPipelineExpansion({...site,cohort:"off-market"},assessment).status,"out-of-scope");
  assert.equal(reviewPipelineExpansion({...site,revision:"changed"},assessment).status,"unavailable");
});

test("an existing larger release remains visible even when no new trial beats its capacity",()=>{
  const lotA=lot("Paved court",30,30);
  const image={...frame,id:"existing-test",source:"Synthetic survey",src:"",date:"2025"};
  const assessment={status:"reviewed",revision:"current",image,zones:[lotA],
    parcelCases:[term([lotA.label],2),{...term([lotA.label],5),condition:"Release the full court."}]} as Assessment;
  const site={id:"PIPE-PHX-9999",cohort:"active",pipelineTrack:"charging",revision:assessment.revision,
    frame:image,zones:[{...lotA,edited:false}]} as MapSpaceSite;
  const {cases}=assessedParcel(site.zones,image,assessment);
  const two=cases.find(c=>!c.system && c.name==="Layout 2")!;
  const charging={workingLayout:{mixId:two.mixId,stalls:2,drawingAvailable:true}} as Parameters<typeof reviewPipelineExpansion>[2];
  const result=reviewPipelineExpansion(site,assessment,charging);
  assert.deepEqual(result.branches,[]);
  assert.equal(result.filedAlternatives.length,1);
  const larger=result.filedAlternatives[0];
  assert.equal(larger.stalls,5);
  assert.equal(larger.delta,3);
  assert.equal(larger.name,"Layout 5");
  assert.deepEqual(larger.parts,[{area:lotA.label,stalls:5}]);
  assert.equal(larger.condition,"Release the full court.");
  assert.equal(larger.cost.base,null);
  assert.match(larger.cost.reason ?? "",/ledger|price|cost/i);
  assert.equal(new URLSearchParams(larger.href.slice(2)).get("mix"),larger.mix);
  assert.ok(larger.mix.startsWith("filed-"));
});
