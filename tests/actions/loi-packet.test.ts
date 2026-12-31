import assert from "node:assert/strict";
import test from "node:test";
import {packetHtml} from "../../lib/loi/packet.ts";
import {newProposal,newOption,toReport} from "../../lib/loi/proposal.ts";

function report() {
  const option=newOption("area-lease",{
    price:113,stalls:5,posts:1,postCost:321,months:24,rate:0,tax:0,closing:0,ports:2,perCharger:70,
    fixed:520,unitBuild:1730,conversion:301,upgrade:300,benchmark:1,sessionsPerStall:2000,
    rent:[{months:24,monthly:null,extras:9,taxPct:0,escalationPct:0}]
  });
  option.target=133;
  option.review=170;
  option.stress={volume:40,upgrade:600};
  option.terms="Test entry <script>alert('fail')</script>";
  const p=newProposal("2030-01-01",option);
  p.options.push(newOption("leasehold",{price:111}));
  p.links=[{label:"Source",url:"https://example.test/listing",image:true}];
  return toReport(p,{site:"example",name:"Sample",address:"Do not disclose"},"r1","Private source");
}

test("internal formats share economics and derive starting rent from the all-in target",()=>{
  const p=report();
  const memo=packetHtml(p,"memo"), deck=packetHtml(p,"slides");
  const tables=(html:string)=>html.match(/<table>.*?<\/table>/gs);
  // The presentation adds working tables. Preserve every original model table in order.
  const appendix=deck.slice(deck.indexOf("<h1>Appendix</h1>"));
  assert.deepEqual(tables(memo),tables(appendix));
  assert.match(memo,/Target \(\$133 all-in\) • \$124/);
  assert.match(memo,/Business and leasehold alternative/);
  assert.match(memo,/Above benchmark/);
  assert.match(memo,/Missing inputs|To verify/);
  assert.match(memo,/&lt;script&gt;/);
  assert.doesNotMatch(memo,/<script>|<img src="https:/);
  assert.match(deck,/href="https:\/\/example.test\/listing"/);
});

test("seller template has no untrusted text, internal prices, private images, source links or use details",()=>{
  const p=report();
  p.evidence?.push({label:"Sample",url:"data:image/png;base64,AAAA"});
  const seller=packetHtml(p,"seller");
  assert.match(seller,/Partial site lease/);
  assert.match(seller,/HOLD FOR VERIFICATION/);
  assert.doesNotMatch(seller,/charging|fleet|autonomous|site details|113|133|170|2030|Sample|Private source|<img |href=|Do not disclose|Test entry/i);
  assert.equal(packetHtml({...p,decision:"Other",terms:"Other",rationale:"Other",base:{...p.base,price:100}},"seller"),seller);
});

const sections=(html:string)=>html.match(/<section [^>]+>.*?<\/section>/gs)??[];

test("a single option leads the decision deck and keeps other packages in the appendix",()=>{
  const p=report();
  p.otherPrices=[{label:"Different rights",price:333}];
  p.evidence!.push({label:"Layout: site plan",url:"data:image/png;base64,AAAA"},
    {label:'Gate <script>',url:"data:image/jpeg;base64,AAAA"},
    {label:"Invalid",url:"data:image/svg+xml;base64,AAAA"});
  const deck=packetHtml(p,"slides");
  const pages=sections(deck);
  assert.deepEqual(pages.slice(0,8).map(page=>page.match(/<h1>(.*?)<\/h1>/)?.[1]),[
    "Sample","Site layout and visit findings","Site photographs","Cost per charge at the proposed opening",
    "Starting rent and power upgrades","Utility request and available power","Offer range and approval","Appendix"
  ]);
  assert.match(pages[1],/Layout: site plan/);
  assert.match(pages[2],/Gate &lt;script&gt;/);
  assert.doesNotMatch(pages[2],/Layout: site plan/);
  assert.match(pages[3],/All-in rent/);
  assert.match(pages[3],/\$1,464/);
  assert.match(pages[4],/Target \(\$133 all-in\) • \$124/);
  assert.match(pages[5],/Estimate/);
  assert.match(pages[6],/Starting base rent \/ mo/);
  assert.match(pages[6],/Opening including occupancy costs.<\/strong> \$122 per month/);
  assert.match(pages[6],/Target all-in \/ mo/);
  assert.match(pages[6],/Review trigger all-in \/ mo/);
  assert.match(pages[6],/No authority recorded/);
  assert.doesNotMatch(pages.slice(0,7).join(""),/Different rights|Business and leasehold alternative/);
  assert.match(deck,/Different rights/);
  assert.doesNotMatch(deck,/<script>|<img src="(?:https?:|data:image\/svg)/i);
  assert.match(deck,/default-src 'none'; img-src data:/);
});

test("the selected purchase drives the opening ledger and scoped utility evidence",()=>{
  const o=newOption("purchase",{
    price:20000,closing:10,months:24,rate:0,stalls:3,ports:2,unitBuild:1000,
    posts:2,postCost:500,perCharger:50,fixed:100,conversion:100,upgrade:900,
    sessionsPerStall:1000,tax:1,benchmark:6,cash:240,extraPerCharge:0.1
  });
  o.layout="Three positions";
  o.loadKw=750;
  o.powerSource="Service inquiry <pending>";
  o.stress={volume:60,upgrade:1200};
  o.budgets=[1,2,3,4,5];
  const p=newProposal("2030-01-01",newOption("area-lease"));
  p.options.push(o);
  p.selected=1;
  p.visit="Verify turning space.";
  const r=toReport(p,{site:"example",name:"Example",address:"Test"},"r2","Internal");
  const pages=sections(packetHtml(r,"slides"));
  assert.match(pages[1],/Three positions/);
  assert.match(pages[1],/Verify turning space/);
  assert.match(pages[3],/\$26,000 upfront/);
  assert.match(pages[3],/\$14,300 ÷ 3,000 sessions = \$4.77/);
  assert.match(pages[4],/Purchase price and power upgrades/);
  assert.match(pages[4],/\$900 power/);
  assert.match(pages[4],/\$1,200 power/);
  assert.match(pages[5],/0.75 MW/);
  assert.match(pages[5],/Service inquiry &lt;pending&gt;/);
  assert.doesNotMatch(pages.slice(0,7).join(""),/Starting rent/);
  r.downside.stalls=2;
  assert.match(sections(packetHtml(r,"slides"))[6],/Different layout/);
});

test("missing assumptions, missing stress and ambiguous plans stay explicit",()=>{
  const p=newProposal("2030-01-01");
  const r=toReport(p,{site:"example",name:"Test",address:"Test"},"r2","Internal");
  r.evidence=["Layout A","Layout B"].map(label=>({label,url:"data:image/png;base64,AAAA"}));
  const pages=sections(packetHtml(r,"slides"));
  assert.match(pages[1],/Multiple plans/);
  assert.doesNotMatch(pages[1],/<img/);
  assert.match(pages[3],/Complete the model/);
  assert.match(pages[6],/No downside recorded/);
  assert.doesNotMatch(pages.join(""),/NaN|Infinity|undefined/);
});
