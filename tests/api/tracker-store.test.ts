import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test, type TestContext } from "node:test";
import { memorySql } from "../helpers/sql";
import { saveTracker, trackerSnapshot, trackerHistory, trackerUser, type TrackerUser } from "../../lib/tracker/store";
import { validateSave } from "../../lib/tracker/validate";
import { demandId, markets, measures, months } from "../../lib/tracker/model";
import type { Patch, Fields } from "../../lib/tracker/types";

const admin:TrackerUser = {username:"planning",defaultRole:"admin",reviewer:false};
const editor:TrackerUser = {username:"operations",defaultRole:"editor",reviewer:false};
const viewer:TrackerUser = {username:"summary",defaultRole:"viewer",reviewer:false};
const site = randomUUID(), group = randomUUID(), market = markets[0];
const first = months[0], second = months[1];

function patch(id:string, changes:Fields, expected:Record<string,number>={}):Patch {
  return {kind:id===site?"site":id===group?"group":"demand", id, changes, expected};
}
function batch(patches:Patch[]) {
  return {patches,importHash:createHash("sha256").update(JSON.stringify(patches)).digest("hex")};
}
async function setup(t:TestContext) {
  const sql = await memorySql(t);
  for (const name of ["040_acquisition_workspace","041_acquisition_cases","058_acquisition_tracker"]) {
    await sql.exec(await readFile("db/migrations/"+name+".sql","utf8"));
  }
  return sql;
}
const entry = patch(site,{address:"Example depot",market,stage:"Other",notes:"Private note",chargingQty:0});
const groupEntry = patch(group,{site:"Example phase",market,stage:"Construction",enabled:true,comments:"Review",siteId:site,[first]:1});

test("tracker separates account roles, rejects invalid fields, identifiers, amounts and changed manifests",()=>{
  assert.equal(trackerUser({u:"a",role:"admin",actionRole:"reviewer"}).defaultRole,"admin");
  assert.equal(trackerUser({u:"b",role:"user",actionRole:"contributor"}).defaultRole,"editor");
  assert.equal(trackerUser({u:"c",role:"user",actionRole:"viewer"}).defaultRole,"viewer");
  const checked = batch([entry]);
  assert.throws(()=>validateSave({...checked,patches:[groupEntry]}),/batch/);
  for (const bad of [patch(site,{test:true}),patch(site,{chargingQty:-1}),patch(group,{[first]:0.25}),
    patch(group,{confidence:101}),patch(group,{enabled:"true"}),patch(site,{["__proto__"]:"bad"}),
    patch(site,{stage:"not a stage"}),patch(site,{address:"a"},{address:-1}),patch("invalid",{[first]:0})]) {
    assert.throws(()=>validateSave({patches:[bad]}));
  }
  assert.throws(()=>validateSave({patches:[entry,entry]}));
  assert.throws(()=>validateSave({patches:Array(501).fill(entry)}));
});

test("tracker saves disjoint cells, detects stale edits, rolls back the full request and replays once",async t=>{
  const sql = await setup(t);
  const demand = measures.map(measure => patch(demandId(market,measure),{market,measure,[first]:0}));
  const initial = await saveTracker(sql,editor,"start",{patches:demand});
  assert.equal(initial.changed,3);
  const a = demand[0].id, b = demand[1].id;
  const one = {patches:[patch(a,{[first]:10},{[first]:initial.revision})]};
  const saved = await saveTracker(sql,editor,"same",one);
  const replayed = await saveTracker(sql,editor,"same",one);
  assert.equal(replayed.replayed,true);
  assert.equal(replayed.revision,saved.revision);
  await assert.rejects(saveTracker(sql,editor,"same",{patches:[patch(a,{[second]:42})]}),{status:409});
  const other = await saveTracker(sql,admin,"other",{patches:[patch(a,{[second]:null},{[first]:initial.revision})]});
  await assert.rejects(saveTracker(sql,admin,"stale",{patches:[
    patch(b,{[second]:99}),patch(a,{[first]:20},{[first]:initial.revision})
  ]}),{status:409});
  const snap = await trackerSnapshot(sql,editor);
  assert("rows" in snap);
  assert.equal(snap.revision,other.revision);
  assert.equal(snap.rows.find(r=>r.id===b)?.fields[second],undefined);
  const current = snap.rows.find(r=>r.id===a)!;
  assert.equal(current.fields[first],10);
  assert.equal(current.fields[second],null);
  assert.equal(current.versions[first],saved.revision);
  assert.equal(current.versions[second],other.revision);
  assert("unchanged" in await trackerSnapshot(sql,viewer,snap.revision));
  const history = await trackerHistory(sql,editor,a);
  assert.equal(history.entries.length,3);
  assert.equal(history.entries[1].before[first],0);
  assert.equal(history.entries[1].after[first],10);
  assert.equal(history.entries[1].actor,editor.username);
});

test("tracker-only editors can save but cannot inherit admin rights or bypass restrictions",async t=>{
  const sql = await setup(t);
  const user = trackerUser({u:"tracker-abcdef0123456789",role:"user",actionRole:"viewer",trackerEditor:true});
  assert.equal(user.defaultRole,"editor");
  assert.equal(user.reviewer,false);
  const initial = await saveTracker(sql,user,"create",{patches:[entry]});
  const edit = {patches:[patch(site,{chargingQty:4},{chargingQty:initial.revision})]};
  assert.equal((await saveTracker(sql,user,"edit",edit)).changed,1);
  assert.equal((await trackerHistory(sql,user,site)).entries[0].actor,user.username);

  await sql.query("INSERT INTO acq_tracker_grants(username,role) VALUES ($1,'admin')",[user.username]);
  const snap = await trackerSnapshot(sql,user);
  assert.equal(snap.role,"editor");
  assert.equal(snap.canLink,false);
  await assert.rejects(saveTracker(sql,user,"import",batch([groupEntry])),{status:403});
  await assert.rejects(saveTracker(sql,user,"link",{patches:[patch(site,{referralId:randomUUID()})]}),{status:403});
  await sql.exec("UPDATE acq_tracker_settings SET read_only=true");
  await assert.rejects(saveTracker(sql,user,"locked",{patches:[groupEntry]}),{status:403});
  await sql.exec("UPDATE acq_tracker_settings SET read_only=false");
  await sql.query("UPDATE acq_tracker_grants SET role='viewer' WHERE username=$1",[user.username]);
  const restricted = await trackerSnapshot(sql,user);
  assert.equal(restricted.role,"viewer");
  assert("rows" in restricted && !("notes" in restricted.rows[0].fields));
  await assert.rejects(saveTracker(sql,user,"edit",edit),{status:403});
  await sql.query("UPDATE acq_tracker_grants SET role='denied' WHERE username=$1",[user.username]);
  await assert.rejects(trackerSnapshot(sql,user),{status:403});
});

test("tracker guards private fields, source links, archive, mode changes and receipts after revocation",async t=>{
  const sql = await setup(t);
  const imported = batch([groupEntry,entry]);
  await assert.rejects(saveTracker(sql,editor,"try",imported),{status:403});
  const initial = await saveTracker(sql,admin,"import",imported);
  assert.equal(initial.changed,2);
  assert.equal((await saveTracker(sql,admin,"repeat",imported)).changed,0);
  const snap = await trackerSnapshot(sql,viewer);
  assert("rows" in snap);
  assert.equal(snap.rows.length,2);
  assert(snap.rows.every(r=>!("notes" in r.fields || "notes" in r.versions || "comments" in r.fields || "comments" in r.versions)));
  await assert.rejects(trackerHistory(sql,viewer,site),{status:403});
  await assert.rejects(saveTracker(sql,viewer,"edit",{patches:[entry]}),{status:403});
  await assert.rejects(saveTracker(sql,editor,"archive",{patches:[patch(group,{archived:true})]}),{status:403});
  await assert.rejects(saveTracker(sql,admin,"orphan",{patches:[patch(site,{archived:true})]}),{status:409});
  const reviewer = {...admin,reviewer:true};
  const referralId = randomUUID(), caseId = randomUUID();
  await sql.query("INSERT INTO acq_sites(id,identity_key) VALUES ($1,'synthetic')",[referralId]);
  await sql.query("INSERT INTO acq_cases(id,site_id,name,proposed_use,transaction_route,created_by) VALUES ($1,$2,'case','Other','Other','test')",[caseId,referralId]);
  const link = {patches:[patch(site,{referralId,caseId})]};
  await assert.rejects(saveTracker(sql,admin,"link",link),{status:403});
  await assert.rejects(saveTracker(sql,reviewer,"wrong",{patches:[patch(site,{referralId, caseId:randomUUID()})]}),{status:409});
  await saveTracker(sql,reviewer,"link",link);
  await assert.rejects(saveTracker(sql,admin,"link",link),{status:403});
  assert.equal((await trackerHistory(sql,editor,site)).entries.length,1);
  const priv = await trackerSnapshot(sql,editor);
  assert("rows" in priv && priv.rows.every(r=>!("referralId" in r.fields || "caseId" in r.versions)));
  const archived = await saveTracker(sql,admin,"archive",{patches:[patch(group,{archived:true})]});
  const hidden = await trackerSnapshot(sql,viewer);
  assert("rows" in hidden && hidden.rows.length === 1);
  await saveTracker(sql,admin,"restore",{patches:[patch(group,{archived:false},{archived:archived.revision})]});
  await sql.query("INSERT INTO acq_tracker_grants(username,role) VALUES ($1,'denied')",[admin.username]);
  await assert.rejects(saveTracker(sql,admin,"import",imported),{status:403});
  await assert.rejects(trackerSnapshot(sql,admin),{status:403});
  await sql.exec("UPDATE acq_tracker_settings SET read_only=true");
  assert.equal((await trackerSnapshot(sql,editor)).readOnly,true);
  await assert.rejects(saveTracker(sql,editor,"locked",{patches:[entry]}),{status:403});
  await sql.exec("UPDATE acq_tracker_settings SET enabled=false");
  await assert.rejects(trackerSnapshot(sql,editor),{status:403});
});
