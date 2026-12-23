import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test, type TestContext } from "node:test";
import { savePropertyLink } from "../../lib/acquisition/propertyLink";
import { buildPropertyLinkCatalog } from "../../lib/acquisition/propertyLinkCatalog";
import { acquisitionOfferHeaders } from "../../lib/acquisition/serverRead";
import { decideAcquisition, importAcquisitionRecords } from "../../lib/acquisition/serverStore";
import { saveTracker, trackerConnections, trackerSnapshot, type TrackerUser } from "../../lib/tracker/store";
import type { SiteFeature } from "../../lib/types";
import { memorySql } from "../helpers/sql";

const reviewer:TrackerUser = {username:"planning",defaultRole:"admin",reviewer:true};
const address = "9001 Example Lane", market = "Phoenix", site = randomUUID();
const source = {sourceSystem:"sheets", sourceKey:"private-key", sourceUrl:"https://example.test/private",
  siteName:"Example unit", market,address,revision:"one",recordKind:"lead",sourceText:"private excerpt",
  observedAt:"2026-05-03T12:00:00.000Z",sourceUpdatedAt:"2026-05-01T12:00:00.000Z",
  facts:{Status:"LOI Pursuit",Comment:"private fact"}};
const entry = {kind:"site",id:site,expected:{},changes:{market,address,stage:"Other",notes:"private note"}};

async function setup(t:TestContext) {
  const sql = await memorySql(t);
  for (const name of ["040_acquisition_workspace","041_acquisition_cases","047_acquisition_property_links","058_acquisition_tracker"]) {
    await sql.exec(await readFile("db/migrations/"+name+".sql","utf8"));
  }
  await saveTracker(sql,reviewer,"start",{patches:[entry]});
  return sql;
}

test("connections require both grants on every read, even for a tracker admin",async t=>{
  const sql = await setup(t);
  for (const user of [{...reviewer,reviewer:false},{...reviewer,defaultRole:"editor" as const},
    {...reviewer,defaultRole:"viewer" as const}]) {
    await assert.rejects(trackerConnections(sql,user),{status:403});
  }
  await sql.exec("UPDATE acq_tracker_settings SET read_only=true");
  assert.deepEqual((await trackerConnections(sql,reviewer)).rows,[{id:site,options:[]}]);
  await sql.query("INSERT INTO acq_tracker_grants(username,role) VALUES($1,'editor')",[reviewer.username]);
  await assert.rejects(trackerConnections(sql,reviewer),{status:403});
  await sql.exec("UPDATE acq_tracker_grants SET role='denied'");
  await assert.rejects(trackerConnections(sql,reviewer),{status:403});
});

test("suggestions are independent from saves, private evidence, unrelated records and planning data",async t=>{
  const sql = await setup(t);
  const unmatched = randomUUID();
  await saveTracker(sql,reviewer,"other",{patches:[{...entry,id:unmatched,changes:{...entry.changes,market:"Miami"}}]});
  await saveTracker(sql,reviewer,"old",{patches:[{...entry,id:randomUUID(),changes:{...entry.changes,archived:true}}]});
  await saveTracker(sql,reviewer,"schedule",{patches:[{id:randomUUID(),kind:"group",expected:{},
    changes:{siteId:site,site:address,market,stage:"Pipeline",enabled:true,"2026-12":3}}]});
  const [id,second] = (await importAcquisitionRecords(sql,"ingest","initial",{records:[
    source,{...source,sourceKey:"other",siteName:"Another use"},
    {...source,sourceKey:"example",recordKind:"example"},{...source,sourceKey:"unknown",recordKind:"unresolved"},
  ]})).sites;
  await decideAcquisition(sql,"review","review",{siteId:id,expectedVersion:1,decision:"hold",
    reason:"private rationale",owner:"private owner",nextStep:"private action"});
  const before = await trackerSnapshot(sql,reviewer);
  const one = await trackerConnections(sql,reviewer);
  assert.equal(one.revision,before.revision);
  assert.equal(one.rows.length,2);
  assert.deepEqual(one.rows.find(row=>row.id===unmatched)?.options,[]);
  const options = one.rows.find(row=>row.id===site)!.options;
  assert.deepEqual(options.map(o=>o.id),[second,id]);
  const option = options[1];
  assert.ok(option.hint);
  assert.deepEqual(option,{id,name:source.siteName,market,address,linked:false,hint:option.hint,sourceStatus:"LOI Pursuit",
    sourceUpdatedAt:source.sourceUpdatedAt,decision:"hold",distributed:null});
  assert.doesNotMatch(JSON.stringify(one),/private/);
  const original = await acquisitionOfferHeaders(sql);
  assert.ok(original.every(header=>!("address" in header || "sourceUpdatedAt" in header)));
  const now = "2026-05-07T12:00:00.000Z";
  await importAcquisitionRecords(sql,"ingest","refresh",{records:[{...source,
    revision:"two",sourceUpdatedAt:now,observedAt:now,facts:{Status:"Contracted"}}]});
  const refreshed = await trackerConnections(sql,reviewer);
  assert.equal(refreshed.revision,one.revision);
  assert.deepEqual(refreshed.rows.find(row=>row.id===site)!.options[1],{...option,sourceStatus:"Contracted",sourceUpdatedAt:now});
  assert.deepEqual(await trackerSnapshot(sql,reviewer),before);
});

test("only a current verified map target can accompany an address match, including after an unlink",async t=>{
  const sql = await setup(t);
  const [id] = (await importAcquisitionRecords(sql,"ingest","initial",{records:[source]})).sites;
  const map = {siteId:"WB-PHX-9001",market:"PHX",name:"Example parcel"};
  const catalog = (street:string)=>buildPropertyLinkCatalog([],[{type:"Feature",
    geometry:{type:"Point",coordinates:[-111.8,33.3]},properties:{site_id:map.siteId,city:map.market,
      name:map.name,address:street,coord_status:"known",apn:"12-345"}} as SiteFeature]);
  const current = catalog(address);
  const review = {siteId:id,siteVersion:1,expectedRevision:0,distributedSiteId:map.siteId,
    distributedVersion:current.targets.get(map.siteId)!.target.version,reason:"Compared the premises",action:"link" as const};
  await savePropertyLink(sql,"review","bind",review,current);
  let loads=0;
  const load = async()=>{loads++;return current};
  const advisory = (await trackerConnections(sql,reviewer,load)).rows[0].options[0];
  assert.deepEqual(advisory.distributed,map);
  assert.equal(advisory.linked,false);
  assert.equal((await trackerConnections(sql,reviewer,async()=>catalog("9002 Other Lane"))).rows[0].options[0].distributed,null);
  assert.equal((await trackerConnections(sql,reviewer,async()=>{throw Error("snapshot offline")})).rows[0].options[0].distributed,null);
  // The same referral is a valid candidate on one row and a stale saved reference on another.
  const stale = randomUUID();
  await saveTracker(sql,reviewer,"stale",{patches:[{...entry,id:stale,changes:{...entry.changes,address:"101 Different Road",referralId:id}}]});
  await saveTracker(sql,reviewer,"linked",{patches:[{...entry,changes:{referralId:id}}]});
  const checked = await trackerConnections(sql,reviewer,load);
  assert.deepEqual(checked.rows.find(row=>row.id===site)?.options,[{...advisory,linked:true}]);
  assert.deepEqual(checked.rows.find(row=>row.id===stale)?.options,[{...advisory,linked:true,hint:null,distributed:null}]);
  assert.equal(loads,2);
  await savePropertyLink(sql,"review","withdraw",{...review,action:"unlink",expectedRevision:1},current);
  const after = await trackerConnections(sql,reviewer,load);
  assert.equal(after.revision,checked.revision);
  assert.ok(after.rows.every(row=>row.options[0].linked && row.options[0].distributed===null));
  assert.equal(loads,2);
});
