/** Local-only historical migration and replay. See docs/acquisition-sheets-staging.md. */
import assert from "node:assert/strict";
import { readFile, readdir, stat, realpath, lstat } from "node:fs/promises";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { z } from "zod";
import type { Sql } from "../../lib/actions/db";
import { importAcquisitionRecords, listAcquisitionSites } from "../../lib/acquisition/serverStore";
import { listAcquisitionSummaries } from "../../lib/acquisition/serverSummary";
import { getSiteSourceHistory } from "../../lib/acquisition/sourceHistory";
import { importBody, validateInput, type SourceInput } from "../../lib/acquisition/serverInput";
import { isFirstPass } from "../../app/acquisition/presentation";
import { localMigrations, localStore, lockLocalDatabase, sealLocalDatabase, sha, validatePrivateTree, writeReport } from "./sheets_local_db";

const archiveRow=z.object({evidenceId:z.string().regex(/^[\da-f]{64}$/),sourceKey:z.string(),revision:z.string(),
  kind:z.enum(["regional-archive","regional-supplement"]),sourceUrl:z.url({protocol:/^https$/}),observedAt:z.iso.datetime({offset:true}),
  state:z.enum(["unique-address-match","multiple-address-matches","unmatched"]),addressMatches:z.array(z.string()),fields:z.record(z.string(),z.string())});

async function archive(sql: Sql,file: string) {
  const rows=(await readFile(file,"utf8")).split(/\r?\n/).filter(Boolean).map(l=>archiveRow.parse(JSON.parse(l)));
  await sql.exec("BEGIN");
  let added=0;
  try {
    for (const row of rows) {
      const expected=row.addressMatches.length===0?"unmatched":row.addressMatches.length===1?"unique-address-match":"multiple-address-matches";
      assert.equal(row.state,expected);
      const insert=await sql.query(`INSERT INTO acq_sheet_history(evidence_id,source_key,revision,kind,source_url,observed_at,fields)
        VALUES($1,$2,$3,$4,$5,$6,$7::jsonb) ON CONFLICT(evidence_id) DO NOTHING RETURNING evidence_id`,
        [row.evidenceId,row.sourceKey,row.revision,row.kind,row.sourceUrl,row.observedAt,JSON.stringify(row.fields)]);
      added+=insert.rows.length;
      await sql.query("DELETE FROM acq_sheet_history_links WHERE evidence_id=$1 AND NOT(source_key=ANY($2::text[]))",
        [row.evidenceId,row.addressMatches]);
      for (const source of row.addressMatches) {
        await sql.query(`INSERT INTO acq_sheet_history_links(evidence_id,source_key,match) VALUES($1,$2,$3)
          ON CONFLICT(evidence_id,source_key) DO UPDATE SET match=EXCLUDED.match WHERE acq_sheet_history_links.match<>EXCLUDED.match`,
          [row.evidenceId,source,row.state]);
      }
    }
    await sql.exec("COMMIT");
  } catch(error){ await sql.exec("ROLLBACK"); throw error; }
  return {provided:rows.length,added,unique:rows.filter(r=>r.state==="unique-address-match").length,
    ambiguous:rows.filter(r=>r.state==="multiple-address-matches").length,unmatched:rows.filter(r=>r.state==="unmatched").length};
}

let phase = "validate staging inputs";
async function run() {
  process.umask(0o077);
  const args=process.argv.slice(2), inputs:string[]=[];
  let root="",storeName="",archiveName="";
  for(let i=0;i<args.length;i++) {
    if(args[i]==="--private-root") root=args[++i]||"";
    else if(args[i]==="--database") storeName=args[++i]||"";
    else if(args[i]==="--history") archiveName=args[++i]||"";
    else if(args[i].startsWith("--")) throw new Error("Unknown argument.");
    else inputs.push(args[i]);
  }
  if (!inputs.length || Boolean(root)!==Boolean(storeName)) throw new Error("Supply private feeds. Persistent mode requires both --database and --private-root.");
  const repo=await realpath(path.resolve(__dirname,"../.."));
  const persistent=root?await localStore(repo,root,storeName):null;
  async function privatePath(input:string) {
    const name=path.resolve(input), resolved=await realpath(name);
    if (name!==resolved || resolved===repo || resolved.startsWith(repo+path.sep) ||
        (persistent&&!resolved.startsWith(persistent.root+path.sep))) throw new Error("Invalid private source path.");
    return resolved;
  }
  const records: SourceInput[]=[];
  for (const input of inputs) {
    const name=await privatePath(input);
    if ((await stat(name)).isDirectory()) {
      for (const filename of (await readdir(name)).filter(x=>x.endsWith(".json")).sort()) {
        const file=await privatePath(path.join(name,filename));
        if (!(await lstat(file)).isFile()) throw new Error("Unexpected input type.");
        records.push(...validateInput(importBody,{records:[JSON.parse(await readFile(file,"utf8"))]}).records);
      }
    } else {
      for (const row of (await readFile(name,"utf8")).split(/\r?\n/).filter(Boolean)) {
        records.push(...validateInput(importBody,{records:[JSON.parse(row)]}).records);
      }
    }
  }
  if (!records.length) throw new Error("No records in the input.");
  const release = persistent ? await lockLocalDatabase(persistent.folder) : null;
  try {
  const db=new PGlite(persistent?.data);
  let result:Record<string,unknown>;
  try {
    const sql: Sql={query:(q,p)=>db.query(q,p),exec:async q=>{await db.exec(q);}};
    phase="apply local migrations";
    await localMigrations(sql,repo);
    phase="read existing sites";
    const before=await listAcquisitionSites(sql), bySource:Record<string,number>={};
    const known=new Map(before.flatMap(s=>s.sources.filter(v=>v.isCurrent).map(v=>[v.sourceSystem+":"+v.sourceKey,s.id] as const)));
    let inserted=0,replayedBatches=0,unchanged=0,newReceipts=0;
    phase="import sources";
    for(let i=0;i<records.length;i+=100){
      const body={records:records.slice(i,i+100)}, key=sha(JSON.stringify(body));
      const first=await importAcquisitionRecords(sql,"local-rehearsal",key,body);
      if(!first.replayed) { inserted+=first.imported;newReceipts++; }
      const replay=await importAcquisitionRecords(sql,"local-rehearsal",key,body);
      assert.ok(replay.replayed); assert.deepEqual(replay.sites,first.sites);replayedBatches++;
      const reread=await importAcquisitionRecords(sql,"local-rehearsal","fresh-"+key,body);
      assert.equal(reread.imported,0);assert.deepEqual(reread.sites,first.sites);unchanged+=reread.unchanged;
    }
    phase="reconcile archive";
    const historical=archiveName?await archive(sql,await privatePath(archiveName)):null;
    phase="verify workspace readback";
    const sites=await listAcquisitionSites(sql), summaries=await listAcquisitionSummaries(sql);
    assert.ok(summaries.every(s=>!s.sources.length&&!s.history.length));
    const ids=new Map(sites.flatMap(s=>s.sources.filter(v=>v.isCurrent).map(v=>[v.sourceSystem+":"+v.sourceKey,s.id] as const)));
    for(const [key,id] of known)assert.equal(ids.get(key),id);
    for(const rec of records){assert.ok(ids.has(rec.sourceSystem+":"+rec.sourceKey));bySource[rec.sourceSystem]=(bySource[rec.sourceSystem]??0)+1;}
    const current=sites.flatMap(s=>s.sources).filter(s=>s.isCurrent);
    const visibleSiteIds=new Set(summaries.map(s=>s.id));
    for(const site of sites){
      const explicit=site.sources.some(s=>s.isCurrent&&["sheets","asana"].includes(s.sourceSystem)&&"visibility" in s&&s.visibility==="workspace");
      assert.equal(visibleSiteIds.has(site.id),explicit);
    }
    const firstPass=sites.filter(isFirstPass);
    assert.ok(firstPass.every(s=>s.recordKind==="lead"&&s.sourceLifecycle!=="closed"&&s.sourceLifecycle!=="advanced"));
    const priorVersions=new Map(before.map(s=>[s.id,s.version]));
    if(inserted===0) assert.ok(sites.every(s=>s.version===priorVersions.get(s.id)));
    const links=await sql.query<{site_id:string}>(`SELECT DISTINCT s.site_id FROM acq_sheet_history_links l
      JOIN acq_sources s USING(source_system,source_key) WHERE match='unique-address-match' LIMIT 1`);
    if(links.rows.length) assert.ok((await getSiteSourceHistory(sql,links.rows[0].site_id)).history.length);
    result={bySource,inserted,newReceipts,unchangedOnFreshReceipt:unchanged,replayedBatches,previousSites:before.length,
      sites:sites.length,currentSources:current.length,observations:sites.flatMap(s=>s.sources).length,examples:sites.filter(s=>s.recordKind==="example").length,
      decisions:sites.filter(s=>s.decision).length,firstPassCandidates:firstPass.length,limitedViewerSites:summaries.length,
      historical,stablePriorSourceIds:known.size,versionsChanged:sites.filter(s=>priorVersions.has(s.id)&&s.version!==priorVersions.get(s.id)).length};
  } finally {
    try { await db.close(); }
    finally { if(persistent) await sealLocalDatabase(persistent.data); }
  }
  phase="validate local permissions and save aggregates";
  if(persistent){await validatePrivateTree(persistent.folder);await writeReport(persistent.folder,result);}
  console.log(JSON.stringify(result));
  } finally { if(release) await release(); }
}
run().catch(error=>{
  const stack = error instanceof Error ? error.stack ?? "" : "";
  const location = stack.match(/(?:sheets_rehearse|sheets_local_db|serverStore|sourceHistory)\.ts:\d+:\d+/)?.[0];
  const code = error && typeof error.code==="string" && /^[A-Z0-9_]+$/.test(error.code) ? error.code : null;
  console.error(JSON.stringify({error:"Local rehearsal failed",phase,code,location}));process.exitCode=1;
});
