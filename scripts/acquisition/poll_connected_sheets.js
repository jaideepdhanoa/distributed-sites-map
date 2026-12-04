// The scheduler provides the pinned, private-account connector and host packet transport.
const config = await host("settings");
async function read(action, args) {
  const response = await tools["mcp__codex_apps__google_drive_" + action]({...args, link_id:config.link});
  if(response.isError) throw Error("Drive read failed.");
  const body = response.structuredContent || JSON.parse(response.content[0].text);
  if(body.error) throw Error("Drive read failed.");
  return body;
}
const profile = await read("get_profile",{});
if(!profile.email || profile.email.toLowerCase() !== config.account.toLowerCase()) throw Error("Unexpected Drive account.");
const modified = async id => {
  const file = await read("get_file_metadata",{fileId:id,fields:"id,modifiedTime,mimeType,trashed",supportsAllDrives:true});
  if(file.id !== id || file.trashed || (file.mime_type || file.mimeType) !== "application/vnd.google-apps.spreadsheet" || !(file.modified_time || file.modifiedTime)) throw Error("Unexpected registered workbook.");
  return file.modified_time || file.modifiedTime;
};
const columnName = n => {
  let result = "";
  while(n > 0) {n--; result=String.fromCharCode(65+n%26)+result; n=Math.floor(n/26);}
  return result;
};
const health = {workbooks:config.books.length,unchanged:0,captured:0,newRevisions:0,missing:0,review:0,failed:0};
for(const book of config.books) {
  try {
    const version = await modified(book);
    const packet = {book,version,account:profile.email};
    const work = await host("plan",packet);
    if(!work.changed) {health.unchanged++; continue;}
    const metadata = await read("get_spreadsheet_metadata",{spreadsheet_id:book});
    const byId = new Map(metadata.sheets.map(s => [String(s.properties.sheetId),s.properties]));
    const tabs = [];
    for(const tab of work.tabs) {
      const properties = byId.get(String(tab.id));
      if(!properties || properties.title!==tab.title || !properties.gridProperties) throw Error("Changed registered tab.");
      const {rowCount,columnCount} = properties.gridProperties;
      const range = "'"+properties.title.replaceAll("'","''")+"'!A1:"+columnName(columnCount)+rowCount;
      const result = await read("get_spreadsheet_cells",{spreadsheet_id:book,ranges:[range],
        cell_fields:"formattedValue,effectiveValue,userEnteredValue,hyperlink,note,textFormatRuns(startIndex,format(link)),chipRuns,userEnteredFormat(textFormat(link))"});
      const sheet=result.sheets.find(s=>s.properties.sheetId===properties.sheetId);
      if(!sheet || !Array.isArray(sheet.data)) throw Error("Incomplete sheet read.");
      tabs.push({properties,range,grid:sheet.data[0]||{}});
    }
    const result=await host("commit",{...packet,before:work.before,verifiedVersion:await modified(book),
      capturedAt:new Date().toISOString(),title:metadata.properties.title,locale:metadata.properties.locale,
      timeZone:metadata.properties.timeZone,tabs});
    health.captured++;
    for(const field of ["newRevisions","missing","review"]) health[field]+=result[field]||0;
  } catch {health.failed++;}
}
return await host("health",health);
