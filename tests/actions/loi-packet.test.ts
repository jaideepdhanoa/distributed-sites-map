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
  assert.deepEqual(tables(memo),tables(deck));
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
