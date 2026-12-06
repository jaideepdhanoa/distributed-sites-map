import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { memorySql } from "../helpers/sql";
import { importAcquisitionRecords } from "../../lib/acquisition/serverStore";
import { nativeResearchPreview } from "../../lib/acquisition/nativeResearchPreview";
import { propertyResearchInstalled } from "../../lib/acquisition/researchReadiness";
import { projectKey } from "../../lib/acquisition/serverProjectReview";

test("a 053 database serves current, source-authorized images and reports idle until 054 commits",async t=>{
  const db=await memorySql(t);
  const migration=(file:string)=>db.exec(readFileSync("db/migrations/"+file,"utf8"));
  for(const file of readdirSync("db/migrations").filter(f=>/^0(?:4[0-9]|5[0-3])_/.test(f)).sort()) await migration(file);
  const scope={workspaceId:"111",projectId:"222"};
  const source={sourceSystem:"asana",sourceKey:"333",revision:"one",sourceUrl:"https://app.asana.com/1/111/project/222/task/333",
    recordKind:"lead",visibility:"workspace",siteName:"Example school yard",market:"Example region",uses:["Service center"],
    facts:{},observedAt:"2030-01-01T00:00:00Z"};
  const site=(await importAcquisitionRecords(db,"fixture","new-site",{records:[source]})).sites[0];
  const image=(caption:string,audience:string|null)=>db.query(`INSERT INTO acq_property_photos
    (id,site_id,site_version,source_system,source_key,source_revision,scope_key,category,caption,attribution,
    recorded_by,width,height,image_bytes) VALUES($1,$2,1,'asana','333','one',$3,'Other',$4,'Fixture credit',
    'fixture',1,1,decode('00','hex'))`,[randomUUID(),site,audience,caption]);
  await image("Permitted image",projectKey(scope));
  await image("Original-only image",null);
  assert.equal(await propertyResearchInstalled(db),false);
  const mine=await nativeResearchPreview(db,site,scope);
  assert.equal(mine.status,"pending");
  assert.equal(mine.checkedAt,null);
  assert.equal(mine.schemaReady,false);
  assert.equal(mine.categories.find(c=>c.key==="imagery")?.findings.length,1);
  assert.match(JSON.stringify(mine),/Permitted image/);
  assert.doesNotMatch(JSON.stringify(mine),/Original-only/);
  const full=await nativeResearchPreview(db,site,null);
  assert.equal(full.categories.find(c=>c.key==="imagery")?.findings.length,2);
  await assert.rejects(nativeResearchPreview(db,site,{workspaceId:"111",projectId:"999"}),/not found/);
  await importAcquisitionRecords(db,"fixture","corrected",{records:[{...source,revision:"two",address:"Different premises",
    observedAt:"2030-01-02T00:00:00Z"}]});
  for (const grant of [null,scope]) assert.equal((await nativeResearchPreview(db,site,grant)).categories.find(c=>c.key==="imagery")?.findings.length,0);
  assert.equal(await propertyResearchInstalled(db),false);
  await migration("054_acquisition_property_research.sql");
  assert.equal(await propertyResearchInstalled(db),true);
});

test("scheduled work idles before the snapshot or write guard, while manual catch-up explicitly stops on a missing migration",()=>{
  const cron=readFileSync("lib/api/handlers/cron/property-research.ts","utf8");
  const probe=cron.indexOf('if (!await withSql(propertyResearchInstalled)) return jsonOk({state:"migration-pending"})');
  assert.ok(probe>0 && probe<cron.indexOf("assertEventsWritable();") && probe<cron.indexOf("await loadPropertyLinkCatalog()"));
  const workflow=readFileSync(".github/workflows/property-research-catchup.yml","utf8");
  assert.match(workflow,/result\.get\("state"\) == "migration-pending":\s+raise SystemExit/);
  assert.ok(workflow.indexOf('result.get("state") != "active"')<workflow.indexOf('result["pending"] == 0'));
});
