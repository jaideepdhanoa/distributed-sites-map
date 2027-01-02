import {test} from "node:test";
import assert from "node:assert/strict";
import {clearPreview,resolvePreview,selectPreview} from "../../lib/spaces/mapView";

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
