import assert from "node:assert/strict";
import test from "node:test";
import { propertyEvidence } from "../../lib/acquisition/propertyEvidence";
import { catalogEvidence } from "../../lib/acquisition/catalogEvidence";
import type { PropertyLinkTarget } from "../../lib/acquisition/propertyLinkCatalog";
import type { DealProps, SiteProps } from "../../lib/types";

test("a shared property projects scoped physical observations and eligible photographs only",()=>{
  const site={apn:"T-123",flood_zone:"X",zoning:"Test mixed-use",assessor_source:"Sample county",
    county_url:"https://example.org/parcel",cap_c_amps:200,cap_c_source:"Panel photo",cap_c_as_of:"2026-01-01",
    cap_c_confidence:"Verified",photos:[{role:"electrical",view_url:"/api/data/photos/aaaaaaaaaaaaaaaaaaaa.jpg",file_id:"private identifier"},
      {role:"listing",view_url:"https://example.org/hidden.png",visibility:"drive_only"}],
    owner_mail:"omit-address-field",asking_price:7,fields:{}} as Partial<SiteProps> as SiteProps;
  const deal={cap_c_amps:300,cap_c_source:"Utility study",cap_c_as_of:"2026-02-01",broker:"omit-contact-field",cash_flow_label:"omit-model-field"} as DealProps;
  const view=propertyEvidence("SYNTHETIC-PLACE",deal,site);
  assert.ok(view.powerConflict);
  assert.deepEqual(view.power.map(f=>f.date),["2026-02-01","2026-01-01"]);
  assert.equal(view.parcel.find(f=>f.label==="Parcel number")?.href,site.county_url);
  assert.equal(view.photos.photos.length,1);
  for (const value of ["omit-address-field","omit-model-field","private identifier","omit-contact-field","asking_price","hidden.png"]) assert.equal(JSON.stringify(view).includes(value),false);
});
test("a missing physical record carries no manufactured reading",()=>{
  const view=propertyEvidence("SYNTHETIC-PLACE",null,null);
  assert.equal(view.parcel.length,0);assert.equal(view.power.length,0);assert.equal(view.photos.photos.length,0);
});

test("a linked property cannot reopen a deferred pipeline's photographs through its Universe card",()=>{
  const target:PropertyLinkTarget={siteId:"PHX-U96544",universeId:"PHX-U96544",name:"Fixture",address:"",market:"PHX",version:1,latitude:33,longitude:-112};
  const site={site_id:target.siteId,linked_deal_ids:["PIPE-PHX-96544"],photo_status:"Complete",zoning:"Fixture industrial",
    street_view_url:"https://www.google.com/maps/@?api=1&map_action=pano&pano=fixture",photos:[{role:"electrical",view_url:"/api/data/photos/aaaaaaaaaaaaaaaaaaaa.jpg"}]} as SiteProps;
  const deal={kind:"pipeline",deal_id:"PIPE-PHX-96544",photo_status:"Deferred"} as DealProps;
  const feature={type:"Feature" as const,geometry:null};
  const result=catalogEvidence({targets:new Map(),deals:[{...feature,properties:deal}],sites:[{...feature,properties:site}]},target);
  assert.equal(result?.photos.status,"Deferred");
  assert.equal(result?.photos.frontageUrl,"");
  assert.deepEqual(result?.photos.photos,[]);
  assert.equal(result?.parcel.find(row=>row.label==="Recorded zoning")?.value,"Fixture industrial");
});

test("a county outline requires the linked site, exact APN and a unique parcel-number match",async()=>{
  const {parcelOutline}=await import("../../lib/acquisition/parcelOutline");
  const ring=[[-120,40],[-119.999,40],[-119.999,40.001],[-120,40.001],[-120,40]];
  const polygon={properties:{site_id:"TEST-1",apn:"T-101",county:"Synthetic county",role:"parcel",match:"parcel number"},
    geometry:{type:"Polygon",coordinates:[ring]}};
  const ids=[{id:"TEST-1",apn:"T101"}];
  const outline=parcelOutline({features:[polygon]},ids,"2030-02-03");
  assert.match(outline?.path || "",/^M[\d.,L]+Z$/);
  assert.equal(outline?.county,"Synthetic county");
  assert.equal(parcelOutline({features:[polygon,polygon]},ids,null),null);
  for(const override of [{role:"adjoining"},{match:"address"},{apn:"T-102"},{site_id:"OTHER"}]) {
    assert.equal(parcelOutline({features:[{...polygon,properties:{...polygon.properties,...override}}]},ids,null),null);
  }
  assert.equal(parcelOutline({features:[{...polygon,geometry:{type:"Polygon",coordinates:[[[0,0],[0,1],[1,1],[1,0]]]}}]},ids,null),null);
});
