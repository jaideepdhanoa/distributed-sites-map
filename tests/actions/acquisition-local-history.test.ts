import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, chmod, rm, symlink, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { localStore, lockLocalDatabase } from "../../scripts/acquisition/sheets_local_db";
import { getSiteSourceHistory } from "../../lib/acquisition/sourceHistory";
import { memorySql } from "../helpers/sql";

test("persistent staging refuses symlinks and pre-existing unmarked directories",async t=>{
  const root=await realpath(await mkdtemp(path.join(tmpdir(),"private-acq-test-")));
  await chmod(root,0o700);
  t.after(()=>rm(root,{recursive:true,force:true}));
  const repo=await realpath(process.cwd());
  await mkdir(path.join(root,"foreign"),{mode:0o700});
  await assert.rejects(localStore(repo,root,"foreign"));
  const base=await localStore(repo,root,"staging");
  const unlock=await lockLocalDatabase(base.folder);
  try { await assert.rejects(lockLocalDatabase(base.folder)); }
  finally { await unlock(); }
  await (await lockLocalDatabase(base.folder))();
  await symlink(path.join(root,"foreign"),path.join(base.folder,"link"));
  await assert.rejects(localStore(repo,root,"staging"));
  await rm(path.join(base.folder,"link"));
  await writeFile(path.join(base.folder,"unprotected"),"synthetic");
  await chmod(path.join(base.folder,"unprotected"),0o644);
  await assert.rejects(localStore(repo,root,"staging"));
  await assert.rejects(localStore(repo,root,"../other"));
});

test("archived source rows are restricted to the requested site and ambiguous fields stay hidden",async t=>{
  const db=await memorySql(t);
  const readMigration=async(file:string)=>db.exec(await (await import("node:fs/promises")).readFile(path.join(process.cwd(),"db/migrations",file),"utf8"));
  await readMigration("040_acquisition_workspace.sql");
  await readMigration("043_acquisition_source_history.sql");
  const ids=["10000000-0000-4000-8000-000000000001","10000000-0000-4000-8000-000000000002"];
  for(const [i,id] of ids.entries()){
    await db.query("INSERT INTO acq_sites(id,identity_key) VALUES($1,$2)",[id,"sample"+i]);
    await db.query("INSERT INTO acq_sources(source_system,source_key,site_id) VALUES('sheets',$1,$2)",["row"+i,id]);
    await db.query(`INSERT INTO acq_sheet_history(evidence_id,source_key,revision,kind,source_url,observed_at,fields)
      VALUES($1,$2,'rev','regional-archive','https://example.org/source',now(),$3)`,
      ["e"+i,"archive"+i,JSON.stringify({note:"synthetic "+i})]);
    await db.query("INSERT INTO acq_sheet_history_links(evidence_id,source_key,match) VALUES($1,$2,$3)",
      ["e"+i,"row"+i,i===0?"unique-address-match":"multiple-address-matches"]);
  }
  const first=await getSiteSourceHistory(db,ids[0]),second=await getSiteSourceHistory(db,ids[1]);
  assert.deepEqual(first.history.map(h=>h.fields),[{note:"synthetic 0"}]);
  assert.deepEqual(second,{history:[],candidatesNeedingReview:1});
});
