const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const {test}=require("node:test");
const crypto=require("node:crypto");
const source=n=>fs.readFileSync(path.join(__dirname,n),"utf8");
const helpers=source("cloud_queue_rows.js"),logic=source("cloud_queue_worker.js");
const {rowEvidence,gridBlock,hexSha256} = new Function(helpers+"\nreturn {rowEvidence,gridBlock,hexSha256};")();
const run=new Function("tools","queueId","linkId","owner","reader","return (async()=>{"+helpers+logic+"})()");
const account="fixture@example.test",machine="machine@example.test";
const hash=str=>crypto.createHash("sha256").update(str,"utf8").digest("hex");
const makeGrid=arr=>({rowData:arr.map(row=>({values:row.map(text=>({formattedValue:text,userEnteredValue:{stringValue:text}}))}))});
const header=["Site ID","Address","Status"];
test("retains source-entered evidence, suppresses duplicate keys and accepts a valid Index behind blank Site ID",()=>{
  const a={values:[["Site ID","Index","Address"],[" ","A","First"],["","A","Second"],["","B","Third"]],formulas:[],cellData:{}};
  const coll=rowEvidence(a);assert.equal(coll.conflicts.size,1);assert.equal(coll.rows.size,1);
  assert.equal(Array.from(coll.rows.keys())[0],hash(JSON.stringify(["id","B"])));
  for(const s of ["Résumé","","abc","a😀b"]) assert.equal(hexSha256(s),hash(s));
});
test("future submissions queue once, survive interrupted read and a failed atomic write, and replay without duplicates", async()=>{
  const book="fixture-workbook",project="fixture-project",gid=123;
  const cfg={owner:account,service:machine,project,books:[{id:book,tabs:[{id:gid,title:"Live",kind:"regional-current",market:"Fixture"}]}]};
  let stamp="2026-01-01T00:00:00Z";
  const address=["one","First property","New"];
  const initial=[...rowEvidence(gridBlock(makeGrid([header,address]))).rows].map(([k,v])=>[k,v.version]);
  let state=[["asana",project,"","{}"],["sheets",book,String(gid),stamp,JSON.stringify(Object.fromEntries(initial))]];
  const queue=[];
  const wrap=body=>({structuredContent:body,isError:false}), native=d=>({content:[{text:JSON.stringify({data:d})}]});
  let failReads=false,failPacketWrite=false,aclAllowed=true;
  const rows=[header,address],tasks=[];
  const api={
    google_drive_get_profile:async()=>wrap({email:account}),
    google_drive_get_file_metadata:async({fileId})=>wrap(fileId==="queue"?{permissions:[{type:"user",role:"owner",emailAddress:account},{type:"user",role:"reader",emailAddress:aclAllowed?machine:"other@example.test"}]}:{id:book,mime_type:"application/vnd.google-apps.spreadsheet",modified_time:stamp}),
    google_drive_get_spreadsheet_metadata:async({spreadsheet_id})=>wrap({sheets:spreadsheet_id==="queue"?["Configuration","State","Packets"].map((title,sheetId)=>({properties:{title,sheetId}})):[{properties:{title:"Live",sheetId:gid,gridProperties:{rowCount:100,columnCount:3}}}]}),
    google_drive_get_spreadsheet_range:async({sheet_name})=>wrap({values:sheet_name==="State"?JSON.parse(JSON.stringify(state)):[[JSON.stringify(cfg)]]}),
    google_drive_get_spreadsheet_cells:async()=>{if(failReads)throw Error("read unavailable");return wrap({sheets:[{properties:{sheetId:gid},data:[makeGrid(rows)]}]});},
    google_drive_batch_update_spreadsheet:async({requests})=>{
      if(failPacketWrite)throw Error("queue busy");
      for(const r of requests){
        if(r.appendCells)queue.push(...r.appendCells.rows.map(e=>e.values.map(c=>c.userEnteredValue.stringValue)));
        if(r.updateCells){const u=r.updateCells;state[u.start.rowIndex]=u.rows[0].values.map(c=>c.userEnteredValue?.stringValue??"");}
      }
      return wrap({});
    },
    asana_get_me:async()=>native({email:account}),asana_get_tasks:async()=>native(tasks),
    asana_get_task:async({task_id})=>native({...tasks.find(t=>t.gid===task_id),comments:[]}),
    asana_get_attachments:async()=>native([])
  };
  const tools=Object.fromEntries(Object.entries(api).map(([k,v])=>["mcp__codex_apps__"+k,v]));
  const poll=()=>run(tools,"queue","link",account,machine);
  assert.equal((await poll()).failedReads,0);assert.equal(queue.length,0);
  stamp="2026-02-01T00:00:00Z";
  rows.push(["two","Second property","Available"]);
  tasks.push({gid:"task",modified_at:stamp});
  failReads=true;failPacketWrite=true;
  assert.equal((await poll()).failedReads,2);assert.equal(queue.length,0);
  failReads=false;failPacketWrite=false;
  const added=await poll();assert.equal(added.queuedSheets,1);assert.equal(added.queuedAsana,1);
  for(const [id,part,total,system,when,seen,payload] of queue){assert.equal(id,hash(payload));assert.equal(part,"1");assert.equal(total,"1");assert.equal(system,JSON.parse(payload).sourceSystem);assert.ok(when&&seen);}
  assert.equal((await poll()).queuedSheets,0);assert.equal(queue.length,2);
  stamp="2026-03-01T00:00:00Z";
  rows[2][2]="A".repeat(31000)+"😀 lead";
  const revised=await poll();assert.equal(revised.queuedSheets,1);assert.equal(queue.length,4);
  const pair=queue.slice(-2);assert.equal(pair[0][0],hash(pair.map(p=>p[6]).join("")));
  aclAllowed=false;await assert.rejects(poll,/ownership changed/);assert.equal(queue.length,4);
});
