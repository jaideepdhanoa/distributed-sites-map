import assert from "node:assert/strict";
import test from "node:test";
import {evaluate, type Economics, type RentStep, type Result} from "../../lib/loi/economics.ts";

const sample: Economics = {
  structure:"purchase", months:36, rate:0, tax:1.5, closing:6, benchmark:13.126,
  price:9200, stalls:3, posts:1, sessionsPerStall:900, volume:100,
  unitBuild:4000, conversion:137, upgrade:5500, fixed:555, postCost:20700,
  ports:2, perCharger:222, cash:315,
};
const block:RentStep = {months:36, monthly:105, escalationPct:0, taxPct:0, extras:0};
function run(changes:Partial<Economics> = {}):Result {
  const x=evaluate(sample,changes);
  if (!x.ok) throw Error(x.missing.join(", "));
  return x.result;
}
function near(a:number,b:number) {
  assert.ok(Math.abs(a-b)<1e-7, a+" vs "+b);
}
test("straight-line zero-rate recovery, tax and rounded charger quantity",()=>{
  const r=run();
  const works=4000*3+137+5500;
  near(r.upfront,9200*1.06+works);
  near(r.annualCost,r.upfront/3+works*0.015+555+222*2+20700-315);
  near(r.cpc,r.annualCost/2700);
  near(r.priceLimit,9200+(2700*13.126-r.annualCost)*3/1.06);
  assert.equal(r.monthlyLimit,null);
});
test("unknown is never zero and zero remains a valid assumption",()=>{
  for (const key of Object.keys(sample)) assert.equal(evaluate(sample,{[key]:null}).ok,false,key);
  for (const changes of [{stalls:3.1},{posts:-1},{months:0},{ports:0},{volume:0},{benchmark:0},
    {price:NaN},{rate:Infinity},{upgrade:-1},{fixed:1e309},{extraPerCharge:null}]) {
    assert.equal(evaluate(sample,changes).ok,false);
  }
  assert.equal(run({price:0,upgrade:0,cash:0,posts:0}).annualCash,0);
  assert.ok(!evaluate(sample,{cash:{beforeRent:123,lostSales:null,avoidedCosts:0,reserve:0,oversight:0}}).ok);
});
test("cash bridge can yield a loss. Leasehold has both an upfront price and rent",()=>{
  const cash={beforeRent:2100,lostSales:2700,avoidedCosts:330,reserve:150,oversight:210};
  const owned=run({structure:"combined",cash});
  const leased=run({structure:"leasehold",cash,rent:[block]});
  near(owned.annualCash,-630);
  near(leased.annualCash,-630-105*12);
  near(leased.upfront,owned.upfront);
  near(leased.annualCost-owned.annualCost,105*12);
  near(leased.firstYearCash,leased.annualCash);
  assert.equal(leased.monthlyLimit,null);
});
test("a renewal can be required and the term cannot silently exceed the payment schedule",()=>{
  assert.ok(!evaluate(sample,{rent:[block]}).ok);
  const first={...block,months:24,monthly:100,taxPct:4,extras:60,escalationPct:12};
  for (const rent of [undefined,[],[first],[{...block,monthly:null}],[{...block,extras:null}]]) {
    assert.ok(!evaluate(sample,{structure:"leasehold",rent}).ok);
  }
  const r=run({structure:"leasehold",rent:[first,{...block,months:18,monthly:165,renewal:true}]});
  near(r.monthlyEquivalent,((100+112)*1.04+120+165)/3);
  near(r.firstYearCash,315-164*12);
  assert.equal(r.renewalMonths,12);
});
test("area lease only includes occupancy costs, without closing costs or seller cash",()=>{
  assert.ok(!evaluate(sample,{structure:"area-lease",price:100}).ok);
  const area={structure:"area-lease",cash:0,closing:null,price:100} as const;
  const r=run(area);
  near(r.monthlyEquivalent,100);
  near(r.annualCash,0);
  near(r.upfront,4000*3+137+5500);
  near(r.annualCost,run({price:0,cash:0}).annualCost+1200);
  near(r.priceLimit,r.monthlyLimit!);
  const scheduled={...area,rate:6,rent:[{...block,monthly:null,escalationPct:8,taxPct:3,extras:30}]};
  const s=run(scheduled);
  const weights=[1,1/1.06,1/1.06**2];
  const factor=weights.reduce((total,w,i)=>total+w*1.08**i,0)/weights.reduce((a,b)=>a+b);
  near(s.monthlyEquivalent,100*factor*1.03+30);
  near(s.priceLimit,(s.monthlyLimit!-30)/(1.03*factor));
  near(run({...scheduled,price:s.priceLimit}).cpc,sample.benchmark!);
  near(run({...scheduled,price:s.priceLimit}).monthlyEquivalent,s.monthlyLimit!);
});
test("no alteration of input data. Joint risks affect cost per completed session",()=>{
  const base=run();
  const r=run({stalls:2,posts:2,volume:87,extraPerCharge:0.31,unitBuild:6000});
  near(r.sessions,2*900*0.87);
  near(r.annualCost,base.annualCost+20700-222+r.sessions*0.31);
  assert.deepEqual(run(),base);
});
test("the same annual shortfall requires different capex relief and price reset",()=>{
  const below=run({benchmark:11.1});
  assert.ok(!below.passes);
  assert.ok(below.priceCut>0 && below.contribution>0);
  assert.notEqual(below.priceCut,below.contribution);
  near(below.priceCut+below.priceLimit,sample.price!);
  near(below.contribution+below.upgradeLimit,sample.upgrade!);
  for (const [key,limit] of [["price",below.priceLimit],["upgrade",below.upgradeLimit]] as const) {
    assert.ok(run({benchmark:11.1,[key]:limit}).passes);
    assert.ok(!run({benchmark:11.1,[key]:limit+0.001}).passes);
  }
});
test("no display rounding for pass/fail. Signed deficits at zero property or power",()=>{
  const almost=run({benchmark:run().cpc-0.00001});
  assert.ok(!almost.passes);
  const impossible=run({benchmark:1,price:0,upgrade:0});
  assert.ok(impossible.priceLimit<0 && impossible.upgradeLimit<0);
  const pass=run({benchmark:30});
  assert.ok(pass.priceLimit>sample.price! && pass.contribution===0 && pass.priceCut===0);
});
test("zero price and power ceilings remain exactly feasible at the mathematical boundary",()=>{
  const leases:Partial<Economics>[]=[
    {structure:"leasehold",rent:[block],rate:7.2},
    {structure:"area-lease",cash:0,price:680,rate:8.4,rent:[{...block,escalationPct:4.5,taxPct:3.1}]},
  ];
  for (const lease of leases) {
    const noPrice=run({...lease,price:0}).cpc;
    const noWork=run({...lease,upgrade:0}).cpc;
    assert.equal(run({...lease,benchmark:noPrice}).priceLimit,0);
    assert.equal(run({...lease,benchmark:noWork}).upgradeLimit,0);
    assert.ok(run({...lease,benchmark:noPrice-1e-7}).priceLimit<0);
    assert.ok(run({...lease,benchmark:noWork-1e-7}).upgradeLimit<0);
  }
});
