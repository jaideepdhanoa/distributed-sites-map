import assert from "node:assert/strict";
import test from "node:test";
import { sharedAcquisitionTable } from "../../lib/selection/sharedAcquisition";
import type { SelectionRow } from "../../lib/selection/screen";
import { mirrorSharedLayoutHandout, sameHandoutRows } from "../../scripts/shared-layout-handout";

const header = sharedAcquisitionTable([], new URL("https://example.org")).header;

test("shared layout readback preserves numeric cells, unknowns and rounded precision", () => {
  assert.ok(sameHandoutRows([["id",20.10000000000003,0]], [["id",20.1,0,null]]));
  assert.ok(!sameHandoutRows([["id","20.10",0]], [["id",20.1,0,null]]));
  assert.ok(!sameHandoutRows([["id",0]], [["id",null]]));
  assert.ok(!sameHandoutRows([["id"],["stale"]], [["id"]]));
});

test("the handout mirror only creates its own hidden tab and reads its header back", async t => {
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    assert.match(url, /spreadsheets\/fixture-handout[?/:]/);
    if (url.includes(":batchUpdate")) {
      const {requests} = JSON.parse(String(init?.body));
      assert.equal(requests.length, 2);
      const grid = requests[0].addSheet.properties;
      assert.deepEqual([grid.title,grid.hidden], ["App layout data",true]);
      const update = requests[1].updateCells;
      assert.equal(update.range.sheetId,grid.sheetId);
      assert.deepEqual(update.rows[0].values.map((cell:{userEnteredValue:{stringValue:string}}) => cell.userEnteredValue.stringValue), header);
      calls.push("created");
      return Response.json({});
    }
    if (url.includes("values:batchGet")) {
      calls.push("verified");
      return Response.json({valueRanges:[{values:[header]}]});
    }
    calls.push("metadata");
    return Response.json({sheets:[{properties:{sheetId:7,title:"Working notes",gridProperties:{rowCount:100,columnCount:30}}}]});
  });
  await mirrorSharedLayoutHandout("fixture","fixture-handout",[],false);
  assert.deepEqual(calls, ["metadata","created","verified"]);
});

const legacyHeader = header.filter(name => name !== "Higher cost basis");

test("existing handouts keep formula columns, omit the private source and converge in one write", async t => {
  const source = "https://example.test/fixture";
  const row = {id:"PIPE-PHX-9501",city:"PHX",financeVisible:true,pipelineTrack:"charging",name:"Fixture",
    review:{workingLayout:{order:1,source,condition:"Check aisle",retainedCash:0}},visitHold:"Pending visit"} as unknown as SelectionRow;
  let values: unknown[][] = [legacyHeader];
  let writes = 0;
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    if (url.includes(":batchUpdate")) {
      writes++;
      const {requests} = JSON.parse(String(init?.body));
      assert.equal(requests.length, 1);
      const update = requests[0].updateCells;
      assert.equal(update.range.endColumnIndex, 28);
      assert.ok(!String(init?.body).includes(source));
      values = update.rows.map((record: {values: {userEnteredValue?: {stringValue?:string; numberValue?:number}}[]}) =>
        record.values.map(cell => cell.userEnteredValue?.stringValue ?? cell.userEnteredValue?.numberValue ?? null));
      return Response.json({});
    }
    if (url.includes("values:batchGet")) return Response.json({valueRanges:[{values}]});
    return Response.json({sheets:[{properties:{sheetId:4,title:"App layout data",hidden:true,gridProperties:{rowCount:50,columnCount:28}}}]});
  });
  await mirrorSharedLayoutHandout("fixture","fixture-handout",[row],true);
  assert.equal(writes,0);
  await mirrorSharedLayoutHandout("fixture","fixture-handout",[row],false);
  assert.deepEqual(values[0],legacyHeader);
  assert.equal(values[1][17],0);
  assert.equal(values[1][20],"Check aisle");
  assert.equal(values[1][25],null);
  assert.equal(values[1][26],"Pending visit");
  await mirrorSharedLayoutHandout("fixture","fixture-handout",[row],false);
  assert.equal(writes,1);
});

test("the handout mirror preserves an existing visible tab or mismatched header", async t => {
  for (const [hidden, columns] of [[true,["Owner notes"]],[false,header],[false,legacyHeader],[true,legacyHeader.slice().reverse()]] as const) {
    const fetch = t.mock.method(globalThis, "fetch", async (url: string) => {
      assert.ok(!url.includes(":batchUpdate"));
      return url.includes("values:batchGet")
        ? Response.json({valueRanges:[{values:[columns]}]})
        : Response.json({sheets:[{properties:{sheetId:4,title:"App layout data",hidden,gridProperties:{rowCount:50,columnCount:30}}}]});
    });
    await assert.rejects(mirrorSharedLayoutHandout("fixture","fixture-handout",[],false), /expected header/);
    fetch.mock.restore();
  }
});
