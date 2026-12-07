import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import DepotDeskAssessments from "../../app/acquisition/DepotDeskAssessments";
import type { DeskAssessmentView } from "../../lib/acquisition/depotDeskTypes";

test("source review and intake show attributed questions without revealing held material",()=>{
  const render=(assessments:DeskAssessmentView[])=>renderToStaticMarkup(createElement(DepotDeskAssessments,{assessments}));
  const entry:DeskAssessmentView={kind:"source-review",note:"A source describes a gate.",question:"Measure the gate opening.",
    asOf:"2030-01-02",withheld:false,citations:[{label:"Example source",url:"https://example.org/plan"}]};
  assert.equal(render([]),"");
  const visible=render([entry,{...entry,kind:"intake",citations:[{label:"Unsafe locator",url:"javascript:bad()"}]}]);
  for(const text of ["Source review","Referral intake",entry.note!,entry.question,"https://example.org/plan"]) assert.ok(visible.includes(text));
  assert.ok(!visible.includes("Unsafe locator"));
  const held=render([{...entry,withheld:true}]);
  assert.ok(held.includes(entry.question));
  assert.ok(held.includes("unavailable under current access"));
  for(const hidden of [entry.note!,entry.citations[0].url,entry.citations[0].label]) assert.ok(!held.includes(hidden));
});
