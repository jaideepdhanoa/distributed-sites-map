import test from "node:test";
import assert from "node:assert/strict";
import { sharedAcquisitionCsv, sharedAcquisitionRows, sharedAcquisitionTable } from "../../lib/selection/sharedAcquisition";
import type { SelectionRow } from "../../lib/selection/screen";

const site = {
  id:"PIPE-PHX-9110", city:"PHX", name:"Sample courtyard", financeVisible:true, pipelineTrack:"charging", mapped:true,
  charging:{workingLayout:{
    order:2, status:"priced", support:"conditional", drawingAvailable:true, reason:"Shared access to confirm", parts:[{area:"court", stalls:7}],
    mixId:"court A+B", stalls:7, price:123456, baseUtility:100000, higherUtility:null, baseCost:14.3217, higherCost:null, benchmark:19.876,
    retainedCash:0, conversionCost:0, annualDisplaced:0, condition:"Confirm shared access", source:"https://example.test/review", asOf:"2026-12-01",
    supportedStalls:0, layoutRevision:"v3",
  }},
} as unknown as SelectionRow;
const url = new URL("https://example.test/selection-review?view=shared");

test("shared review and export use the same current drawing, terms, reviewed order and status",()=>{
  const pending={...site,id:"PIPE-PHX-9111",review:{workingLayout:{...site.charging!.workingLayout,order:1}},charging:undefined} as unknown as SelectionRow;
  const rows=[site,pending,{...site,id:"PIPE-LAS-9112",financeVisible:false},{...site,id:"PIPE-LAS-9113",pipelineTrack:"service" as const}];
  assert.deepEqual(sharedAcquisitionRows(rows,url.searchParams).map(s=>s.row.id),[pending.id,site.id]);
  const table=sharedAcquisitionTable(rows,url);
  const [blocked,priced]=table.rows.map(line=>Object.fromEntries(table.header.map((key,i)=>[key,line[i]])));
  assert.equal(blocked.Status,"needs-review");
  assert.equal(blocked["Filed stalls"],7);
  assert.equal(blocked["Drawn stalls"],null);
  assert.equal(blocked["Base cost per charge"],null);
  assert.equal(blocked["Drawing URL"],null);
  const drawing = new URL(String(priced["Drawing URL"]));
  assert.equal(drawing.origin,"https://example.test");
  assert.equal(drawing.searchParams.get("spaceSite"),site.id);
  assert.equal(drawing.searchParams.get("mix"),"court A+B");
  assert.equal(drawing.searchParams.get("city"),site.city);
  assert.equal(drawing.searchParams.get("spaceRevision"),"v3");
  assert.equal(priced["Drawn stalls"],7);
  assert.equal(priced["Base cost per charge"],14.32);
  assert.equal(priced["Supported stalls"],0);
  assert.equal(priced["Higher cost per charge"],null);
  assert.equal(priced["Site URL"],"https://distributedsites.com/?site="+site.id);
  assert.equal(sharedAcquisitionTable(rows,new URL("?scope=PIPE-PHX-9111",url)).rows.length,1);
});

test("an unpriced current drawing remains available, with costs withheld",()=>{
  const working={...site.charging!.workingLayout!,status:"needs-review",reason:"Charging volume needed",baseCost:null,higherCost:null};
  const input={...site,charging:{...site.charging,workingLayout:working}} as unknown as SelectionRow;
  const {header,rows}=sharedAcquisitionTable([input],url);
  assert.ok(rows[0][header.indexOf("Drawing URL")]);
  assert.equal(rows[0][header.indexOf("Drawn stalls")],7);
  assert.equal(rows[0][header.indexOf("Base cost per charge")],null);
});

const parseCsv = (csv: string) => csv.replace(/^\uFEFF/,"").trim().split("\r\n").map(line => {
  const cells: string[] = []; let cell = ""; let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) { if (ch === '"' && line[i+1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch; }
    else if (ch === '"') quoted = true; else if (ch === ",") { cells.push(cell); cell = ""; } else cell += ch;
  }
  cells.push(cell); return cells;
});

test("the higher cost column carries the +50% estimate with a basis label beside it",()=>{
  const base = site.charging!.workingLayout!;
  const estimated = {...site, id:"PIPE-MIA-9120", charging:{workingLayout:{...base, higherUtility:null, higherCost:17.2123, higherEstimated:true}}} as unknown as SelectionRow;
  const filed = {...site, id:"PIPE-PHX-9121", charging:{workingLayout:{...base, higherUtility:150000, higherCost:20.5912, higherEstimated:false}}} as unknown as SelectionRow;
  const unpriced = {...site, id:"PIPE-PHX-9122", charging:{workingLayout:{...base, status:"needs-review", baseCost:null, higherCost:null, higherEstimated:true}}} as unknown as SelectionRow;
  const [header, ...rows] = parseCsv(sharedAcquisitionCsv([estimated,filed,unpriced], url));
  const at = (name: string) => header.indexOf(name);
  assert.equal(at("Higher cost basis"), at("Higher cost per charge") + 1);
  assert.equal(header[at("Base cost per charge") + 1], "Higher cost per charge");
  const byId = Object.fromEntries(rows.map(r => [r[at("Site ID")], r]));
  assert.equal(byId[estimated.id][at("Higher cost per charge")], "17.21");
  assert.equal(byId[estimated.id][at("Higher cost basis")], "+50% estimate");
  assert.equal(byId[filed.id][at("Higher cost per charge")], "20.59");
  assert.equal(byId[filed.id][at("Higher cost basis")], "Filed");
  assert.equal(byId[unpriced.id][at("Higher cost per charge")], "");
  assert.equal(byId[unpriced.id][at("Higher cost basis")], "");
  assert.equal(byId[estimated.id][at("Base cost per charge")], "14.32");
});
