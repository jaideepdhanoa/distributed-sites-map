import test from "node:test";
import assert from "node:assert/strict";
import { ChargingLink } from "../../components/ChargingLink";

test("a working ledger link pins the parcel mix and preserves its map return URL",()=>{
  const site="PIPE-PHX-9900", workingMix="filed-court-1";
  const returnTo="/?spaces=1&spaceSite="+site+"&mix="+workingMix;
  const anchor=ChargingLink({site,basis:"working",workingMix,returnTo});
  const target=new URL(anchor.props.href,"https://example.test");
  assert.equal(target.pathname,"/charging");
  assert.equal(target.hash,"#cost");
  assert.deepEqual(Object.fromEntries(target.searchParams),{site,view:"explain",returnTo,basis:"working",layout:workingMix});
  assert.equal(ChargingLink({site}).props.href,"/charging?site="+site+"&view=explain#cost");
  assert.equal(ChargingLink({site,basis:"detail",revision:"abc"}).props.href,
    "/charging?site="+site+"&view=explain&case=abc&basis=detail");
});
