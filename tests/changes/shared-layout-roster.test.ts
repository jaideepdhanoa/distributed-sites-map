import assert from "node:assert/strict";
import test from "node:test";
import { checkRosterReadback, readHandoutStructure, readRosterRows, rosterChanges, type SharedRoster } from "../../scripts/shared-layout-roster";

import { handoutLayoutTable } from "../../scripts/shared-layout-handout";
import { sharedAcquisitionTable } from "../../lib/selection/sharedAcquisition";
import type { SelectionRow } from "../../lib/selection/screen";

test("external handout cells omit private sources while retaining the native column order", () => {
  const source = "https://example.test/inbox/fixture";
  const row = {id:"PIPE-PHX-9501",city:"PHX",financeVisible:true,pipelineTrack:"charging",name:"Fixture",
    review:{workingLayout:{order:1,source}}} as unknown as SelectionRow;
  const internal = sharedAcquisitionTable([row],new URL("https://distributedsites.com"));
  const handout = handoutLayoutTable([row]);
  const sourceColumn = internal.header.indexOf("Source URL");
  assert.equal(internal.rows[0][sourceColumn],source);
  assert.deepEqual(handout.header,internal.header);
  assert.deepEqual(handout.rows[0],internal.rows[0].map((v,i)=>i===sourceColumn ? null : v));
});

const roster:SharedRoster = {name:"SharedLayoutSites", namedRangeId:"fixture", capacity:30,
  range:{sheetId:3,startRowIndex:4,endRowIndex:7,startColumnIndex:0,endColumnIndex:14}};
const site = (id:string, hidden=false) => ({id,hidden,template:true,
  human:[{userEnteredValue:{numberValue:10},note:"Date source"},{userEnteredValue:{stringValue:id+" note"},note:"Notes source"}]});
const [a,b,c,d] = ["PIPE-XYZ-9501","PIPE-XYZ-9502","PIPE-XYZ-9503","PIPE-XYZ-9504"];
const original = [site(a),site(b),site(c,true)];

test("adds a new site, moves complete rows, and archives removed sites without writing the human columns", () => {
  const delta = rosterChanges(roster,original,[c,d,a]);
  assert.deepEqual(delta.desired,[c,d,a,b]);
  assert.equal(delta.newEnd,8);
  assert.deepEqual(delta.requests, [
    {insertDimension:{range:{sheetId:3,dimension:"ROWS",startIndex:7,endIndex:8},inheritFromBefore:true}},
    ...[[0,14,"PASTE_FORMAT"],[0,14,"PASTE_DATA_VALIDATION"],[0,10,"PASTE_FORMULA"],[13,14,"PASTE_FORMULA"]].map(([c1,c2,type])=>({
      copyPaste:{source:{sheetId:3,startRowIndex:4,endRowIndex:5,startColumnIndex:c1,endColumnIndex:c2},
        destination:{sheetId:3,startRowIndex:7,endRowIndex:8,startColumnIndex:c1,endColumnIndex:c2},pasteType:type},
    })),
    {updateCells:{range:{sheetId:3,startRowIndex:7,endRowIndex:8,startColumnIndex:12,endColumnIndex:13},fields:"userEnteredValue",
      rows:[{values:[{userEnteredValue:{stringValue:d}}]}]}},
    {moveDimension:{source:{sheetId:3,dimension:"ROWS",startIndex:6,endIndex:7},destinationIndex:4}},
    {moveDimension:{source:{sheetId:3,dimension:"ROWS",startIndex:7,endIndex:8},destinationIndex:5}},
    {updateNamedRange:{namedRange:{namedRangeId:"fixture",range:{...roster.range,endRowIndex:8}},fields:"range"}},
    {updateDimensionProperties:{range:{sheetId:3,dimension:"ROWS",startIndex:4,endIndex:7},properties:{hiddenByUser:false},fields:"hiddenByUser"}},
    {updateDimensionProperties:{range:{sheetId:3,dimension:"ROWS",startIndex:7,endIndex:8},properties:{hiddenByUser:true},fields:"hiddenByUser"}},
  ]);
  const rows = [site(c),{...site(d),human:[{},{}]},site(a),site(b,true)];
  checkRosterReadback(original,rows,delta.desired,3);
  assert.throws(()=>checkRosterReadback(original,[{...rows[0],human:original[1].human},...rows.slice(1)],delta.desired,3));
  const resized = {...roster,range:{...roster.range,endRowIndex:8}};
  assert.deepEqual(rosterChanges(resized,rows,[c,d,a]).requests,[]);
  const restored = rosterChanges(resized,rows,[b,c,d,a]);
  assert.deepEqual(restored.desired,[b,c,d,a]);
  assert.deepEqual(restored.requests.map(r=>Object.keys(r)[0]),["moveDimension","updateNamedRange","updateDimensionProperties"]);
});

test("hides or restores a trailing site even when its physical order does not change", () => {
  const removed = rosterChanges(roster,original,[a]);
  assert.deepEqual(removed.requests,[{updateDimensionProperties:{range:{sheetId:3,dimension:"ROWS",startIndex:5,endIndex:7},
    properties:{hiddenByUser:true},fields:"hiddenByUser"}}]);
  assert.deepEqual(rosterChanges(roster,original,[a,b,c]).requests,[{updateDimensionProperties:{
    range:{sheetId:3,dimension:"ROWS",startIndex:4,endIndex:7},properties:{hiddenByUser:false},fields:"hiddenByUser"}}]);
  assert.throws(()=>rosterChanges(roster,original.map(r=>({...r,template:false})),[d]), /formula template/);
  assert.throws(()=>rosterChanges(roster,original,[a,a]), /Duplicate site/);
});

test("resolves the opt-in named range and reads the two human columns by literal site ID",async t=>{
  const cells = Array.from({length:14},()=>({userEnteredValue:{formulaValue:"=ROW()"}} as object));
  cells[10]={userEnteredValue:{numberValue:12},note:"Date origin"};
  cells[11]={userEnteredValue:{stringValue:"On site note"}};
  cells[12]={userEnteredValue:{stringValue:a}};
  t.mock.method(globalThis,"fetch",async (url:string)=>{
    if (url.includes("ranges=")) return Response.json({sheets:[{properties:{sheetId:3},
      data:[{startRow:4,rowData:[{values:cells}],rowMetadata:[{hiddenByUser:true}]}]}]});
    return Response.json({namedRanges:[{...roster,range:{...roster.range,endRowIndex:5}}],sheets:[{properties:{
      sheetId:3,title:"Acquisition visits",gridProperties:{rowCount:30,columnCount:18}}}]});
  });
  const setup=await readHandoutStructure("fixture","fixture");
  assert.ok(setup.roster);
  const rows=await readRosterRows("fixture","fixture",setup.roster.range);
  assert.deepEqual(rows,[{id:a,template:true,hidden:true,human:[cells[10],cells[11]]}]);
});
