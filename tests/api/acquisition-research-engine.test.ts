import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { memorySql } from "../helpers/sql";
import { importAcquisitionRecords } from "../../lib/acquisition/serverStore";
import { buildPropertyResearch, addSourceResearch, markResearchConflicts } from "../../lib/acquisition/propertyResearchEngine";
import { emptyPropertyResearch, type PropertyResearchResult } from "../../lib/acquisition/propertyResearch";
import type { AcquisitionSource } from "../../lib/acquisition/serverTypes";
import { canReadLinkedCharging, linkedChargingResearch } from "../../lib/acquisition/linkedResearch";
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
    observedAt:"2030-01-01T00:00:00Z",market:"Example",siteName:"Example yard A",facts:{"Power":"Proposed 1 MW"}};
  const peer={...first,sourceSystem:"sheets",sourceKey:"202",sourceUrl:"https://example.org/workbook",siteName:"Example yard B",facts:{"Access":"Independent back gate"}};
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
