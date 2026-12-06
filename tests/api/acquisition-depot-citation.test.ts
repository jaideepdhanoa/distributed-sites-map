import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { memorySql } from "../helpers/sql";
import { migrate } from "../../lib/actions/migrate";
import { importAcquisitionRecords } from "../../lib/acquisition/serverStore";
import { buildPropertyResearch } from "../../lib/acquisition/propertyResearchEngine";
import { verificationCommand } from "../../lib/acquisition/verification";
import { readVerifications, saveVerification } from "../../lib/acquisition/verificationStore";

const siteId = "ba59d085-71ce-4370-905c-84aa53376522";
const example = { documentId: randomUUID(), resultId: randomUUID(), page: 1, region: 0,
  outcome: "conditional", condition: "Operator releases the aisle." };
const finding = { state:"reported", asOf:"2030-02-01", note:"Synthetic protected drawing observation.",
  source:"Synthetic plan", sourceUrl:null, method:null, nextSource:"Operator inspection" };
const command = { siteId, siteVersion:1, use:"charging", criterion:"access", expectedRevision:0 };

test("page checks require a usable area, units for measured results and a validation step for conditional results", () => {
  const accepts = (citation: object, fields={}) => verificationCommand.safeParse({
    ...command, finding:{...finding,...fields,depotCitation:citation},
  }).success;
  assert.ok(accepts(example));
  assert.equal(accepts({...example, page:0}),false);
  assert.equal(accepts({...example, region:-1}),false);
  assert.equal(accepts({...example, region:null}),false);
  assert.equal(accepts({...example, box:[0,0,0.4,1]}),false);
  assert.equal(accepts({...example, region:null,box:[0,0,0,1]}),false);
  assert.ok(accepts({...example,region:null,box:[0.2,0.2,0.8,1]}));
  assert.equal(accepts({...example, condition:" "}),false);
  assert.equal(accepts({...example,outcome:"measured"}),false);
  assert.ok(accepts({...example,outcome:"measured",measurement:{value:0,unit:"ft"}}));
  assert.equal(accepts({...example,outcome:"unresolved",measurement:{value:0,unit:"ft"}}),false);
  assert.equal(accepts(example,{state:"verified",method:"site-inspection",nextSource:null}),false);
});

test("citation saves, history and idempotent replay use the current page, offer and source grant", async t => {
  const sql = await memorySql(t);
  await migrate(sql);
  const scope = {workspaceId:"101",projectId:"102"};
  const record = {sourceSystem:"asana",sourceKey:"201",revision:"A",recordKind:"lead",visibility:"workspace",
    sourceUrl:"https://app.asana.com/1/101/project/102/task/201",observedAt:"2030-01-01T12:00:00Z",
    market:"Synthetic",siteName:"Example depot",facts:{Flyer:"https://example.test/brochure.pdf"}};
  const {sites:[id]} = await importAcquisitionRecords(sql,"fixture","seed-citation",{records:[record]});
  const {rows:[doc]} = await sql.query<{id:string}>("SELECT id FROM acq_depot_documents WHERE site_id=$1",[id]);
  const resultId = randomUUID();
  const page = {page:1,width:400,height:300,source:"digital",match:"matched",hasImage:true,
    regions:[{kind:"text",text:"Synthetic entrance",box:[0.1,0.1,0.9,0.5]}]};
  await sql.query(`INSERT INTO acq_depot_document_results(id,document_id,result_hash,input_hash,pages)
    VALUES($1,$2,$3,$3,$4::jsonb)`,[resultId,doc.id,"3".repeat(64),JSON.stringify([page,{...page,page:2,match:"ambiguous"}])]);
  await sql.query("INSERT INTO acq_depot_document_images(result_id,page,jpeg) VALUES($1,1,$2)",[resultId,Buffer.from([255,216,255,217])]);
  await sql.query(`UPDATE acq_depot_documents SET registered=true,status='extracted',active_result=$1,rights_basis='Synthetic review grant',
    allow_page_images=true,allow_project=true,due_at=now()+interval '1 day' WHERE id=$2`,[resultId,doc.id]);
  const cite = {...example,documentId:doc.id,resultId};
  const create = (citation:object,revision=0) => verificationCommand.parse({
    ...command, siteId:id, expectedRevision:revision, finding:{...finding,depotCitation:citation},
  });
  for (const invalid of [{...cite,resultId:randomUUID()},{...cite,documentId:randomUUID()},{...cite,page:2},
    {...cite,page:3},{...cite,region:1}])
    await assert.rejects(saveVerification(sql,"operator",randomUUID(),create(invalid),scope),/cited document or page/);
  const saved=await saveVerification(sql,"operator","first",create(cite),scope);
  assert.equal(saved.revision,1);
  assert.ok((await saveVerification(sql,"operator","first",create(cite),scope)).replayed);
  const cached = await buildPropertyResearch(sql,[id],null,null);
  assert.ok(!JSON.stringify(cached).includes(finding.note));
  const area={...cite,region:null,box:[0,0.1,0.5,0.7]};
  await saveVerification(sql,"operator","area",create(area,1),scope);
  const read = (history:boolean,project:boolean) =>
    readVerifications(sql,id,"charging",history?"access":null,null,project?scope:null);
  assert.deepEqual((await read(false,true)).rows[0].finding.depotCitation?.box,area.box);
  await sql.query("UPDATE acq_depot_documents SET allow_page_images=false WHERE id=$1",[doc.id]);
  let history=await read(true,true);
  assert.deepEqual(history.rows.map(row=>row.withheld),[true,false]);
  assert.equal(history.rows[0].finding.depotCitation,undefined);
  assert.equal(history.rows[0].currentSource,false);
  await assert.rejects(saveVerification(sql,"operator","area",create(area,1),scope),/cited document or page/);
  await sql.query("UPDATE acq_depot_documents SET allow_project=false WHERE id=$1",[doc.id]);
  history=await read(true,true);
  assert.ok(history.rows.every(row=>row.withheld));
  assert.ok(!JSON.stringify(history).includes(finding.note));
  assert.ok(!JSON.stringify(history).includes(resultId));
  assert.ok(!(await read(true,false)).rows[1].withheld);
  await assert.rejects(saveVerification(sql,"operator","first",create(cite),scope),/cited document or page/);
  await sql.query("UPDATE acq_depot_documents SET due_at=now()-interval '1 second' WHERE id=$1",[doc.id]);
  assert.ok((await read(true,false)).rows.every(row=>row.withheld));
  await sql.query("UPDATE acq_depot_documents SET status='revoked' WHERE id=$1",[doc.id]);
  const replacement=verificationCommand.parse({...command,siteId:id,expectedRevision:2,finding:{...finding,note:"New site inspection without flyer."}});
  await saveVerification(sql,"operator","replacement",replacement,scope);
  history=await read(true,true);
  assert.equal(history.rows[0].revision,3);
  assert.equal(history.rows[0].withheld,false);
  assert.equal(history.rows[0].finding.note,replacement.finding.note);
  assert.ok(history.rows.slice(1).every(row=>row.withheld));
});
