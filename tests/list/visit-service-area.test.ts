import assert from "node:assert/strict";
import test from "node:test";
import { measureOperatingAreaAtPin, measureVisitFrameArea, measureVisitServiceArea, type VisitGeometryLayer } from "../../lib/selection/visitServiceArea";
import type { GeoFeature } from "../../lib/types";

const ring = (west:number, south:number, east:number, north:number) => [[west,south],[east,south],[east,north],[west,north],[west,south]];
function area(city: string, id: string, geometry: GeoFeature["geometry"]): GeoFeature {
  return {type:"Feature",geometry,properties:{city,id}};
}
function pin(x:number,y:number,status="listing") {
  return {geometry:{type:"Point",coordinates:[x,y]},properties:{deal_id:"PIPE-TST-9001",coord_status:status,address:"10 Example Road",apn:"001-AB-002",parcel_match:"parcel number"}};
}
const shape = (exterior:number[][], ...holes:number[][][]) => ({type:"Polygon",coordinates:[exterior,...holes]});
const milesToDegrees = (miles:number) => miles/3958.8*180/Math.PI;

test("Miami measures current operating coverage independently of acquisition, launch and future layers", () => {
  const layer = {features:[
    area("MIA","mia-current",shape(ring(-80.4,25.5,-80.1,25.8))),
    area("MIA","mia-extended",shape(ring(-81,25,-79.8,27))),
    area("MIA","mia-launch",shape(ring(-81,25,-79.8,27))),
    area("MIA","mia-future",shape(ring(-81,25,-79.8,27))),
    area("PHX","mia-current",shape(ring(-81,25,-79.8,27))),
  ]};
  const current=measureVisitServiceArea(layer,"MIA",pin(-80.2,25.7));
  assert.equal(current?.serviceArea,"inside");
  assert.equal(current?.serviceAreaDistanceMi,0);
  assert.equal(current?.serviceAreaPolygon,"Miami service area (current)");
  const extendedOnly=measureVisitServiceArea(layer,"MIA",pin(-80.2,26.05));
  assert.equal(extendedOnly?.serviceArea,"outside");
  assert.ok(extendedOnly!.serviceAreaDistanceMi>10);
  assert.equal(measureVisitServiceArea({features:layer.features.slice(1)},"MIA",pin(-80.2,26.05)),undefined);
});

test("a mapped referral pin uses the current boundary without qualifying as a reviewed visit location",()=>{
  const areas={features:[area("PHX","phx-service",shape(ring(-112.6,32.8,-112.3,33.2)))]};
  const point:[number,number]=[-112.5,33];
  assert.equal(measureOperatingAreaAtPin(areas,"PHX",point)?.serviceArea,"inside");
  assert.equal(measureVisitServiceArea(areas,"PHX",pin(...point,"geocoded")),undefined);
  assert.equal(measureOperatingAreaAtPin(areas,"LAS",point),undefined);
  assert.equal(measureOperatingAreaAtPin(areas,"PHX",[NaN,33]),undefined);
  assert.equal(measureOperatingAreaAtPin(undefined,"PHX",point),undefined);
});

test("Las Vegas includes its explicit current core and ring 100, excluding rings 200 and 300", () => {
  const core=ring(-115.3,36.02,-115.1,36.18);
  const layer={features:[
    area("LAS","las-100",shape(ring(-115.5,35.9,-114.9,36.3),core)),
    area("LAS","las-core",shape(core)),
    area("LAS","las-200",shape(ring(-116,35,-114,37))),
    area("LAS","las-300",shape(ring(-116,35,-114,37))),
  ]};
  assert.equal(measureVisitServiceArea(layer,"LAS",pin(-115.2,36.1))?.serviceArea,"inside");
  assert.equal(measureVisitServiceArea(layer,"LAS",pin(-115.2,36.55))?.serviceArea,"outside");
  assert.equal(measureVisitServiceArea({features:layer.features.slice(1)},"LAS",pin(-115.2,36.1)),undefined);
});

test("multi-polygons and holes use their real boundaries and the nearest edge, including hole edges", () => {
  const outer=ring(-112.7,32.7,-111.2,34.2), hole=ring(-112.5,32.9,-111.4,34);
  const island=ring(-112.1,33.3,-112.0,33.4);
  const layer={features:[area("PHX","phx-service",{type:"MultiPolygon",coordinates:[[outer,hole],[island]]})]};
  assert.equal(measureVisitServiceArea(layer,"PHX",pin(-112.05,33.35))?.serviceArea,"inside");
  assert.equal(measureVisitServiceArea(layer,"PHX",pin(-112.5,33.5))?.serviceAreaDistanceMi,0);
  assert.equal(measureVisitServiceArea(layer,"PHX",pin(-112.7,33.4))?.serviceAreaDistanceMi,0);
  assert.equal(measureVisitServiceArea(layer,"PHX",pin(-112.35,33.5))?.serviceArea,"near_5_10");
  assert.equal(measureVisitServiceArea(layer,"PHX",pin(-111.7,33.7))?.serviceArea,"outside");
});

test("five and ten miles are inclusive before display rounding", () => {
  const layer={features:[area("PHX","phx-service",shape(ring(-112.6,32.8,-112.3,33.2)))]};
  for(const [mi,band] of [[0,"inside"],[4.99999,"near_0_5"],[5,"near_0_5"],[5.00001,"near_5_10"],
    [10,"near_5_10"],[10.00001,"outside"]] as const){
    const actual=measureVisitServiceArea(layer,"PHX",pin(-112.45,33.2+milesToDegrees(mi)));
    assert.equal(actual?.serviceArea,band);
    assert.ok(Math.abs(actual!.serviceAreaDistanceMi-mi)<1e-7);
  }
});

test("unresolved pins stay unmeasured; geocodes need independent exact-site parcel corroboration", () => {
  const layer={features:[area("PHX","phx-service",shape(ring(-113,33,-111,34)))]};
  const feature=pin(-112,33.45,"geocoded");
  const parcel={type:"Feature",geometry:shape(ring(-112.01,33.44,-111.99,33.46)),properties:{
    role:"parcel",match:"parcel number",apn:"001AB002",county_apn:"001ab002",city:"PHX",site_id:feature.properties.deal_id}} as GeoFeature;
  const calculate=(p:typeof feature,parcels?:VisitGeometryLayer)=>measureVisitServiceArea(layer,"PHX",p,parcels);
  assert.equal(calculate(feature),undefined);
  assert.equal(calculate(feature,{features:[parcel]})?.serviceArea,"inside");
  for(const update of [{role:"adjoining"},{match:"pin location"},{county_apn:"002AB002"},{county_apn:""},{county_apn:undefined},{city:"MIA"},{site_id:"PIPE-TST-9002"}]){
    assert.equal(calculate(feature,{features:[{...parcel,properties:{...parcel.properties,...update}}]}),undefined);
  }
  assert.equal(calculate(pin(-110,33.45,"geocoded"),{features:[parcel]}),undefined);
  for(const status of ["city centroid","approximate","failed","unknown",""]){
    assert.equal(calculate(pin(-112,33.45,status),{features:[parcel]}),undefined);
  }
  assert.equal(calculate({...feature,properties:{...feature.properties,coord_status:"listing",address:"Street address withheld"}}),undefined);
  assert.equal(calculate(pin(0,0)),undefined);
  assert.equal(calculate(pin(Number.NaN,33.4)),undefined);
  assert.equal(measureVisitServiceArea(layer,"OTHER",feature),undefined);
});

test("reviewed site frames report an enclosing range only when the whole frame fits one current band",()=>{
  const layer={features:[area("PHX","phx-service",shape(ring(-112.7,32.8,-112.1,33.2)))]};
  const rect=(mi:number)=>{const lat=33.2+milesToDegrees(mi);return [-112.4,lat+0.001,-112.398,lat-0.001];};
  for(const [m,band] of [[-1,"inside"],[2,"near_0_5"],[7,"near_5_10"],[11,"outside"]] as const){
    const result=measureVisitFrameArea(layer,"PHX",rect(m))!;
    assert.equal(result.serviceArea,band);
    if(m<0) assert.deepEqual(result.serviceAreaDistanceRangeMi,[0,0]);
    else { const [lo,hi]=result.serviceAreaDistanceRangeMi; assert.ok(lo<m-0.06 && hi>m+0.06); }
    assert.equal("serviceAreaDistanceMi" in result,false);
  }
  const large=[-112.45,33.0,-112.35,32.95];
  assert.equal(measureVisitFrameArea(layer,"PHX",large)?.serviceArea,"inside");
  for(const m of [0,5,10]) assert.equal(measureVisitFrameArea(layer,"PHX",rect(m)),undefined);
  for(const bad of [[-112,33,-112,32],[-112,32,-111,33],[NaN,33,-111,32],[]]) {
    assert.equal(measureVisitFrameArea(layer,"PHX",bad),undefined);
  }
});

test("a hole or separate service island wholly inside the reviewed frame prevents classification",()=>{
  const frame=[-80.202,25.702,-80.198,25.698];
  const island=ring(-80.2015,25.7008,-80.2010,25.7012);
  const shell=ring(-80.4,25.5,-80.1,25.8);
  const remote=ring(-81.4,25.5,-81.1,25.8);
  for(const geometry of [shape(shell,island),{type:"MultiPolygon",coordinates:[[remote],[island]]}]){
    assert.equal(measureVisitFrameArea({features:[area("MIA","mia-current",geometry)]},"MIA",frame),undefined);
  }
  assert.equal(measureVisitFrameArea({features:[area("MIA","mia-extended",shape(shell))]},"MIA",frame),undefined);
});

test("review diagrams preserve the actual side and nearest boundary in a synthetic plan", () => {
  const layer={features:[area("PHX","phx-service",shape(ring(-1,-1,1,1),ring(-.2,-.2,.2,.2)))]};
  const check=(p:[number,number])=>measureOperatingAreaAtPin(layer,"PHX",p,true);
  const outer=check([1.2,0]);
  assert.ok(outer?.diagram?.nearest);
  assert.ok(outer.diagram.nearest[0]<outer.diagram.pin[0]);
  assert.ok(Math.abs(outer.diagram.nearest[1]-outer.diagram.pin[1])<=1);
  assert.ok(outer.diagram.paths.length>0);
  const hole=check([.18,0]);
  assert.ok(hole?.diagram?.nearest);
  assert.ok(hole.diagram.nearest[0]>hole.diagram.pin[0]);
  const inside=check([.5,0]);
  assert.equal(inside?.serviceArea,"inside");
  assert.equal(inside?.diagram?.nearest,undefined);
  assert.equal(inside?.diagram?.paths[0].split("Z").length,3);
  assert.equal(measureOperatingAreaAtPin(layer,"PHX",[.5,0])?.diagram,undefined);
  assert.equal(measureOperatingAreaAtPin(layer,"MIA",[1.2,0],true),undefined);
});
