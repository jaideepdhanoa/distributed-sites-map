import {test} from "node:test";
import assert from "node:assert/strict";
import {clearPreview,resolvePreview,selectPreview} from "../../lib/spaces/mapView";
import {drawingRevision} from "../../lib/spaces/drawingRevision";
import {mapDrawingRevision, type MapSpaceSite} from "../../lib/spaces/mapCatalog";
import {workingDrawingHref} from "../../lib/spaces/reviewLink";

const one={key:"study:east",frame:{id:"parcel"},item:{route:{revision:"turn-a"}}};
const two={...one,key:"study:west",item:{route:{revision:"turn-b"}}};
test("a drawing link distinguishes equal counts and preserves the saved return and display mode",()=>{
  const q=new URLSearchParams({mix:"saved",spaceMode:"annotated",omit:"rear"});
  selectPreview(q,two,"rev");
  assert.equal(resolvePreview(q,[one,two],"rev"),two);
  assert.equal(q.get("omit"),null);
  clearPreview(q);
  assert.equal(q.toString(),"mix=saved&spaceMode=annotated");
});
test("mismatched, ambiguous or incomplete links never select a substitute",()=>{
  const q=new URLSearchParams();
  selectPreview(q,one,"rev");
  assert.equal(resolvePreview(q,[one],"new rev"),undefined);
  assert.equal(resolvePreview(q,[two],"rev"),undefined);
  assert.equal(resolvePreview(q,[one,one],"rev"),undefined);
  assert.equal(resolvePreview(q,[{...one,frame:{id:"other"}}],"rev"),undefined);
  assert.equal(resolvePreview(q,[{...one,item:two.item}],"rev"),undefined);
  q.delete("spaceRevision");
  assert.equal(resolvePreview(q,[one],"rev"),undefined);
});

test("an older study link opens only its exact study and does not carry into another choice",()=>{
  const q=new URLSearchParams({mix:two.key});
  assert.equal(resolvePreview(q,[one,two],"rev"),two);
  assert.equal(resolvePreview(q,[one],"rev"),undefined);
  q.set("spaceRevision","old");
  assert.equal(resolvePreview(q,[one,two],"rev"),undefined);
  selectPreview(q,one,"rev");
  assert.equal(q.has("mix"),false);
  assert.equal(resolvePreview(q,[one,two],"rev"),one);
});


test("saved and trial links use the reviewed drawing while route checks retain the assessment revision",()=>{
  const source:Pick<MapSpaceSite,"revision"|"frame"|"zones">={
    revision:"aaaaaaaaaaaa",
    frame:{id:"parcel",width:200,height:100,source:"Example plan",date:"2026-01-01"},
    zones:[{kind:"parking",label:"Court",edited:false,points:[[10,10],[80,10],[80,75],[10,75]]}],
  };
  const site={...source,layoutRevision:drawingRevision(source)};
  assert.notEqual(site.layoutRevision,site.revision);
  assert.equal(mapDrawingRevision(source),source.revision);
  const saved=new URL(workingDrawingHref("PIPE-PHX-9999","filed",undefined,site.layoutRevision),"https://example.test");
  assert.equal(saved.searchParams.get("spaceRevision"),mapDrawingRevision(site));
  const choice={...one,item:{route:{revision:source.revision}}};
  selectPreview(saved.searchParams,choice,mapDrawingRevision(site));
  assert.equal(saved.searchParams.get("spaceRoute"),source.revision);
  assert.equal(resolvePreview(saved.searchParams,[choice],mapDrawingRevision(site)),choice);
  const edited={...source,zones:source.zones.map(zone=>({...zone,edited:true}))};
  const changed={...edited,layoutRevision:drawingRevision(edited)};
  assert.equal(changed.revision,source.revision);
  assert.notEqual(saved.searchParams.get("spaceRevision"),mapDrawingRevision(changed));
  assert.equal(resolvePreview(saved.searchParams,[choice],mapDrawingRevision(changed)),undefined);
});
