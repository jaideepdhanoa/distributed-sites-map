import test from "node:test";
import assert from "node:assert/strict";
import { aerialReference } from "../../components/spaces/AerialReference";
import { geodesicInverse } from "../../lib/spaces/measure";
import type { Aerial, Zone } from "../../lib/spaces/options";

const image:Aerial={id:"example",src:"frame",source:"Test",date:"",width:900,height:900,bounds:[-112.01,33.005,-112.008,33.003]};
const input={image,box:[0,0,900,900],zones:[] as Zone[]};

test("North-up bounds use geodesic width and scale follows a crop",()=>{
  const full=aerialReference(input);
  const cropped=aerialReference({...input,box:[300,300,300,300]});
  assert.ok(full?.north && cropped?.north);
  const ground=geodesicInverse({lat:33.004,lng:-112.01},{lat:33.004,lng:-112.008}).meters;
  for(const bar of [full,cropped]) {
    assert.ok(Math.abs(bar.length*bar.unit*ground/900/0.3048-bar.feet)<1e-6);
    assert.ok([1,2,5].includes(bar.feet/10**Math.floor(Math.log10(bar.feet))));
  }
  assert.ok(cropped.feet<full.feet);
  assert.ok(cropped.left>300 && cropped.top>300);
});

test("Photos and uncalibrated plans show no compass or scale",()=>{
  const check=(patch:Partial<Aerial>)=>aerialReference({...input,image:{...image,...patch}});
  assert.equal(check({kind:"site-photo",metersPerPixel:1}),null);
  assert.equal(check({kind:"site-plan"}),null);
  assert.equal(check({bounds:undefined}),null);
  assert.equal(check({bounds:[-112,33,-112,32]}),null);
  assert.equal(check({bounds:[-112,32,-111,33]}),null);
  const scale=check({kind:"site-plan",metersPerPixel:.3048});
  assert.ok(scale && !scale.north);
  assert.equal(scale.feet,100);
  assert.equal(scale.length*scale.unit,100);
});

test("Reference moves to an open corner or disappears if the drawing is crowded",()=>{
  const occupied:Zone={kind:"clear",label:"Queue",points:[[0,80],[35,80],[35,100],[0,100]]};
  const shifted=aerialReference({...input,zones:[occupied]});
  assert.ok(shifted && shifted.left>450);
  const full:Zone={...occupied,points:[[0,0],[100,0],[100,100],[0,100]]};
  assert.equal(aerialReference({...input,zones:[full]}),null);
});
