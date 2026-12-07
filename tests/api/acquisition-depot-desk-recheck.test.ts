import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync,readdirSync} from "node:fs";
import test from "node:test";
import {deskCommand} from "../../lib/acquisition/depotDeskTypes";
import {readDeskAssessments,runDeskCommand} from "../../lib/acquisition/depotDeskStore";
import {importAcquisitionRecords} from "../../lib/acquisition/serverStore";
import {memorySql} from "../helpers/sql";

const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
const day=86_400_000;
const date=(offset:number)=>new Date(Date.now()+offset).toISOString();
test("enrolled sources require a real, time-limited edition or named-owner match on the current binding",async t=>{
  const originalUsers=process.env.AUTH_USERS,originalViewers=process.env.ACQUISITION_PRIVATE_VIEWERS;
  const syntheticUser={u:"named",email:"example@example.invalid",h:"$2-fixture"};
  process.env.AUTH_USERS=JSON.stringify([syntheticUser]);
  process.env.ACQUISITION_PRIVATE_VIEWERS="named";
  t.after(()=>{
    if(originalUsers===undefined) delete process.env.AUTH_USERS; else process.env.AUTH_USERS=originalUsers;
    if(originalViewers===undefined) delete process.env.ACQUISITION_PRIVATE_VIEWERS; else process.env.ACQUISITION_PRIVATE_VIEWERS=originalViewers;
  });
  const sql=await memorySql(t);
  for(const f of readdirSync("db/migrations").filter(f=>/^0(?:4\d|5[0-6])_/.test(f)).sort())
    await sql.exec(readFileSync("db/migrations/"+f,"utf8"));
  const record={sourceSystem:"sheets",sourceKey:"test-source:0:row1",revision:"r1",recordKind:"lead",visibility:"restricted",
    siteName:"Test premises",address:"Test street",market:"Example",uses:["Service Center"],observedAt:date(0),
    sourceUrl:"https://docs.google.com/spreadsheets/d/test-source/edit",facts:{Status:"LOI Pursuit"}};
  const {sites:[siteId]}=await importAcquisitionRecords(sql,"source","test-source-rechecks",{records:[record]});
  const run=async(cmd:unknown)=>(await runDeskCommand(sql,deskCommand.parse(cmd))).records;
  const binding={siteId,sourceSystem:"sheets",sourceKey:record.sourceKey,revision:"r1"};
  const [current]=await run({action:"resolveDesk",sources:[binding]});
  const base={...binding,siteVersion:current.siteVersion,sourceEpoch:current.sourceEpoch};
  const notes=(reader="unrelated")=>readDeskAssessments(sql,siteId,reader);
  const publisher={url:"https://issuer.example/public/plan",sha256:hash("initial edition")};
  const evidence={kind:"source-review",asOf:date(-day).slice(0,10),note:"Dimensioned public plan.",question:"Check the surveyed entrance.",
    documents:[],citations:[{url:publisher.url,label:"Issuer plan"}],basis:"Issuer's original, factual internal review.",
    recheck:{until:date(7*day),editions:[publisher]}};
  const fileId="test_workbook",resourceHash=hash(fileId),permissionId="test_permission";
  const grant={action:"deskReader",resourceHash,reader:"named",allowed:true,checkedAt:date(0),permissionSnapshotHash:hash("native permission"),
    ownerCheck:{fileId,permissionId,emailSha256:hash("example@example.invalid"),until:date(day)}};
  const privateWorkOrder={kind:"intake",asOf:date(0).slice(0,10),note:"Owner working note",question:"Verify boundary.",resourceHash,citations:[],documents:[]};
  const save=(independent:unknown,expectedHash:string|null)=>run({action:"saveDesk",changes:[{...base,expectedHash,assessment:{independent,privateWorkOrder}}]});
  await assert.rejects(()=>save({...evidence,recheck:{...evidence.recheck,editions:[{...publisher,url:"https://issuer.example/unrelated"}]}},null));
  await assert.rejects(()=>save({...evidence,recheck:{...evidence.recheck,until:date(31*day)}},null));
  const [saved]=await save(evidence,null);
  const claim=()=>run({action:"claimDeskCheck"});
  const finish=(lease:string,observed:unknown)=>run({action:"finishDeskCheck",lease,observed});
  assert.equal((await notes())[0].note,null);
  const [publicJob]=await claim();
  assert.equal(publicJob.check.kind,"publisher");
  assert.deepEqual(await claim(),[]);
  assert.deepEqual(await finish(publicJob.lease,{kind:"publisher",hashes:[publisher.sha256]}),[{recorded:1,state:"verified"}]);
  assert.deepEqual(await finish(publicJob.lease,{kind:"publisher",hashes:[publisher.sha256]}),[{recorded:0}]);
  assert.equal((await notes())[0].asOf,evidence.asOf);
  assert.equal((await notes())[0].note,evidence.note);
  await assert.rejects(()=>run({...grant,ownerCheck:{...grant.ownerCheck,fileId:"other_workbook"}}));
  await run(grant);
  assert.equal((await notes("named")).length,1);
  const [ownerJob]=await claim();
  const ownerProof={kind:"owner",fileId,permissionId,emailSha256:grant.ownerCheck.emailSha256};
  assert.equal(ownerJob.check.kind,"owner");
  assert.deepEqual(await finish(ownerJob.lease,ownerProof),[{recorded:1,state:"verified"}]);
  assert.equal((await notes("named"))[0].note,privateWorkOrder.note);
  assert.equal((await notes())[0].note,evidence.note);
  async function due(operation:string) {
    await sql.query(`UPDATE acq_receipts SET result=result||jsonb_build_object('dueAt',now()-interval '1 hour')
      WHERE actor='depot-desk-recheck' AND operation=$1`,[operation]);
  }
  await due("owner");
  process.env.AUTH_USERS=JSON.stringify([{...syntheticUser,email:"different@example.invalid"}]);
  assert.equal((await notes("named"))[0].note,evidence.note);
  assert.deepEqual(await claim(),[]);
  const [held]=await run({action:"inspectDesk",sources:[binding],reader:"named"});
  assert.equal(held.checks.find((c:{kind:string})=>c.kind==="owner").state,"changed");
  process.env.AUTH_USERS=JSON.stringify([syntheticUser]);
  const [renew]=await claim();
  await finish(renew.lease,{kind:"unavailable"});
  assert.equal((await notes("named"))[0].note,evidence.note);
  await due("owner");
  const [revoke]=await claim();
  await run({...grant,ownerCheck:undefined,allowed:false,checkedAt:date(1000)});
  assert.deepEqual(await finish(revoke.lease,ownerProof),[{recorded:0}]);
  assert.equal((await notes("named"))[0].note,evidence.note);
  await due("publisher");
  const [changed]=await claim();
  assert.deepEqual(await finish(changed.lease,{kind:"publisher",hashes:[hash("changed edition")]}),[{recorded:1,state:"changed"}]);
  assert.equal((await notes())[0].note,null);
  const [review]=await run({action:"inspectDesk",sources:[binding],reader:"named"});
  assert.deepEqual(review.checks.map((check:{kind:string;state:string})=>[check.kind,check.state]),[["publisher","changed"]]);
  assert.equal(JSON.stringify(review).includes(publisher.url),false);
  await due("publisher");
  assert.deepEqual(await claim(),[]);
  const replacement={...evidence,note:"Revised observation.",recheck:{until:date(8*day),editions:[publisher]}};
  const [updated]=await save(replacement,saved.hash);
  const [newJob]=await claim();
  await finish(newJob.lease,{kind:"publisher",hashes:[publisher.sha256]});
  assert.equal((await notes())[0].note,replacement.note);
  await sql.query(`UPDATE acq_receipts SET result=jsonb_set(result,'{check,until}',to_jsonb(now()-interval '1 second'))
    WHERE actor='depot-desk-recheck'`);
  assert.equal((await notes())[0].note,null);
  await save({...replacement,note:"Further manual source review."},updated.hash);
  await importAcquisitionRecords(sql,"source","changed-source",{records:[{...record,revision:"r2",facts:{Status:"Dropped"},observedAt:date(day)}]});
  assert.deepEqual(await claim(),[]);
  assert.deepEqual(await notes(),[]);
});

test("the scheduled reader cannot enroll, inspect, or change permissions",async t=>{
  const {POST}=await import("../../lib/api/handlers/acquisition/depot-desk");
  const token="fixture-secret".repeat(3),release="1".repeat(40);
  const env={ACQUISITION_DOCUMENT_WORKER_TOKEN_SHA256:hash(token),VERCEL_GIT_COMMIT_SHA:release};
  for(const [key,value] of Object.entries(env)) {
    const prior=process.env[key];
    process.env[key]=value;
    t.after(()=>{if(prior===undefined) delete process.env[key]; else process.env[key]=prior;});
  }
  const grant={action:"deskReader",resourceHash:hash("workbook"),permissionSnapshotHash:hash("grant"),
    reader:"named",allowed:true,checkedAt:date(0)};
  const call=(body:unknown,head:string)=>POST(new Request("https://site.example/api/acquisition/depot-desk-research",{
    method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json","X-Acquisition-Release":head},
    body:JSON.stringify(body)}));
  assert.equal((await call(grant,release)).status,403);
  assert.equal((await call({action:"claimDeskCheck"},"2".repeat(40))).status,409);
});
