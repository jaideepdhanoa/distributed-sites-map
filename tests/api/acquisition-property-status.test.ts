import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { acquisitionPropertyStatus } from "../../lib/acquisition/propertyStatus";
import { memorySql } from "../helpers/sql";
import { importStatus } from "../../lib/api/handlers/acquisition/workspace";

test("property status reports only aggregate counts across migration, queues and historical lookups", async t => {
  const sql = await memorySql(t);
  const migrate = (name: string) => sql.exec(readFileSync("db/migrations/" + name, "utf8"));
  await migrate("040_acquisition_workspace.sql");
  await migrate("047_acquisition_property_links.sql");
  assert.deepEqual(await acquisitionPropertyStatus(sql, false), { ready: false, automatic: false });
  await migrate("048_acquisition_location.sql");
  const initial = await acquisitionPropertyStatus(sql, false);
  assert.deepEqual(initial, { ready:true, automatic:false, backlog:0, due:0, retrying:0,
    matchedAddressRevisions:0, unmatchedAddressRevisions:0, lastLookupAt:null, places:0, latestRecordedLinks:0 });

  const id = randomUUID(), other = randomUUID();
  await sql.query("INSERT INTO acq_sites(id,identity_key) VALUES ($1,'first'),($2,'second')", [id,other]);
  await sql.query("INSERT INTO acq_location_jobs(site_id,attempts,approved_address_hash) VALUES ($1,1,$3),($2,0,NULL)", [id,other,"a".repeat(64)]);
  await sql.query(`INSERT INTO acq_location_lookups(site_id,address_hash,state,latitude,longitude)
    VALUES ($1,'first','matched',0,0),($1,'second','ambiguous',NULL,NULL)`, [id]);
  await sql.query(`INSERT INTO acq_property_links
    (acquisition_site_id,revision,action,place_id,distributed_site_id,distributed_version,
     identity_digest,referral_digest,acquisition_version,actor,reason) VALUES
    ($1,1,'link',$1,'example',1,'example','example',1,'tester','example'),
    ($1,2,'unlink',$1,'example',1,'example','example',1,'tester','example'),
    ($2,1,'link',$2,'sample',1,'sample','sample',1,'tester','sample')`, [id,other]);
  const manual = await acquisitionPropertyStatus(sql, false);
  assert.ok("lastLookupAt" in manual && manual.lastLookupAt);
  assert.deepEqual({...manual,lastLookupAt:null}, {...initial, backlog:2, due:1, retrying:1,
    matchedAddressRevisions:1, unmatchedAddressRevisions:1, places:2, latestRecordedLinks:1});
  const automatic = await acquisitionPropertyStatus(sql, true);
  assert.deepEqual(automatic, {...manual, automatic:true, due:2});
});

test("scoped intake tokens cannot read the optional operator statistics", async t => {
  const token = randomUUID();
  const old = process.env.ACQUISITION_QUEUE_TOKEN_SHA256;
  process.env.ACQUISITION_QUEUE_TOKEN_SHA256 = createHash("sha256").update(token).digest("hex");
  t.after(() => { if (old === undefined) delete process.env.ACQUISITION_QUEUE_TOKEN_SHA256; else process.env.ACQUISITION_QUEUE_TOKEN_SHA256 = old; });
  for (const credentials of [{}, { Authorization:"Bearer " + token }]) {
    const response = await importStatus(new Request("http://localhost/api/acquisition/import?propertyStatus=1",
      {headers: new Headers(credentials as Record<string,string>)}));
    assert.equal(response.status,403);
  }
});
