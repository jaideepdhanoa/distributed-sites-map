import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import DepotDocumentGap from "../../app/acquisition/DepotDocumentGap";
import type { DepotDocumentView } from "../../lib/acquisition/depotDocuments";

const doc:DepotDocumentView={
  id:"d",siteId:"offer",resultId:"version",title:"Plan",origin:"source",matchBasis:null,status:"extracted",
  reason:null,sourceDate:null,sourceHref:null,documentHref:null,premises:"Unit A",sourceLabel:"Sample",revision:"1",
  rightsBasis:null,pages:[{page:1,width:10,height:10,source:"text",match:"matched",imageHref:null,regions:[]}],
};

test("missing evidence routes to the selected offer and asks for source material for its reported uses",()=>{
  const render=(documents:DepotDocumentView[],uses:string[])=>renderToStaticMarkup(createElement(DepotDocumentGap,{siteId:"offer",documents,uses}));
  const empty=render([],["Pit stop","Service center","Parking"]);
  for(const needed of ["equipment clearance","bay dimensions","spaces allocated to the fleet"]) assert.ok(empty.includes(needed));
  assert.ok(empty.includes("/properties/offer?section=history"));
  assert.ok(empty.includes("#property-use-assessments"));
  assert.ok(render([{...doc,siteId:"other"}],[]).includes("offered suite, lot or building"));
  assert.ok(!render([{...doc,siteId:"other"}],[]).includes("/properties/other"));
  const pending=render([{...doc,status:"queued",pages:[]}],["Pit stop"]);
  assert.ok(pending.includes("pending for this offer"));
  assert.ok(!pending.includes("Request a dated plan"));
  assert.match(render([doc],["Parking"]),/No matched flyer page/);
  assert.match(render([{...doc,rightsBasis:"Source review"}],["Parking"]),/Check the original for drawings/);
});
