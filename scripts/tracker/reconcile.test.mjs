import assert from "node:assert/strict";
import test from "node:test";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {compare, buildBatch, decisions, controls} from "./reconcile.mjs";
import {readTemplate} from "./literals.mjs";

const field = "2027-04";
const site = {address:"Example lot",market:"Other",stage:"Contracted",chargingQty:5};
const group = {market:"Other",site:"Mock phase",stage:"Operating",enabled:true,months:{[field]:4}};
const seed = `
  const samples = [{address:"Example lot", market:"Other",stage:"Contracted",chargingQty:5,}];
  const OUTLOOK_MONTHS = ["2027-04"];
  const OUTLOOK_COMMENTS = {"Mock phase":"Quoted, { phase: value }",};
  const OUTLOOK_SEED = [${JSON.stringify(group)}];
  const NEED_DEFAULTS = {"Other":{"charging":[6]}};
`;
const original = (text = seed) => ({type:"html",bytes:Buffer.from(text)});
const capture = (storage={},memory={}) => ({type:"capture",bytes:Buffer.from(JSON.stringify({
  format:"tracker-capture-1",storage,memory,drafts:[{section:"needEditor",value:"7"}]
}))});
function approve(review) {
  const d = decisions(review);
  d.reviewer = "Test reviewer";
  d.reviewedAt = "2027-04-01T00:00:00+00:00";
  d.notes = "Synthetic dry run";
  for (const c of d.choices) {
    c.use = c.sources[0];
    c.reason = "Verified against the fixture";
  }
  return d;
}

test("the capture helper copies only the expected keys, a live value and an uncommitted edit", async () => {
  const reads = [];
  let body;
  const storage = {siteAcqTracker_v8:"[]",siteAcqTracker_v8_ver:"",siteAcqOutlook_v2:"[bad"};
  const live = [site];
  const draft = {type:"number", id:"", value:"20",dataset:{month:field},closest:()=>null};
  const document = {
    getElementById:id=>({querySelectorAll:()=>id==="needEditor"?[draft]:[]}),
    createElement:()=>({click(){}})
  };
  // Only the repository's own helper is executed. Input HTML always uses the literal parser.
  runInNewContext(readFileSync(new URL("capture.js",import.meta.url),"utf8"),{
    localStorage:{getItem:k=>{reads.push(k); return storage[k]??null;}},
    document, Blob, URL:{createObjectURL:v=>{body=v; return "blob:test";}},setTimeout(){},
    sites:live, needs:{},outlookRows:[group], editingId:null, useMemory:false
  });
  assert.deepEqual(reads,["siteAcqTracker_v8","siteAcqTracker_v8_ver","siteAcqNeeds_v2","siteAcqOutlook_v2"]);
  const c = JSON.parse(await body.text());
  assert.deepEqual(c.storage,{...storage,siteAcqNeeds_v2:null});
  assert.deepEqual(c.memory.sites,[site]);
  assert.equal(c.drafts[0].value,"20");
  assert.equal(c.drafts[0].month,field);
});

test("literal reader keeps escaped strings, rejects executable expressions and ambiguous input",()=>{
  assert.equal(readTemplate(seed).outlook[0].comments,"Quoted, { phase: value }");
  assert.throws(()=>readTemplate(seed.replace("chargingQty:5","chargingQty:danger()")));
  assert.throws(()=>readTemplate(seed+"\nconst samples = [];"));
  assert.throws(()=>readTemplate(seed.replace("chargingQty:5","__proto__:false")));
  assert.throws(()=>readTemplate(seed.replace("[6]","[6,7]")));
});

test("seed dry run is deterministic, preserves monthly values and does not create a link",()=>{
  const review=compare([original()]);
  const a=buildBatch(review);
  assert.deepEqual(a,buildBatch(compare([original()])));
  assert.equal(a.importHash,createHash("sha256").update(JSON.stringify(a.patches)).digest("hex"));
  assert.equal(a.patches[1].changes.siteId,"");
  assert.equal(a.patches[1].changes.comments,"Quoted, { phase: value }");
  assert.equal(a.patches[2].id,"need:Other:charging");
  assert.equal(a.patches[2].changes[field],6);
  for (const patch of a.patches) assert.deepEqual(Object.entries(patch.expected),Object.keys(patch.changes).map(k=>[k,0]));
  assert.deepEqual(controls(a.patches),review.totals.source1);
});

test("separate empty, missing, malformed, live, generated and downgraded values require review",()=>{
  const auto = {...group,siteId:"browser-01",site:site.address};
  const review=compare([original(),capture({siteAcqTracker_v8:"[]",siteAcqNeeds_v2:null,siteAcqOutlook_v2:"[bad"},
    {sites:[{...site,id:"browser-01"}],outlook:[{...group,stage:"Pipeline"},auto],
      needs:{Other:{charging:{[field]:0},parking:{[field]:0}}}})]);
  assert.deepEqual(review.sources[1].state,{sites:"present",outlook:"malformed",needs:"missing"});
  assert.deepEqual(review.records[0].missing,["source2.storage"]);
  assert.ok(review.records[1].options["source2.memory"].flags.some(k=>k.includes("downgrade")));
  assert.ok(review.records[3].options["source2.memory"].flags.some(k=>k.includes("generated row")));
  assert.ok(review.records[4].options["source2.memory"].flags.some(k=>k.includes("generated zeros")));
  assert.ok(review.records[2].conflicts.includes(field));
  assert.equal(review.totals["source2.memory"].marketMonths["Other/"+field].demand.charging,0);
  assert.throws(()=>buildBatch(review));
  assert.throws(()=>buildBatch(review,decisions(review)));
});

test("each browser is compared with its own original, then a reviewer can explicitly resolve",()=>{
  const change = capture({siteAcqNeeds_v2:JSON.stringify({Other:{charging:{[field]:9}}})});
  const review=compare([original(),change,original(seed.replace("[6]","[9]")),change]);
  const rec = review.records[2];
  assert.deepEqual(rec.options["source2.storage"].difference,[field]);
  assert.deepEqual(rec.options["source4.storage"].difference,[]);
  const d=approve(review);
  d.choices[2].use="source4.storage";
  d.choices[1].overrides={siteId:review.records[0].id};
  const batch = buildBatch(review,d);
  assert.equal(batch.patches[2].changes[field],9);
  assert.equal(batch.patches[1].changes.siteId,batch.patches[0].id);
  assert.throws(()=>buildBatch(compare([original(),change]),d));
  d.choices[0].use="exclude";
  assert.throws(()=>buildBatch(review,d));
  d.choices[1].overrides={};
  assert.equal(buildBatch(review,d).patches.length,2);
});

test("readback verifies independent hashes and detects edits, duplicate rows, missing and extra records", async ()=>{
  const {verify}=await import("./verify.mjs");
  const batch = buildBatch(compare([original()]));
  const rows = batch.patches.map(p=>({id:p.id,kind:p.kind,fields:{...p.changes}})).reverse();
  function backup(records) {
    const patches=records.map(({id,kind,fields})=>({id,kind,changes:fields,expected:{}}));
    return {format:"site-tracker-backup-v1",rows:records,
      importHash:createHash("sha256").update(JSON.stringify(patches)).digest("hex")};
  }
  const fresh=backup(rows);
  assert.equal(verify(batch,fresh).exact,true);
  assert.throws(()=>verify(batch,backup([...rows,rows[0]])));
  assert.equal(verify(batch,backup(rows.slice(1))).missing,1);
  assert.equal(verify(batch,backup([...rows,{...rows[0],id:"extra"}])).extra,1);
  rows[0].fields[field]=null;
  assert.throws(()=>verify(batch,fresh));
  const result=verify(batch,backup(rows));
  assert.equal(result.changedFields,1);
  assert.equal(result.exact,false);
});
