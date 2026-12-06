import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { memorySql } from "../helpers/sql";
import { acquisitionPropertyStatus } from "../../lib/acquisition/propertyStatus";
import { emptyPropertyResearch } from "../../lib/acquisition/propertyResearch";
import { runPropertyResearchJobs } from "../../lib/acquisition/propertyResearchStore";
import { importAcquisitionRecords } from "../../lib/acquisition/serverStore";
import { reviewIdentity } from "../../lib/acquisition/identityReview";

test("operator coverage counts complete active physical reports once per kind of evidence", async t => {
  const db = await memorySql(t);
  for (const file of readdirSync("db/migrations").filter(f => /^0(?:4[0-9]|5[0-4])_/.test(f)).sort()) {
    await db.exec(readFileSync("db/migrations/" + file, "utf8"));
  }
  const ingest = async (key: string, kind: "lead" | "example") => {
    const record = { sourceSystem:"sheets", sourceKey:key, revision:"first", sourceUrl:"https://example.test/referral", visibility:"restricted",
      recordKind:kind, siteName:"Example premises " + key, uses:["Service center"], market:"Example market",
      address:"10 Example Street", observedAt:"2030-01-01T00:00:00Z" };
    return (await importAcquisitionRecords(db,"test",randomUUID(),{records:[record]})).sites[0];
  };
  const a = await ingest("alpha","lead");
  const b = await ingest("beta","lead");
  await ingest("unknown","lead");
  await ingest("training","example");
  const catalog = { targets:new Map(), sites:[], deals:[] };
  const build = async (_sql:typeof db, members:string[]) => {
    const report = emptyPropertyResearch();
    const checked = { value:"private example", label:"a reading", source:"private evidence",
      date:"2030-01-02", href:null, premises:"10 Example Street" };
    if (members.includes(a)) {
      const document = { field:"Flyer / Links", text:"private file", documentHref:null,
        source:"source", sourceHref:null, date:null, revision:"first", premises:"private premises" };
      report.sourceDocuments = [document,document,{...document,documentHref:"https://example.test/private"}];
      report.categories.find(c=>c.key==="power")!.findings.push(
        {...checked,basis:"open"}, {...checked,basis:"open"}, {...checked,basis:"reported"});
      report.categories.find(c=>c.key==="parcel")!.findings.push(
        {...checked,basis:"mapped",kind:"county-parcel-candidate"});
    }
    return report;
  };
  const run = () => runPropertyResearchJobs(db,catalog,40,build);
  assert.equal((await run()).completed,3);
  await reviewIdentity(db,"reviewer",{action:"set",siteId:a,otherId:b,siteVersion:1,otherVersion:1,
    expectedRevision:0,relation:"same_place",reason:"Reviewed premises"});
  assert.equal((await run()).completed,1);
  const coverage = async () => {
    const s = await acquisitionPropertyStatus(db,false);
    assert.ok("research" in s && s.research);
    return s.research.coverage;
  };
  const summary = await coverage();
  assert.equal(summary.completedProperties,2);
  assert.equal(summary.candidateCountyParcels,1);
  assert.deepEqual(summary.sourceDocuments,{properties:1,withDirectDocument:1,withTextReference:1});
  assert.deepEqual(summary.categories.find(c=>c.category==="power"),{
    category:"power",withFindings:1,absent:1,reported:1,mapped:0,verified:0,disputed:0,open:1,
  });
  assert.equal(summary.categories.find(c=>c.category==="imagery")?.absent,2);
  assert.doesNotMatch(JSON.stringify(summary),/private|Example/);
  // If one binding is dirty, the previous result may not speak for the rest of that property.
  await db.query("UPDATE acq_property_research_inputs SET version=version+1 WHERE site_id=$1",[b]);
  const dirty = await coverage();
  assert.equal(dirty.completedProperties,1);
  assert.equal(dirty.candidateCountyParcels,0);
  assert.deepEqual(dirty.sourceDocuments,{properties:0,withDirectDocument:0,withTextReference:0});
  assert.equal(dirty.categories.find(c=>c.category==="power")?.withFindings,0);
});
