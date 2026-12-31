import assert from "node:assert/strict";
import test from "node:test";
import { readGroundScreenReceipts } from "../../lib/spaces/automatedGround";
import type { SpaceSite } from "../../lib/spaces/spacePortfolio";

test("a card reuses its assessment receipt and distinguishes recorded failures from storage outages",async t=>{
  const site:SpaceSite={id:"PIPE-PHX-9900",city:"PHX",name:"Synthetic shop",kind:"pipeline",cohort:"active",
    pipelineTrack:"charging",stage:"Desk",mapped:false,linkedSiteIds:[],geometry:{type:"Point",coordinates:[1,2]}};
  const original=process.env;
  process.env={...original,SPACE_PUBLIC_GROUND_DISCOVERY:"1",KV_REST_API_URL:"https://store.invalid",KV_REST_API_TOKEN:"unused"};
  t.after(()=>{process.env=original;});
  let value:string|null=JSON.stringify({status:"reviewed",findings:[]});
  const reads=t.mock.method(globalThis,"fetch",async (_url:unknown,init:RequestInit)=>{
    if (value===null) return new Response(null,{status:403});
    const keys=JSON.parse(String(init.body)).slice(1);
    return Response.json({result:keys.map(()=>value)});
  });

  const noSource=await readGroundScreenReceipts([{...site,imageryDeferred:true}]);
  assert.equal(noSource.detail?.status,"no-source");
  assert.equal(reads.mock.callCount(),0);
  const current=await readGroundScreenReceipts([site]);
  assert.equal(current.detail?.status,"reviewed");
  assert.equal(current.detail,current.get(site.id));
  assert.equal(reads.mock.callCount(),1);

  const batch=await readGroundScreenReceipts([site,{...site,id:"PIPE-PHX-9901",imageryDeferred:true}]);
  assert.equal(batch.size,1);
  assert.equal(batch.detail,undefined);

  value=JSON.stringify({status:"unavailable",reason:"street-coverage",findings:[]});
  const recorded=await readGroundScreenReceipts([site]);
  assert.equal(recorded.available,true);
  assert.equal(recorded.detail?.reason,"street-coverage");
  assert.equal(recorded.size,0);

  value=null;
  const outage=await readGroundScreenReceipts([site]);
  assert.equal(outage.available,false);
  assert.deepEqual(outage.detail,{status:"unavailable",findings:[]});
  assert.equal(outage.size,0);
});
