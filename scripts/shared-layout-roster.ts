import { sheetsFetch } from "../lib/changes/sheetTable";

const visibleTab = "Acquisition visits";
const rosterName = "SharedLayoutSites";
type Range = {sheetId:number; startRowIndex:number; endRowIndex:number; startColumnIndex:number; endColumnIndex:number};
type Grid = {sheetId:number; title:string; hidden?:boolean; gridProperties:{rowCount:number; columnCount:number}};
type Named = {namedRangeId:string; name:string; range:Range};
type Value = {stringValue?:string; numberValue?:number; formulaValue?:string; boolValue?:boolean};
type Cell = {userEnteredValue?:Value; note?:string};
type ManagedRow = {id:string; hidden:boolean; human:Cell[]; template:boolean};
export type SharedRoster = Named & {capacity:number};

export async function readHandoutStructure(token:string, destination:string) {
  const fields = "namedRanges(namedRangeId,name,range),sheets(properties(sheetId,title,hidden,gridProperties(rowCount,columnCount)))";
  const response = await sheetsFetch(`https://sheets.googleapis.com/v4/spreadsheets/${destination}?`+new URLSearchParams({fields}),
    {headers:{Authorization:`Bearer ${token}`}});
  if (!response.ok) throw Error("Could not read the handout structure.");
  const body = await response.json() as {namedRanges?:Named[]; sheets?:{properties:Grid}[]};
  const grids = (body.sheets??[]).map(s=>s.properties);
  const named = body.namedRanges?.find(n=>n.name.toLowerCase()===rosterName.toLowerCase());
  if (!named) return {grids};
  const range = named.range;
  const grid = grids.find(g=>g.title===visibleTab && g.sheetId===range.sheetId);
  if (!grid || !named.namedRangeId || (range.startColumnIndex??0)!==0 || range.endColumnIndex!==14 ||
    !Number.isInteger(range.startRowIndex) || range.startRowIndex<1 || !Number.isInteger(range.endRowIndex) ||
    range.endRowIndex<=range.startRowIndex || range.endRowIndex>grid.gridProperties.rowCount) {
    throw Error("SharedLayoutSites must cover the data rows A:N on Acquisition visits.");
  }
  return {grids, roster:{...named, capacity:grid.gridProperties.rowCount}};
}

export async function readRosterRows(token:string, destination:string, range:Range):Promise<ManagedRow[]> {
  const params = new URLSearchParams({ranges:`'${visibleTab}'!A${range.startRowIndex+1}:N${range.endRowIndex}`,
    fields:"sheets(properties(sheetId),data(startRow,rowMetadata(hiddenByUser),rowData(values(userEnteredValue,note))))"});
  const response = await sheetsFetch(`https://sheets.googleapis.com/v4/spreadsheets/${destination}?${params}`,
    {headers:{Authorization:`Bearer ${token}`}});
  if (!response.ok) throw Error("Could not read the shared roster rows.");
  const body = await response.json() as {sheets?:{properties:{sheetId:number};
    data?:{startRow?:number;rowData?:{values?:Cell[]}[];rowMetadata?:{hiddenByUser?:boolean}[]}[]}[]};
  const data = body.sheets?.find(s=>s.properties.sheetId===range.sheetId)?.data?.[0];
  if (!data || data.startRow!==range.startRowIndex || data.rowData?.length!==range.endRowIndex-range.startRowIndex)
    throw Error("Incomplete shared roster read.");
  const rows = data.rowData.map((row,i) => {
    const cells = row.values??[];
    const id = cells[12]?.userEnteredValue?.stringValue??"";
    if (!/^PIPE-[A-Z]{3}-\d{4,}$/.test(id)) throw Error("Each shared roster row needs a literal site ID in column M.");
    const template = [0,1,2,3,4,5,6,7,8,9,13].every(col=>!!cells[col]?.userEnteredValue?.formulaValue);
    return {id,hidden:data.rowMetadata?.[i]?.hiddenByUser===true,template,human:[cells[10]??{},cells[11]??{}]};
  });
  if (new Set(rows.map(r=>r.id)).size!==rows.length) throw Error("Duplicate site ID in shared roster.");
  return rows;
}

export function rosterChanges(roster:SharedRoster, previous:ManagedRow[], active:string[]) {
  const {sheetId,startRowIndex:start,endRowIndex:end} = roster.range;
  const existing = previous.map(r=>r.id);
  const known = new Set(existing);
  const activeSet = new Set(active);
  if (activeSet.size!==active.length) throw Error("Duplicate site in current acquisition review.");
  const desired = [...active,...existing.filter(id=>!activeSet.has(id))];
  const additions = active.filter(id=>!known.has(id));
  const newEnd = start+desired.length;
  const requests:object[]=[];
  const dim = (from:number,to:number) => ({sheetId,dimension:"ROWS",startIndex:from,endIndex:to});
  const range = (r1:number,r2:number,c1:number,c2:number) =>
    ({sheetId,startRowIndex:r1,endRowIndex:r2,startColumnIndex:c1,endColumnIndex:c2});
  if (additions.length) {
    const templateIndex = previous.findIndex(r=>r.template && !r.hidden);
    const source = templateIndex < 0 ? previous.findIndex(r=>r.template) : templateIndex;
    if (source < 0) throw Error("New roster sites need a formula template in A:J and N.");
    if (end === roster.capacity) {
      requests.push({appendDimension:{sheetId,dimension:"ROWS",length:additions.length}});
    } else {
      if (newEnd > roster.capacity) requests.push({appendDimension:{sheetId,dimension:"ROWS",length:newEnd-roster.capacity}});
      requests.push({insertDimension:{range:dim(end,newEnd),inheritFromBefore:true}});
    }
    const copy = (c1:number,c2:number,pasteType:string) => ({copyPaste:{source:range(start+source,start+source+1,c1,c2),
      destination:range(end,newEnd,c1,c2),pasteType}});
    requests.push(copy(0,14,"PASTE_FORMAT"),copy(0,14,"PASTE_DATA_VALIDATION"),copy(0,10,"PASTE_FORMULA"),copy(13,14,"PASTE_FORMULA"));
    requests.push({updateCells:{range:range(end,newEnd,12,13),fields:"userEnteredValue",
      rows:additions.map(id=>({values:[{userEnteredValue:{stringValue:id}}]}))}});
  }
  const ordering = [...existing,...additions];
  for (const [to,id] of desired.entries()) {
    if (ordering[to]===id) continue;
    const from=ordering.indexOf(id,to+1);
    requests.push({moveDimension:{source:dim(start+from,start+from+1),destinationIndex:start+to}});
    ordering.splice(to,0,...ordering.splice(from,1));
  }
  const moved = requests.length>0;
  if (moved) requests.push({updateNamedRange:{namedRange:{namedRangeId:roster.namedRangeId,range:range(start,newEnd,0,14)},fields:"range"}});
  const updateVisibility = (from:number,to:number,hidden:boolean) => {
    if (from < to && (moved || previous.slice(from-start,to-start).some(row=>row.hidden!==hidden))) {
      requests.push({updateDimensionProperties:{range:dim(from,to),properties:{hiddenByUser:hidden},fields:"hiddenByUser"}});
    }
  };
  updateVisibility(start,start+active.length,false);
  updateVisibility(start+active.length,newEnd,true);
  return {requests, desired, newEnd};
}

export function checkRosterReadback(before:ManagedRow[], after:ManagedRow[], desired:string[], activeCount:number) {
  const old = new Map(before.map(r=>[r.id,r.human]));
  if (after.length!==desired.length || after.some((row,i)=>{
    const paired = old.get(row.id);
    return row.id!==desired[i] || row.hidden!==(i>=activeCount) ||
      (paired ? !paired.every((cell,j)=>{
        const prior=cell.userEnteredValue, next=row.human[j]?.userEnteredValue;
        // Sheets relocates references in human-entered formulas when their rows move.
        return cell.note===row.human[j]?.note && (prior?.formulaValue ? !!next?.formulaValue : JSON.stringify(prior)===JSON.stringify(next));
      }) : row.human.some(cell=>cell.userEnteredValue || cell.note) || !row.template);
  })) throw Error("Shared roster order, visibility, or site-bound dates and notes changed during readback.");
}
