import {test} from "node:test";
import assert from "node:assert/strict";
import {forecast,months,demandId} from "../../lib/tracker/model";
import {makeBackup,parseImport,rebase,undo} from "../../lib/tracker/client";
import type {Fields,Kind,Row,Snapshot} from "../../lib/tracker/types";

const row=(id:string,kind:Kind,fields:Fields):Row=>({id,kind,fields:{market:"Phoenix",...fields},updatedAt:"",versions:{stage:2}});
const date=months[0];
const snap:Snapshot={revision:2,readOnly:false,role:"admin",rows:[row("s","site",{stage:"Contracted",confidence:60,chargingQty:250})]};
test("planned supply derives only from group schedules and preserves outages, unknowns and reviewed weights",()=>{
  const rows=[...snap.rows,row("g","group",{stage:"Operating",enabled:true,siteId:"s",[date]:8,[months[1]]:0}),
    row("c","group",{stage:"Contracted",enabled:true,[date]:12}),
    row("p","group",{stage:"Permitting",enabled:true,[date]:10,siteId:"s"}),
    row("x","group",{stage:"Construction",enabled:true,[date]:6}),
    row("w","group",{stage:"Pipeline",enabled:true,[date]:11,confidence:0,siteId:"s"}),
    row("z","group",{stage:"Dropped",enabled:true,[date]:11,confidence:90}),
    row("q","group",{stage:"Operating",enabled:false,[date]:99}),
    row(demandId("Phoenix","charging"),"demand",{measure:"charging",[date]:0})];
  const initial=structuredClone(rows);
  assert.deepEqual(forecast(rows,"Phoenix",date),{operating:8,contracted:12,pipeline:27,unknown:1,gross:47,weighted:26,demand:0});
  assert.equal(forecast(rows,"Phoenix",months[1]).gross,0);
  assert.equal(forecast(rows,"Phoenix",months[1]).demand,null);
  assert.deepEqual(rows,initial);
});
test("field conflicts show each changed value and preserve independent updates",()=>{
  const {conflicts,next}=rebase([{id:"s",kind:"site",changes:{stage:"Other",owner:"Tester"},expected:{stage:1,owner:0}}],snap);
  assert.equal(conflicts.length,1);assert.equal(conflicts[0].theirs,"Contracted");
  assert.deepEqual(next[0].expected,{stage:2,owner:0});
  const reverted=undo(snap.rows[0],{revision:2,actor:"admin",at:"",before:{stage:"LOI Pursuit"},after:{stage:"Contracted"}});
  assert.deepEqual(reverted.changes,{stage:"LOI Pursuit"});assert.equal(reverted.expected.stage,2);
});
test("recovery exports require admin, empty destination and checked input",async()=>{
  const b=await makeBackup(snap);
  const empty={...snap,rows:[]};
  await assert.rejects(makeBackup({...snap,role:"viewer"}));
  await assert.rejects(parseImport(JSON.stringify(b),snap));
  const parsed=await parseImport(JSON.stringify(b),empty);
  assert.deepEqual(parsed.patches[0].changes,snap.rows[0].fields);
  await assert.rejects(parseImport(JSON.stringify({...b,importHash:"bad"}),empty));
});
