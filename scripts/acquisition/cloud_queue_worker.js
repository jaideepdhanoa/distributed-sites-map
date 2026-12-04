// Portable Work Mode body. Pinned operator parameters: queueId, linkId, owner and reader.
// cloud_queue_rows.js is included as reviewed source in the scheduled run.
const call=async (name,args)=>{
  const r=await tools["mcp__codex_apps__"+name](args);
  if(r.isError)throw Error("Connected read or write failed.");
  const d=r.structuredContent||JSON.parse(r.content[0].text);
  if(d.error)throw Error("Connector returned an error.");
  return d;
};
const drive=(name,args)=>call("google_drive_"+name,{...args,link_id:linkId});
const asana=async(name,args)=>{
  const r=await tools["mcp__codex_apps__asana_"+name](args);
  if(r.isError)throw Error("Asana unavailable.");
  const out=JSON.parse(r.content[0].text);
  if(!("data" in out))throw Error("Project response incomplete.");
  return out;
};
async function checkAccess() {
  const acl=await drive("get_file_metadata",{fileId:queueId,fields:"id,shared,permissions(type,role,emailAddress),capabilities(canShare)"});
  const perms=acl.permissions||[];
  if(perms.length!==2 || !perms.every(p=>p.type==="user") ||
    !perms.some(p=>p.role==="owner"&&p.emailAddress===owner) ||
    !perms.some(p=>p.role==="reader"&&p.emailAddress===reader))throw Error("Queue ownership changed.");
}
const profile=await drive("get_profile",{});
if(profile.email!==owner)throw Error("Incorrect Google account.");
await checkAccess();
const meta=await drive("get_spreadsheet_metadata",{spreadsheet_id:queueId});
const ids=Object.fromEntries(meta.sheets.map(s=>[s.properties.title,s.properties.sheetId]));
if(!["Configuration","State","Packets"].every(t=>typeof ids[t]==="number"))throw Error("Missing queue tab.");
async function values(name,range){
  const r=await drive("get_spreadsheet_range",{spreadsheet_id:queueId,sheet_name:name,range,value_render_option:"UNFORMATTED_VALUE"});
  if(!Array.isArray(r.values))throw Error("Missing checkpoint values.");
  return r.values;
}
const cfg=JSON.parse((await values("Configuration","A1:A1"))[0][0]);
if(cfg.owner!==owner || cfg.service!==reader)throw Error("Unexpected register.");
const stateRows=await values("State","A1:Z200");
const stateMap=new Map(stateRows.map((row,i)=>[[row[0],row[1],row[2]||""].join("|"),{row,index:i}]));
const cell=value=>({userEnteredValue:{stringValue:String(value)}});
const observedAt=new Date().toISOString();
const summary={projects:0,tasks:0,workbooks:cfg.books.length,unchangedBooks:0,checkedTabs:0,queuedAsana:0,queuedSheets:0,
  missingRows:0,conflictingKeys:0,failedReads:0,privateQueue:true};
function chunks(str,max){
  const arr=[];
  for(let i=0;i<str.length;){
    let j=Math.min(i+max,str.length);
    if(j<str.length&&str.charCodeAt(j-1)>=0xD800&&str.charCodeAt(j-1)<=0xDBFF)j--;
    arr.push(str.slice(i,j));i=j;
  }
  return arr;
}
function packetRows(packet){
  const body=JSON.stringify(packet), id=hexSha256(body);
  const pieces=chunks(body,30000);
  return pieces.map((chunk,i)=>[id,i+1,pieces.length,packet.sourceSystem,packet.sourceUpdatedAt,packet.observedAt,chunk]);
}
async function writeCheckpoints(updates,packets){
  if(!updates.length&&!packets.length)return;
  await checkAccess();
  const versions=await values("State","A1:Z200");
  for(const update of updates){
    if(JSON.stringify(versions[update.index])!==JSON.stringify(update.expected))throw Error("Checkpoint advanced concurrently.");
  }
  const req=[];
  const output=packets.flatMap(packetRows);
  if(output.length)req.push({appendCells:{sheetId:ids.Packets,rows:output.map(row=>({values:row.map(cell)})),fields:"userEnteredValue"}});
  for(const {index,row,expected} of updates){
    const width=Math.max(expected.length,row.length);
    if(width>26)throw Error("Checkpoint exceeds bounded capacity.");
    const full=Array.from({length:width},(_,i)=>i<row.length?cell(row[i]):{});
    req.push({updateCells:{start:{sheetId:ids.State,rowIndex:index,columnIndex:0},
      rows:[{values:full}],fields:"userEnteredValue"}});
  }
  await drive("batch_update_spreadsheet",{spreadsheet_id:queueId,requests:req});
}
try{
  const me=(await asana("get_me",{})).data;
  if(me.email!==owner)throw Error("Incorrect Asana account.");
  const s=stateMap.get("asana|"+cfg.project+"|"),before=JSON.parse(s.row[3]);
  const after={...before},items=[];
  let offset;
  do{
    const p=await asana("get_tasks",{project:cfg.project,completed_since:"1970-01-01T00:00:00Z",
      limit:100,opt_fields:"gid,modified_at",...(offset?{offset}:{})});
    items.push(...p.data);offset=p.next_page?.offset;
  }while(offset);
  summary.projects=1;summary.tasks=items.length;
  const packets=[];
  for(const item of items){
    if(before[item.gid]===item.modified_at)continue;
    try {
      const task=(await asana("get_task",{task_id:item.gid,comment_limit:50})).data;
      if(task.gid!==item.gid || task.modified_at!==item.modified_at || !Array.isArray(task.comments) || task.comments.length>=50)throw Error("Incomplete task or discussion.");
      const attachments=[];let cursor;
      do{
        const links=await asana("get_attachments",{parent:task.gid,limit:100,...(cursor?{offset:cursor}:{})});
        attachments.push(...links.data);cursor=links.next_page?.offset;
      }while(cursor);
      packets.push({v:1,sourceSystem:"asana",projectId:cfg.project,task:{...task,attachments},sourceUpdatedAt:task.modified_at,observedAt});
      after[task.gid]=task.modified_at;
    } catch {summary.failedReads++;}
  }
  if(packets.length){
    await writeCheckpoints([{index:s.index,expected:s.row,row:["asana",cfg.project,"",JSON.stringify(after)]}],packets);
    summary.queuedAsana=packets.length;
  }
}catch{summary.failedReads++;}
async function modified(id){
  const f=await drive("get_file_metadata",{fileId:id,fields:"id,mimeType,modifiedTime,trashed",supportsAllDrives:true});
  const when=f.modified_time||f.modifiedTime;
  if(f.id!==id || (f.mime_type||f.mimeType)!=="application/vnd.google-apps.spreadsheet" || f.trashed || !when)throw Error("Invalid source workbook.");
  return when;
}
for(const book of cfg.books){
  try {
    const version=await modified(book.id);
    const wanted=book.tabs.map(tab=>({tab,state:stateMap.get(["sheets",book.id,String(tab.id)].join("|"))}));
    if(wanted.every(t=>t.state.row[3]===version)){summary.unchangedBooks++;continue;}
    const source=await drive("get_spreadsheet_metadata",{spreadsheet_id:book.id});
    const indexes=new Map(source.sheets.map(s=>[String(s.properties.sheetId),s.properties]));
    const packets=[],updates=[];
    for(const {tab,state} of wanted){
      if(state.row[3]===version)continue;
      const p=indexes.get(String(tab.id));
      if(!p || p.title!==tab.title || !p.gridProperties)throw Error("Registered tab changed.");
      const range="'"+p.title.replaceAll("'","''")+"'!A1:"+columnName(p.gridProperties.columnCount)+p.gridProperties.rowCount;
      const cells=await drive("get_spreadsheet_cells",{spreadsheet_id:book.id,ranges:[range],
        cell_fields:"formattedValue,effectiveValue,userEnteredValue,hyperlink,note,textFormatRuns(startIndex,format(link)),chipRuns,userEnteredFormat(textFormat(link))"});
      const sh=cells.sheets.find(s=>String(s.properties.sheetId)===String(tab.id));
      if(!sh || !Array.isArray(sh.data))throw Error("Incomplete tab capture.");
      const result=rowEvidence(gridBlock(sh.data[0]||{}));
      const before=Object.assign({},...state.row.slice(4).filter(Boolean).map(JSON.parse)),after={...before};
      summary.checkedTabs++;
      summary.conflictingKeys+=result.conflicts.size;
      summary.missingRows+=Object.keys(before).filter(k=>!result.rows.has(k)&&!result.conflicts.has(k)).length;
      for(const [key,data] of result.rows){
        if(data.version===before[key])continue;
        const {version:rowHash,...evidence}=data;
        packets.push({v:1,sourceSystem:"sheets",sourceUpdatedAt:version,observedAt,market:tab.market,
          sheet:{spreadsheetId:book.id,sheetId:tab.id,sheetTitle:p.title,kind:tab.kind,
            sheetUrl:"https://docs.google.com/spreadsheets/d/"+book.id+"/edit#gid="+tab.id},...evidence});
        after[key]=rowHash;
      }
      const pairs=Object.entries(after), cols=[];
      for(let j=0;j<pairs.length;j+=120)cols.push(JSON.stringify(Object.fromEntries(pairs.slice(j,j+120))));
      updates.push({index:state.index,expected:state.row,row:["sheets",book.id,String(tab.id),version,...(cols.length?cols:["{}"])]});
    }
    if(await modified(book.id)!==version)throw Error("Workbook changed during capture.");
    await writeCheckpoints(updates,packets);
    summary.queuedSheets+=packets.length;
  } catch {summary.failedReads++;}
}
return summary;
