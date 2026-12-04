import assert from "node:assert/strict";
import test from "node:test";
import { decisionReportCsv, periodDecisions } from "../../lib/acquisition/periodReport";
import type { AcquisitionSite } from "../../lib/acquisition/serverTypes";

test("period report preserves reversals, UTC boundaries, example exclusions and export-safe source text", () => {
  const included = {
    id:"one", name:"  =example", market:"Region", recordKind:"lead",
    history:["2026-03-01T22:30:00-05:00","2026-03-02T16:00:00Z","2026-03-03T04:00:00Z"].map((at,index)=>({
      version:index+1, decision:index ? "hold" : "pursue", reason:'Source says "review"', owner:null, dueDate:null, nextStep:"Verify", actor:"reviewer", at
    }))
  } as AcquisitionSite;
  const sites:AcquisitionSite[] = [included, {...included, id:"demo",recordKind:"example"}, {...included,id:"other",market:"Second"}];
  const selected = periodDecisions(sites,"2026-03-02","2026-03-02","Region");
  assert.deepEqual(selected.map(e=>e.version), [2,1]);
  assert.match(decisionReportCsv(selected), /"'  =example"/);
  assert.match(decisionReportCsv(selected), /"Source says ""review"""/);
  assert.deepEqual(periodDecisions(sites,"2026-04-01","2026-03-01",""), []);
});
