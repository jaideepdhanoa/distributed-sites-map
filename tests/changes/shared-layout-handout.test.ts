import assert from "node:assert/strict";
import test from "node:test";
import { sharedAcquisitionTable } from "../../lib/selection/sharedAcquisition";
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

test("the handout mirror preserves an existing visible tab or mismatched header", async t => {
  for (const hidden of [true,false]) {
    const fetch = t.mock.method(globalThis, "fetch", async (url: string) => {
      assert.ok(!url.includes(":batchUpdate"));
      return url.includes("values:batchGet")
        ? Response.json({valueRanges:[{values:[hidden ? ["Owner notes"] : header]}]})
        : Response.json({sheets:[{properties:{sheetId:4,title:"App layout data",hidden,gridProperties:{rowCount:50,columnCount:30}}}]});
    });
    await assert.rejects(mirrorSharedLayoutHandout("fixture","fixture-handout",[],false), /expected header/);
    fetch.mock.restore();
  }
});
