import assert from "node:assert/strict";
import test from "node:test";
import type { FieldVisit } from "../../lib/selection/fieldVisit";
import type { OpportunitySite } from "../../lib/selection/opportunity";
import { nextDecision } from "../../lib/selection/opportunityDisplay";
import type { SelectionRow } from "../../lib/selection/screen";
import { savedVisitCase, visitCandidates, visitGate } from "../../lib/selection/visitShortlist";

const sheet = "https://docs.google.com/spreadsheets/d/example/edit#gid=1&range=A2";
const field: FieldVisit = {
  sourceUrl:sheet, sourceRow:2, name:"Example wash", market:"Phoenix", priority:"Check the service area",
  decision:"Visit", preferredDate:"2026-12-10", confirmedDate:null, note:null, bookingStatus:null, bookingCondition:null,
  askingPrice:null, stalls:null, base:null, higher:null, economics:null, layout:null, question:"Trace the entrance",
  askingBasis:null, assumptions:null, area:null, cases:[],
};
const entry:OpportunitySite = {name:"Example wash",primary:{route:"Offered acquisition",disposition:"Investigate",rank:null,
  rationale:"Power evidence needed",next:"Verify the quote",reviewedOn:"2026-12-03",owner:"Coordinator",revisitOn:null,evidence:sheet,offering:null},
  alternatives:[],visitPlan:{decision:"Request measurements",reason:"Separate the queue",commercial:"Confirm price",power:"Confirm service",beforeVisit:"Verify yard control",
    fieldwork:"Measure the aisle",scenario:"Test raised curbs",beforeLoi:"Agree access",basis:"Desktop review"}};
const row:SelectionRow = {id:"PIPE-TST-9901", city:"PHX", name:entry.name, mapped:true, stage:"Desk review", mirrorStage:"Desk review", priority:"Test conversion",
  instruction:"Confirm release rights",geometry:"Unmeasured",section:"Open",amount:null,readiness:"Review",financeVisible:true,
  option:"Conversion",evidenceDate:"",assessed:true,quickLube:false,review:entry};
function gate(source:FieldVisit, updates:Partial<SelectionRow>={}) {
  return visitGate(visitCandidates([{...row,fieldVisit:source,...updates}])[0]);
}

test("a shared reviewer choice, proposed date, confirmed date or economic result cannot authorize booking",()=>{
  for (const source of [field,{...field,base:0,higher:0},{...field,confirmedDate:"2026-12-12"}]) {
    assert.deepEqual(gate(source),{status:"Evidence needed first",reason:"Verify yard control"});
  }
  assert.equal(gate({...field,bookingStatus:"Ready to arrange"}).status,"Ready to arrange");
});

test("existing holds take precedence over booking clearance and pass decisions stay visible",()=>{
  const cleared={...field,bookingStatus:"Ready to arrange" as const,bookingCondition:"Access approved"};
  for (const updates of [{pendingDrop:true},{visitHold:"Confirm the seller is still offering this site"},
    {review:{...entry,shortlistConcern:"Open drop review"}},{stage:"Off-market"},{pipelineTrack:"service" as const},
    {review:{...entry,primary:{...entry.primary,disposition:"Dropped" as const}}}]) {
    assert.equal(gate(cleared,updates).status,"On hold");
  }
  assert.equal(gate({...cleared,decision:"Pass"}).status,"On hold");
  assert.deepEqual(gate(cleared,{priority:"Resolve recorded blocker",instruction:"Verify the easement"}),{status:"Evidence needed first",reason:"Verify the easement"});
  assert.equal(gate(cleared,{review:undefined}).status,"Evidence needed first");
});

test("visit list includes filed, unmatched and non-roster plans by stable IDs without changing acquisition disposition",()=>{
  const shortlist={...entry,primary:{...entry.primary,disposition:"Shortlist" as const}};
  const rows=[{...row,fieldVisit:field},{...row,id:"PIPE-TST-9902",review:shortlist},{...row,id:"PIPE-TST-9903",review:{...entry,visitPlan:undefined}},
    {...row,id:"PIPE-TST-9904",financeVisible:false,fieldVisit:field}];
  const filed=[{id:"PIPE-TST-9905",city:"PHX",stage:"Filed",review:{...entry,fieldVisit:field}}];
  const unmatched={"PIPE-TST-9901":field,"PIPE-TST-9905":field,"PIPE-TST-9906":field};
  const candidates=visitCandidates(rows,filed,unmatched);
  assert.deepEqual(candidates.map(site=>site.id),["PIPE-TST-9901","PIPE-TST-9902","PIPE-TST-9905","PIPE-TST-9906"]);
  assert.equal(candidates.filter(site=>site.field).length,3);
  assert.equal(visitGate(candidates[2]).status,"On hold");
  assert.equal(visitGate(candidates[3]).status,"On hold");
  assert.equal(nextDecision(entry),"Request measurements");
  assert.equal(nextDecision(shortlist),"Request measurements");
  assert.equal(rows[0].review.primary.disposition,"Investigate");
});


test("saved charging case uses its actual stored amount and separates an unselected estimate from missing data",()=>{
  const summary={name:"Operator plan", selected:"case-1:2", selectedStalls:6, selectedSiteCost:21.81, stale:true};
  assert.equal(savedVisitCase(undefined),"Selection unavailable");
  assert.equal(savedVisitCase({...summary,selected:null}),"None selected");
  assert.equal(savedVisitCase(summary),"Operator plan · 6 stalls · $21.81 / charge as saved · Needs recalculation against current inputs");
  assert.equal(savedVisitCase({...summary,selectedSiteCost:null,stale:false}),"Operator plan · 6 stalls · Saved cost unavailable · Current inputs and model");
});
