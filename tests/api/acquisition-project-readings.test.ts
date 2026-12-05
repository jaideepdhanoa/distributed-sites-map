import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { memorySql } from "../helpers/sql";
import type { DealFeature,SiteProps } from "../../lib/types";
import { importAcquisitionRecords } from "../../lib/acquisition/serverStore";
import { savePropertyLink } from "../../lib/acquisition/propertyLink";
import type { PropertyLinkCatalog } from "../../lib/acquisition/propertyLinkCatalog";
import { readingChoices,readingCommand } from "../../lib/acquisition/projectReadings";
import { canReadProjectReadings,currentProjectPlace,possibleProjectPlace,readProjectReadings,saveProjectReadings } from "../../lib/acquisition/projectReadingStore";

const scope={workspaceId:"101",projectId:"102"};
const address="9001 Example Road",id="SYNTHETIC-PLACE";
const target={siteId:id,name:"Example property",address,market:"Example",version:1,universeId:null,latitude:null,longitude:null};
const evidence={cap_c_amps:200,cap_c_volts:240,cap_c_confidence:"verified",cap_c_as_of:"2026-01-01",cap_c_source:"Panel photo private-source-sentinel",
  cap_a_substation_mi:2,cap_a_source:"private-grid-sentinel",cap_a_as_of:"2026-01-01"};
const deal={properties:{deal_id:id,...evidence}} as DealFeature;
const catalog:PropertyLinkCatalog={targets:new Map([[id,{target,anchor:id,identityDigest:"example-identity"}]]),deals:[deal],sites:[]};

test("project evidence is generated from dated typed observations and controlled wording",()=>{
  const choices=readingChoices(deal.properties,null);
  assert.equal(choices.length,2);
  assert.match(choices[0].observations[0].value,/200 A/);
  assert.match(choices[0].observations[0].basis,/Documented/);
  assert.doesNotMatch(JSON.stringify(choices),/private-|SYNTHETIC-PLACE/);
  assert.equal(readingChoices({...deal.properties,cap_c_as_of:"2026-02-31",cap_a_as_of:"private-date"},null).length,0);
  assert.equal(readingChoices(null,{flood_zone:"Zone private-sentinel",fields:{}} as SiteProps).length,0);
});

test("intentional project sharing requires a current match and exact source grant at read, save and replay",async t=>{
  const sql=await memorySql(t);
  for(const f of ["040_acquisition_workspace","044_acquisition_project_review","047_acquisition_property_links","051_acquisition_project_readings"])
    await sql.exec(readFileSync("db/migrations/"+f+".sql","utf8"));
  const record={sourceSystem:"asana",sourceKey:"201",revision:"first",recordKind:"lead",visibility:"workspace",identityKey:"example",
    sourceUrl:"https://app.asana.com/1/101/project/102/task/201",observedAt:"2026-01-04T10:00:00Z",market:"Example",siteName:"Synthetic referral",address};
  const {sites:[siteId]}=await importAcquisitionRecords(sql,"fixture","seed",{records:[record]});
  const view=(editor:boolean,cat=catalog)=>readProjectReadings(sql,siteId,scope,editor,cat);
  const link={siteId,siteVersion:1,expectedRevision:0,reason:"Fixture source agreement",action:"link" as const,distributedSiteId:id,distributedVersion:1};
  assert.equal((await view(true)).editor,undefined);
  const {placeId}=await savePropertyLink(sql,"reviewer","link",link,catalog);
  const group=(cat=catalog)=>currentProjectPlace(sql,placeId,scope,cat);
  assert.equal(await possibleProjectPlace(sql,siteId,true,scope),null);
  assert.equal(await group(),null);
  const before=await view(true);
  assert.equal(before.editor?.choices.length,2);
  assert.deepEqual(await view(false),{published:[],sharedAt:null});
  const {category,digest}=before.editor!.choices[0];
  const cmd={siteId,siteVersion:1,expectedRevision:0,linkRevision:1,selections:[{category,digest}]};
  assert(readingCommand.safeParse(cmd).success);
  assert(!readingCommand.safeParse({...cmd,selections:[{category,digest,note:"private-sentinel"}]}).success);
  await assert.rejects(saveProjectReadings(sql,"reviewer","tamper",{...cmd,selections:[{category,digest:"a".repeat(64)}]},scope,catalog),/changed/);
  await saveProjectReadings(sql,"reviewer","share",cmd,scope,catalog);
  assert.equal((await saveProjectReadings(sql,"reviewer","share",cmd,scope,catalog)).replayed,true);
  const otherScope={workspaceId:scope.workspaceId,projectId:"103"};
  for(const [number,project] of [["202",scope],["203",otherScope]] as const) {
    const other={...record,sourceKey:number,identityKey:number,siteName:"Unrelated referral "+number,
      sourceUrl:"https://app.asana.com/1/"+project.workspaceId+"/project/"+project.projectId+"/task/"+number};
    const {sites:[otherId]}=await importAcquisitionRecords(sql,"fixture","seed-"+number,{records:[other]});
    await savePropertyLink(sql,"reviewer","link-"+number,{...link,siteId:otherId},catalog);
    if(project===otherScope) await saveProjectReadings(sql,"reviewer","share-"+number,{...cmd,siteId:otherId},project,catalog);
    assert.equal(await possibleProjectPlace(sql,otherId,true,scope),null);
    assert.equal(await currentProjectPlace(sql,placeId,scope,catalog,otherId),null);
  }
  assert.equal(await possibleProjectPlace(sql,siteId,true,scope),placeId);
  assert.equal(await possibleProjectPlace(sql,placeId,false,scope),placeId);
  assert.deepEqual(await group(),{id:placeId,referrals:[{siteId,name:record.siteName,market:record.market}]});
  const shared=await view(false);
  assert.deepEqual(shared.published.map(r=>r.category),["service"]);
  assert(shared.sharedAt);
  assert.doesNotMatch(JSON.stringify(shared),/digest|private-|SYNTHETIC-PLACE|projectId|reviewer/);
  const changed={...catalog,deals:[{...deal,properties:{...deal.properties,cap_c_source:"Another panel photo"}}]};
  assert.deepEqual((await view(false,changed)).published,[]);
  assert.equal(await group(changed),null);
  assert.equal((await view(true,changed)).editor?.hasRelease,true);
  await assert.rejects(saveProjectReadings(sql,"reviewer","share",cmd,scope,changed),/changed/);
  await saveProjectReadings(sql,"reviewer","withdraw",{...cmd,expectedRevision:1,selections:[]},scope,changed);
  assert.deepEqual((await view(false)).published,[]);
  assert.equal(await group(),null);
  await saveProjectReadings(sql,"reviewer","reshare",{...cmd,expectedRevision:2},scope,catalog);
  await savePropertyLink(sql,"reviewer","unlink",{...link,action:"unlink",expectedRevision:1},catalog);
  assert.deepEqual((await view(false)).published,[]);
  await savePropertyLink(sql,"reviewer","link-again",{...link,expectedRevision:2},catalog);
  assert.deepEqual((await view(false)).published,[]);
  assert.equal(await group(),null);
  await assert.rejects(saveProjectReadings(sql,"reviewer","share",cmd,scope,catalog),/changed/);
  await assert.rejects(canReadProjectReadings(sql,siteId,{...scope,projectId:"999"},false),/not found/);
  await importAcquisitionRecords(sql,"fixture","change",{records:[{...record,revision:"updated",observedAt:"2026-01-06T12:00:00Z",sourceUrl:"https://example.test/private"}]});
  assert.equal(await group(),null);
  await assert.rejects(view(false),/not found/);
  await assert.rejects(saveProjectReadings(sql,"reviewer","share",cmd,scope,catalog),/not found/);
});
