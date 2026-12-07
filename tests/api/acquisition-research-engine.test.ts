import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { memorySql } from "../helpers/sql";
import { importAcquisitionRecords } from "../../lib/acquisition/serverStore";
import { buildPropertyResearch, addSourceResearch, markResearchConflicts } from "../../lib/acquisition/propertyResearchEngine";
import { emptyPropertyResearch, type PropertyResearchResult } from "../../lib/acquisition/propertyResearch";
import type { AcquisitionSource } from "../../lib/acquisition/serverTypes";
import { addLinkedResearch, canReadLinkedCharging, linkedChargingResearch } from "../../lib/acquisition/linkedResearch";
import { referralOffer } from "../../lib/acquisition/propertyOffers";
import type { DealProps } from "../../lib/types";
import type { VerificationFinding } from "../../lib/acquisition/verification";

test("property findings keep a proposed service upgrade open, zero as reported and suite access attributed",()=>{
  const report=emptyPropertyResearch();
  const source:AcquisitionSource={sourceSystem:"asana",sourceKey:"1",revision:"r1",siteVersion:1,sourceUrl:"https://example.org/referral/1",
    observedAt:"2030-01-03T12:00:00Z",sourceUpdatedAt:null,market:"Example",siteName:"Sample premises",address:"Example premises, unit A",
    sourceText:"",uses:["Service center"],facts:{"Power (Avail / Req)":"TBC with utility","Site access":"Shared drive only during opening hours",
      "Parcel size":"0","Rent":"Private offer","Potential capacity":"1 MW?","Grid capacity":"Possible 1 MW upgrade"},recordKind:"lead",isCurrent:true,actor:"test"};
  addSourceResearch(report,source);
  const [{findings:parcel},,{findings:access},{findings:power}]=report.categories;
  assert.deepEqual(parcel.map(row=>row.value),["Example premises, unit A","0"]);
  assert.equal(access[0].premises,source.address);
  assert.deepEqual(power.map(row=>row.basis),["open","open"]);
  assert.equal(power[0].href,source.sourceUrl);
  assert.ok(!JSON.stringify(report).includes("Private offer"));
  const documentReport=emptyPropertyResearch();
  for (const text of ["See the flyer", "https://example.org/flyer.pdf", "javascript:alert(1)", " https://example.org/a https://example.org/b "]) {
    addSourceResearch(documentReport,{...source,facts:{"Flyer / Links":text}});
  }
  assert.deepEqual(documentReport.sourceDocuments?.map(doc=>doc.documentHref),[null,"https://example.org/flyer.pdf",null,null]);
  assert.equal(documentReport.sourceDocuments?.at(-1)?.text," https://example.org/a https://example.org/b ");
  assert.equal(documentReport.categories[1].findings.length,0);
  const supply = {...source,facts:{Power:"600 kW"}};
  addSourceResearch(report,supply);
  addSourceResearch(report,{...supply,sourceUrl:"https://example.org/another",facts:{Power:"400 kW"}});
  addSourceResearch(report,{...supply,address:"Other unit",facts:{Power:"800 kW"}});
  markResearchConflicts(report);
  assert.deepEqual(power.filter(row=>row.basis==="disputed").map(row=>row.value),["600 kW / 400 kW · verify the reading for these premises."]);
});

test("a single property build isolates project sources, findings and photos, then retires an outdated verification after correction",async t=>{
  const old=process.env.ACQUISITION_ASANA_PROJECT_REVIEW;
  process.env.ACQUISITION_ASANA_PROJECT_REVIEW=JSON.stringify({workspaceId:"10",projectId:"11",reviewers:["test"]});
  t.after(()=>{if(old===undefined) delete process.env.ACQUISITION_ASANA_PROJECT_REVIEW;else process.env.ACQUISITION_ASANA_PROJECT_REVIEW=old;});
  const sql=await memorySql(t);
  for(const file of readdirSync("db/migrations").filter(f=>/^0(?:4\d|5[0-3])_/.test(f)).sort()) await sql.exec(readFileSync("db/migrations/"+file,"utf8"));
  const first={sourceSystem:"asana",sourceKey:"101",revision:"r1",recordKind:"lead",visibility:"workspace",sourceUrl:"https://app.asana.com/1/10/project/11/task/101",
    observedAt:"2030-01-01T00:00:00Z",market:"Example",siteName:"Example yard A",facts:{"Power":"Proposed 1 MW","Flyer / Links":"See the project brochure in the task"}};
  const peer={...first,sourceSystem:"sheets",sourceKey:"202",sourceUrl:"https://example.org/workbook",siteName:"Example yard B",facts:{"Access":"Independent back gate","Flyer / Links":"https://example.org/attached.pdf"}};
  const {sites:[siteId]}=await importAcquisitionRecords(sql,"fixture","first",{records:[first]});
  const {sites:[peerId]}=await importAcquisitionRecords(sql,"fixture","peer",{records:[peer]});
  const finding:VerificationFinding={state:"verified",asOf:"2030-01-02",note:"Measured synthetic supply",source:"Dated site report",
    sourceUrl:"https://example.org/inspection",method:"site-inspection",nextSource:null};
  for(const [audience,note] of [["private","Internal verification"],["10/11","Project verification"]]) {
    await sql.query(`INSERT INTO acq_property_verifications(site_id,audience,site_version,intended_use,criterion,revision,payload,recorded_by)
      VALUES ($1,$2,1,'charging','power',1,$3::jsonb,'fixture')`,[siteId,audience,JSON.stringify({...finding,note})]);
    await sql.query(`INSERT INTO acq_property_photos(id,site_id,site_version,source_system,source_key,source_revision,scope_key,category,caption,attribution,recorded_by,width,height,image_bytes)
      VALUES (gen_random_uuid(),$1,1,'asana','101','r1',$2,'Power',$3,'Dated photo','fixture',1,1,decode('FF','hex'))`,[siteId,audience==="private"?null:audience,note+" photo"]);
  }
  const run = await buildPropertyResearch(sql,[siteId,peerId],null,null) as PropertyResearchResult & {projectPackets: Record<string,PropertyResearchResult>};
  const all=JSON.stringify(run.categories), scoped=JSON.stringify(run.projectPackets[siteId].categories);
  assert.ok(all.includes("Independent back gate") && all.includes("Internal verification") && all.includes("Project verification"));
  const image=run.projectPackets[siteId].categories.find(group=>group.key==="imagery")?.findings[0];
  assert.equal(image?.date,null);
  assert.ok(scoped.includes("Project verification") && scoped.includes("Project verification photo"));
  assert.ok(!scoped.includes("Independent back gate") && !scoped.includes("Internal verification"));
  assert.ok(!run.projectPackets[peerId]);
  const projectDocument=run.projectPackets[siteId].sourceDocuments?.[0];
  assert.equal(projectDocument?.documentHref,null);
  assert.equal(projectDocument?.text,"See the project brochure in the task");
  assert.equal(projectDocument?.sourceHref,first.sourceUrl);
  assert.deepEqual(run.projectPackets[siteId].sourceDocuments?.length,1);
  assert.equal(run.sourceDocuments?.find(x=>x.documentHref)?.documentHref,"https://example.org/attached.pdf");
  assert.ok(!all.includes("attached.pdf") && !scoped.includes("brochure"));
  await importAcquisitionRecords(sql,"fixture","changed",{records:[{...first,revision:"r2",observedAt:"2030-01-05T00:00:00Z",address:"Different unit, Test Town",facts:{Power:"TBC"}}]});
  const revised = await buildPropertyResearch(sql,[siteId],null,null);
  assert.ok(!JSON.stringify(revised).includes("verification"));
  assert.equal(revised.categories.find(g=>g.key==="power")?.findings[0].basis,"open");
});
test("an unlinked or unpriced charging record cannot produce synthetic economics",()=>{
  assert.equal(linkedChargingResearch(null),null);
  assert.equal(linkedChargingResearch({deal_id:"FIXTURE"} as DealProps),null);
});

test("linked charging reuses the depicted priced footprint and carries its rights and stale-model limits",()=>{
  function caseWith(hypothetical:boolean,stale=false):DealProps {
    const layout={stalls:6,mixId:"fixture-layout",condition:"Shared aisle permission pending",
      groundFit:{status:"conditional",low:2,high:6,checks:[]},rights:{pending:4},
      ledger:{terms:"purchase",hypothetical},base:{perCharge:15},downside:{perCharge:18}};
    return {deal_id:"PIPE-PHX-9999",city:"PHX",chargingSpace:{count:2,value:"2 supported",basis:"Drawn case",layouts:[layout]},
      charging:{stale,preliminary:{layouts:[layout]},utility:{key:"0",mix:layout.mixId,stalls:6,terms:"purchase",groundBasis:"conditional",
      price:15,assumed:hypothetical,drawn:!hypothetical,basis:"Documented model inputs"},result:{}}} as unknown as DealProps;
  }
  const permitted=linkedChargingResearch(caseWith(false))!;
  assert.equal(permitted.stalls,6);assert.equal(permitted.costPerCharge,15);
  assert.match(permitted.basis,/conditional/i);assert.match(permitted.basis,/rights pending|permission pending/i);
  assert.equal(linkedChargingResearch(caseWith(true))?.costPerCharge,null);
  assert.equal(linkedChargingResearch(caseWith(true))?.stalls,2);
  assert.equal(linkedChargingResearch(caseWith(false,true))?.costPerCharge,null);
  assert.equal(canReadLinkedCharging(false,"reviewer"),false);
  assert.equal(canReadLinkedCharging(true,"unauthorized"),false);
  assert.equal(canReadLinkedCharging(true,"reviewer"),true);
});


test("MW-labelled tracker columns preserve the actual electrical units and offered suite",()=>{
  const source:AcquisitionSource={sourceSystem:"sheets",sourceKey:"example",revision:"r1",siteVersion:1,sourceUrl:"https://example.org/yard",
    observedAt:"2030-02-01T00:00:00Z",sourceUpdatedAt:null,market:"Example",siteName:"Industrial premises",address:"800 Sample Court",
    sourceText:"",uses:[],facts:{Suite:"W","Phase 1 Power (MW)":"625A"},recordKind:"lead",isCurrent:true,actor:"fixture"};
  function reported(value:string) {
    const report=emptyPropertyResearch();
    addSourceResearch(report,{...source,facts:{Suite:"W","Phase 1 Power (MW)":value}});
    return report.categories[3].findings;
  }
  const [current,question]=reported("625A");
  assert.equal(current.basis,"reported");
  assert.match(current.label,/amperage/);
  assert.doesNotMatch(current.label,/MW/);
  assert.match(current.source,/Phase 1 Power \(MW\)/);
  assert.equal(current.value,"625A");
  assert.equal(current.premises,"800 Sample Court · Suite W");
  assert.equal(question.basis,"open");
  assert.match(question.value,/voltage, phase, demand/);
  assert.equal(reported("625 amps @ 240 V")[0].label,"Phase 1 Power · source-reported amperage and voltage");
  assert.match(reported("12 kV")[0].label,/voltage/);
  assert.match(reported("500 kVA")[0].label,/apparent power/);
  assert.deepEqual(reported("150 kW").map(x=>x.value),["150 kW"]);
  assert.equal(reported("150 kW")[0].basis,"reported");
  assert.equal(reported("Possible 2 MW")[0].basis,"open");
  const report=emptyPropertyResearch();
  addSourceResearch(report,source);
  addSourceResearch(report,{...source,sourceUrl:"https://example.org/offer2",facts:{"Phase 1 Power (MW)":"350 amps"},sourceText:"Offer includes Suite E."});
  markResearchConflicts(report);
  assert.ok(!report.categories[3].findings.some(row=>row.basis==="disputed"));
  assert.ok(report.categories[3].findings.some(row=>row.premises==="800 Sample Court · Suite E"));
  addSourceResearch(report,{...source,sourceUrl:"https://example.org/offer3",facts:{Suite:"W","Phase 1 Power (MW)":"400amps"}});
  markResearchConflicts(report);
  assert.deepEqual(report.categories[3].findings.filter(row=>row.basis==="disputed").map(row=>row.premises),["800 Sample Court · Suite W"]);
});

test("a linked parcel preserves both source references and flags differences against the offered premises",()=>{
  function project(apn:string,county:string) {
    const report=emptyPropertyResearch();
    report.categories[0].findings.push({label:"Candidate county parcel",value:"EX-410 · Sample County",kind:"county-parcel-candidate",
      parcelRef:{apn:"EX-410",county:"Sample County"},premises:"Mock premises · Unit 2",source:"Cached county parcel layer",
      date:"2030-01-01",href:null,basis:"mapped"});
    addLinkedResearch(report,{distributedSiteId:"FIXTURE",outline:{apn,county,path:"M0 0 L1 1 Z",snapshotAt:"2030-01-01"},
      parcel:[],power:[],powerNext:"",powerConflict:false,photosChecked:"",photos:{photos:[],listingCount:null,diligenceCount:null,status:"",frontageUrl:""}},
      "Mock building");
    return report.categories[0].findings;
  }
  assert.equal(project("EX410","Sample").filter(row=>row.basis==="disputed").length,0);
  const different=project("EX-440","Sample County");
  assert.ok(different.some(row=>row.kind==="county-parcel-candidate"));
  assert.ok(different.some(row=>row.label==="Matched parcel outline"));
  const dispute=different.find(row=>row.basis==="disputed")!;
  assert.equal(dispute.premises,"Mock premises · Unit 2");
  assert.match(dispute.value,/EX-410/);
  assert.match(dispute.value,/EX-440/);
});

test("reviewed email repeats preserve a measurement, a corrected offer requires a newer measurement",async t=>{
  const sql=await memorySql(t);
  for(const file of readdirSync("db/migrations").filter(f=>/^0(?:4\d|5[0-3])_/.test(f)).sort()) await sql.exec(readFileSync("db/migrations/"+file,"utf8"));
  async function email(key:string,suite:string) {
    const row={sourceSystem:"gmail",sourceKey:key,revision:"r1",sourceUrl:"https://example.org/offers/"+key,siteName:"Example plant",
      market:"Sample",address:"800 Mock Court",sourceText:"Offered Suite "+suite,facts:{Power:"Proposed service"},observedAt:"2030-01-01T00:00:00Z"};
    return (await importAcquisitionRecords(sql,"fixture",key,{records:[row]})).sites[0];
  }
  const primary=await email("original","A"),repeat=await email("repeat","A"),correction=await email("correction","B");
  async function verify(revision:number,day:string) {
    const finding:VerificationFinding={state:"verified",asOf:day,note:"Reading "+revision,source:"Synthetic service measurement",
      sourceUrl:"https://example.org/meter",method:"site-inspection",nextSource:null};
    await sql.query(`INSERT INTO acq_property_verifications(site_id,audience,site_version,intended_use,criterion,revision,payload,recorded_by,recorded_at)
      VALUES ($1,'private',1,'charging','power',$2,$3::jsonb,'fixture',$4)`,[primary,revision,JSON.stringify(finding),day]);
  }
  async function link(kind:string,id:string,prior:string,priorKey:string,day:string) {
    await sql.query(`INSERT INTO acq_survey_reviews(primary_id,incoming_id,predecessor_id,primary_key,primary_revision,incoming_key,incoming_revision,
      predecessor_key,predecessor_revision,incoming_version,kind,changes,actor,reason,recorded_at)
      VALUES($1,$2,$3,'original','r1',$4,'r1',$5,'r1',1,$4,'[]','fixture','Synthetic reviewed offer',$6)`,[primary,id,prior,kind,priorKey,day]);
  }
  async function verification() {
    return (await buildPropertyResearch(sql,[primary],null,null)).categories[3].findings.filter(row=>row.basis==="verified");
  }
  await verify(1,"2030-01-01");
  await sql.query(`INSERT INTO acq_property_photos(id,site_id,site_version,source_system,source_key,source_revision,category,caption,
    attribution,recorded_by,width,height,image_bytes,recorded_at)
    VALUES(gen_random_uuid(),$1,1,'gmail','original','r1','Power','Original meter','Field team','fixture',1,1,decode('FF','hex'),'2030-01-01')`,[primary]);
  await link("repeat",repeat,primary,"original","2030-01-02");
  assert.deepEqual((await verification()).map(row=>row.value),["Reading 1"]);
  assert.equal((await buildPropertyResearch(sql,[primary],null,null)).categories[1].findings[0]?.value,"Original meter");
  await link("correction",correction,repeat,"repeat","2030-01-03");
  assert.equal((await verification()).length,0);
  assert.equal((await buildPropertyResearch(sql,[primary],null,null)).categories[1].findings.length,0);
  await verify(2,"2030-01-04");
  const [fresh]=await verification();
  assert.equal(fresh.value,"Reading 2");
  assert.equal(fresh.premises,"800 Mock Court · Suite B");
});

test("comparison assigns terms and monetary units to the current offered premises",()=>{
  const observation:AcquisitionSource={sourceSystem:"sheets",sourceKey:"sample",siteVersion:1,actor:"fixture",revision:"current",
    sourceUrl:"https://example.test/terms",siteName:"Sample yard offer",address:"Example Yard",recordKind:"lead",
    observedAt:"2030-01-02",sourceUpdatedAt:null,market:"Example",isCurrent:true,sourceText:"",uses:["Parking"],
    facts:{Suite:"East","Lease term":"Seasonal",Currency:"USD","Monthly rent":"0"}};
  const offer=referralOffer("sample",[observation,{...observation,isCurrent:false,facts:{"Lease term":"Obsolete"}}])!;
  assert.deepEqual(offer.premises,["Example Yard · Suite East"]);
  assert.deepEqual(offer.terms,[{label:"Lease term",value:"Seasonal",currency:null,date:"2030-01-02",source:"Regional tracker",href:observation.sourceUrl}]);
  const rent=referralOffer("sample",[{...observation,facts:{"Quoted rent":"Quoted per stall/month",Currency:"USD"}}])!;
  assert.equal(rent.terms[0].currency,"USD");
  assert.equal(offer.charging,undefined);
});
