import test from "node:test";
import assert from "node:assert/strict";
import {changesSince,newProposal,newOption,parseProposal,readTransfer,quoteSummary,issues,toReport,type Quote} from "../../lib/loi/proposal.ts";

const sample = () => newProposal("2030-04-01",newOption("combined"));
const quote:Quote = {status:"Current",amount:400,party:"Vendor",scope:"Freehold",date:"2030-03-15",source:"Letter"};

test("new proposals leave unknown cash and price blank and require pre-pricing checks",()=>{
  const p=parseProposal(sample()), o=p.options[0];
  assert.equal(o.base.price,null);
  assert.equal(o.base.cash,null);
  assert.ok(issues(p,o).some(s=>s.includes("pre-pricing")));
  assert.equal(newOption("area-lease",{cash:300}).base.cash,0);
});

test("competing rights, assumptions, tests and quote history never silently set the ask",()=>{
  const o=sample().options[0];
  o.quotes=[{...quote,status:"Assumption"},{...quote,status:"Historical"},{...quote,status:"Test"}];
  assert.equal(quoteSummary(o).ask,null);
  o.quotes.push(quote);
  assert.equal(quoteSummary(o).ask,400);
  o.quotes.push({...quote,party:" VENDOR ",amount:200});
  assert.equal(quoteSummary(o).conflict,true);
  assert.equal(quoteSummary(o).ask,null);
  o.quotes[4]={...quote,scope:"Equipment only",amount:200};
  assert.equal(quoteSummary(o).multiple,true);
  assert.equal(quoteSummary(o).conflict,false);
  assert.equal(quoteSummary(o).ask,null);
  o.quotes=[{...quote,source:""}];
  assert.equal(quoteSummary(o).ask,null);
});

test("file import is site-bound and has no way to supply actor, grant or result",()=>{
  const example={site:"example",data:sample()};
  assert.deepEqual(readTransfer(JSON.parse(JSON.stringify(example)),"example"),example.data);
  assert.throws(()=>readTransfer(example,"other"));
  assert.throws(()=>readTransfer({...example,actor:"me"},"example"));
  assert.throws(()=>parseProposal({...example.data,approved:true}));
  assert.throws(()=>parseProposal({...example.data,options:[{...example.data.options[0],cpc:1}]}));
  assert.throws(()=>parseProposal({...example.data,selected:-1}));
});

test("unknown is distinct from zero and unverifiable condition status cannot be saved",()=>{
  const p=sample(), o=p.options[0];
  o.base.cash=-350;
  assert.equal(parseProposal(p).options[0].base.cash,-350);
  o.conditions[0].status="Met";
  assert.throws(()=>parseProposal(p));
  o.conditions[0].evidence="Access plan";
  o.expiry="2030-03-01";
  o.limit=120;
  assert.ok(issues(p,o).some(s=>s.includes("expired")));
  o.approvalRef="javascript:alert(1)";
  assert.throws(()=>parseProposal(p));
  o.approvalRef="https://example.org/decision";
  assert.equal(parseProposal(p).options[0].approvalRef,o.approvalRef);
});

test("alternative terms remain with the correct decision and comparison",()=>{
  const p=sample();
  p.options[0].quotes=[quote];
  p.options.push(newOption("leasehold",{cash:-101,price:300}));
  p.selected=1;
  const r=toReport(parseProposal(p),{site:"sample",name:"Example",address:"Site"},"Draft","Source");
  assert.equal(r.base.cash,-101);
  assert.equal(r.ask,null);
  assert.equal(r.comparisons?.[0].ask,400);
  assert.equal(r.comparisons?.[0].base.structure,"combined");
});

test("a changed budget flags review while prior correspondence remains a reference",()=>{
  const p=sample(),o=p.options[0];
  const edit={...o,base:{...o.base,upgrade:330}};
  assert.deepEqual(changesSince(o,edit),["power budget or scope"]);
  o.sent={revision:1,record:"",date:"2030-03-21"};
  assert.throws(()=>parseProposal(p));
  o.sent.record="https://example.test/previous";
  o.caseUrl="https://example.test/case";
  const report=toReport(parseProposal(p),{site:"sample",name:"Example",address:"Site"},"Revision 2","Source");
  assert.match(report.authority!,/No authority recorded/);
  assert.match(report.authority!,/revision 1/);
  assert.equal(report.sources?.length,2);
});
