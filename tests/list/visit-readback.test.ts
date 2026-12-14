import { recommendVisits, visitAlternatives } from "../../lib/selection/visitRecommendations";
import type { SelectionRow } from "../../lib/selection/screen";
import test from "node:test";
import assert from "node:assert/strict";
import { alternativesMatch, fitProjectionMatches, nativeVisitsMatch, readCanonicalVisitFrames, visitRanksMatch, visitReachMatches } from "../../scripts/verify-visit-projection.mjs";

test("release readback resolves exact footprints, terms and independently costed utility scenarios", () => {
  const footprints = [
    {mixId:"rear", stalls:6, condition:"Rear parking"},
    {mixId:"side", stalls:6, condition:"Side parking", conversionCost:30, lostAnnualCash:9},
    {mixId:"front", stalls:4, condition:"Front parking"},
  ];
  const modeled = (index:number, purchase:number, central:number, high:number) => ({
    ...footprints[index], ledger:{terms:"purchase", inputs:{price:purchase, cash:3, conversion:11, displaced:2, rate:5, years:8, tax:0, closing:0},
      priceBasis:"Test offer", cashBasis:"Test cash", proxy:12},
    base:{perCharge:central, upgrade:4, sessions:1000, annualCost:central*1000}, downside:{perCharge:high, upgrade:6},
  });
  const row = {financeVisible:true, chargingSpace:{layouts:footprints}, charging:{
    preliminary:{layouts:[modeled(0,100,10,11), modeled(1,110,9,10)]}}};
  const alternatives = visitAlternatives(row as unknown as SelectionRow);
  const priced = alternatives.find(a => a.footprintId === "side")!;
  const drawn = alternatives.find(a => a.footprintId === "front")!;
  const match = (...options:unknown[]) => alternativesMatch({alternatives:options, sourceRevision:null, layoutRevision:null}, row);
  assert.equal(match(priced, drawn), true);
  assert.equal(priced.conversionCost,11);
  assert.equal(priced.displacedIncome,2);
  assert.equal(priced.netCashCredit,1);
  assert.equal(match({...priced,conversionCost:30}),false);
  assert.equal(match({...priced,displacedIncome:9}),false);
  assert.equal(match({...priced,netCashCredit:3}),false);
  const partialModel = row.charging.preliminary.layouts.map(layout => ({...layout,ledger:{...layout.ledger,allocationNeeded:["conversion"]}}));
  const partial = {...row,charging:{preliminary:{layouts:partialModel}}};
  const partialAlternatives=visitAlternatives(partial as unknown as SelectionRow);
  const unresolved=partialAlternatives.find(a=>a.footprintId==="side")!;
  assert.equal(unresolved.baseCost,null);
  assert.equal(unresolved.highCost,null);
  assert.equal(unresolved.netCashCredit,null);
  assert.equal(unresolved.conversionCost,null);
  assert.equal(unresolved.displacedIncome,2);
  assert.ok(alternativesMatch({alternatives:partialAlternatives,sourceRevision:null,layoutRevision:null},partial));
  assert.equal(alternativesMatch({alternatives:[{...unresolved,baseCost:0}],sourceRevision:null,layoutRevision:null},partial),false);
  assert.equal(match({...priced, footprintId:"rear"}), false);
  assert.equal(match({...priced, baseCost:10}), false);
  assert.equal(match({...priced, screenIndex:0}), false);
  assert.equal(match({...priced, retainedCash:9}), false);
  assert.equal(match({...priced, basePriceCeiling:(priced.basePriceCeiling ?? 0)+1}), false);
  assert.equal(match({...priced, highPriceCeiling:(priced.highPriceCeiling ?? 0)+1}), false);
  assert.equal(match({...priced, offerPrice:90, offerTier:"negotiated"}), false);
  assert.equal(match({...drawn, highPriceCeiling:100}), false);
  assert.equal(match({...priced, highUtility:4}), false);
  assert.equal(match({...drawn, highCost:10}), false);
  assert.equal(match(priced, priced), false);

  const scoped = {...row, charging:{...row.charging, grid:{spare:0, frontage:0, nearby:0, conflict:false}}};
  const scopedAlternatives = visitAlternatives(scoped as unknown as SelectionRow);
  const side = scopedAlternatives.find(a => a.footprintId === "side")!;
  assert.ok(side.highUtility! > 6);
  assert.ok(alternativesMatch({sourceRevision:null, layoutRevision:null, alternatives:scopedAlternatives}, scoped));
  assert.equal(alternativesMatch({sourceRevision:null, layoutRevision:null, alternatives:[{...side, highUtility:6}]}, scoped), false);
});

test("conditional utility estimates cannot promote the unverified acquisition or supported site cost", () => {
  const row = {charging:{fitReview:{status:"unmeasured"}, result:{siteCost:null}, utility:{groundBasis:"conditional",
    qualifying:0, higherQualifying:0}}, chargingSpace:{groundFit:{status:"conditional"}}};
  assert.ok(fitProjectionMatches(row));
  assert.equal(fitProjectionMatches({...row, review:{primary:{disposition:"Shortlist"}}}), false);
  assert.equal(fitProjectionMatches({...row, charging:{...row.charging, offerCase:{}}}), false);
  assert.equal(fitProjectionMatches({...row, charging:{...row.charging, result:{siteCost:5}}}), false);
});

test("native readback covers evidence gaps and requires no preferences or worksheet records", () => {
  const row = {id:"PIPE-LAS-9001", city:"LAS", name:"Test property", stage:"Desk", financeVisible:true,
    visitFacts:{currentOffer:false}} as SelectionRow;
  const selection = {rows:[row], filed:[], visitRecommendations:recommendVisits([row])};
  const map = new Map([[row.id, {}]]);
  const access = {visits:{}, canChoose:true, canCoordinate:false};
  assert.ok(nativeVisitsMatch(selection, map, access));
  assert.equal(nativeVisitsMatch({...selection, visitRecommendations:[]}, map, access), false);
  assert.equal(nativeVisitsMatch({...selection, fieldVisitSource:{}}, map, access), false);
  assert.equal(nativeVisitsMatch(selection, new Map([[row.id,{fieldVisit:{}}]]), access), false);
});

test("release readback accepts every ranked qualifier and rejects a quota or gaps in any market", () => {
  const visits = ["PHX","MIA"].flatMap(city => Array.from({length:8}, (_, i) => ({city,status:"recommended",rank:i+1})));
  assert.ok(visitRanksMatch([...visits, {city:"PHX",status:"evidence-needed",rank:null}]));
  assert.equal(visitRanksMatch(visits.map((v,i) => i===5 ? {...v,status:"reserve"} : v)),false);
  assert.equal(visitRanksMatch(visits.filter((_,i) => i!==13)),false);
  assert.equal(visitRanksMatch([{city:"PHX",status:"hold",rank:1}]),false);
});

test("readback validates persisted coordinator dates independently of untouched site defaults", () => {
  const row = {id:"PIPE-LAS-9001",city:"LAS",financeVisible:true,visitFacts:{currentOffer:false}} as SelectionRow;
  const selection = {rows:[row], filed:[], visitRecommendations:recommendVisits([row])};
  const attr = {actor:"Reviewer",updatedAt:"2026-01-02T15:00:00Z"};
  const choice = {decision:"Visit",preferredDate:"2026-05-01",note:null,...attr};
  const booking = {status:"Ready to arrange",confirmedDate:"2026-05-03",condition:"Broker confirmed.",...attr};
  const record = {siteId:row.id,version:2,choice,booking};
  const matches = (item:object) => nativeVisitsMatch(selection,new Map(),{canChoose:true,canCoordinate:true,visits:{[row.id]:item}});
  assert.ok(matches(record));
  assert.ok(matches({...record,booking:null}));
  assert.equal(matches({...record,booking:{...booking,status:"On hold"}}),false);
  assert.equal(matches({...record,choice:{...choice,preferredDate:"2026-02-30"}}),false);
  assert.equal(matches({...record,choice:{...choice,actor:""}}),false);
  assert.equal(matches({...record,version:0}),false);
});

test("release readback replays scoped findings, preserves prior booking dates and rejects invalid evidence", () => {
  const row = {id:"PIPE-LAS-9001",city:"LAS",pipelineTrack:"charging",stage:"Desk",financeVisible:true,
    visitFacts:{currentOffer:false},chargingSpace:{revision:"initial",layouts:[
      {mixId:"rear",stalls:5,condition:"Rear parking"},
    ]}} as SelectionRow;
  const before = recommendVisits([row]);
  const attr = {actor:"Reviewer",updatedAt:"2025-03-01T15:00:00Z"};
  const evidence = {...attr,version:1,scopeKey:before[0].alternatives[0].screen!.scopeKey,source:"Sample inspection",
    note:"Gate locked overnight.",asOf:"2025-02-27",access:"blocked",power:"open",staffing:"open",condition:"open",rights:"open"} as const;
  row.visitEvidence = evidence;
  const record = {siteId:row.id,version:1,choice:null,booking:null,evidence};
  const replay = recommendVisits([row]);
  const matches = (item:object, projection=replay) => nativeVisitsMatch(
    {rows:[row],filed:[],visitRecommendations:JSON.parse(JSON.stringify(projection))},new Map(),
    {canChoose:true,canCoordinate:true,visits:{[row.id]:item}});
  assert.equal(replay[0].alternatives[0].screen?.state,"blocked");
  assert.ok(matches(record));
  assert.equal(matches(record,before),false);
  for (const changes of [{actor:""},{version:0},{version:2},{asOf:"2025-02-30"},{power:"verified"},{source:""}]) {
    assert.equal(matches({...record,evidence:{...evidence,...changes}}),false);
  }
  const booking = {...attr,status:"Ready to arrange",confirmedDate:"2025-03-03",condition:"Earlier booking.",evidenceVersion:1};
  const updated = {...evidence,version:3};
  row.visitEvidence = updated;
  const retained = {...record,version:3,evidence:updated,booking};
  assert.ok(matches(retained,recommendVisits([row])));
  assert.equal(matches({...retained,booking:{...booking,evidenceVersion:4}},recommendVisits([row])),false);
});

test("live geography verifies the current operating polygon independently of the acquisition label", () => {
  const areas={features:[{properties:{id:"mia-current",city:"MIA"},geometry:{type:"Polygon",
    coordinates:[[[-80.3,25.5],[-80.1,25.5],[-80.1,25.7],[-80.3,25.7],[-80.3,25.5]]]}}]};
  const id="PIPE-MIA-9002";
  const features=[{properties:{deal_id:id,kind:"pipeline",address:"10 Example Road",coord_status:"listing",service_area_class:"outside"},
    geometry:{type:"Point",coordinates:[-80.2,25.6]}}];
  const row={id,city:"MIA",financeVisible:true,visitFacts:{serviceAreaMethod:"map-pin",serviceArea:"inside",recordedServiceArea:"outside",
    serviceAreaDistanceMi:0,serviceAreaPolygon:"Miami service area (current)"}};
  assert.ok(visitReachMatches([row],features,areas));
  assert.equal(visitReachMatches([{...row,visitFacts:{...row.visitFacts,serviceArea:"outside"}}],features,areas),false);
  assert.equal(visitReachMatches([{...row,visitFacts:{...row.visitFacts,serviceAreaPolygon:"MIA Extended ODD"}}],features,areas),false);
});

test("readback binds frame reach to the filed parcel evidence and independent current frame",async()=>{
  const id="PIPE-MIA-9002", city="MIA";
  const areas={features:[{properties:{id:"mia-current",city},geometry:{type:"Polygon",
    coordinates:[[[-80.3,25.5],[-80.1,25.5],[-80.1,25.7],[-80.3,25.7],[-80.3,25.5]]]}}]};
  const coverage={reviewedOn:"2026-01-15",countyStatus:"Address matched",county:"T-90 · 10 Example Road",space:"Site layout",
    countySource:"https://example.gov/arcgis/rest/services/Parcels/MapServer/0/query?where=APN%3D%27T-90%27",
    layoutSource:"https://distributedsites.com/space-review?site="+id};
  const register={sites:{[id]:{coverage}}};
  const bounds=[-80.205,25.605,-80.204,25.604];
  const sourceRow={summary:"Example property",status:"reviewed",cohort:"active",segment:"Test",revision:"eeeeeeeeeeee",
    recorded:null,baseline:"unconfirmed", zones:[{kind:"parking",label:"Side parking",points:[[10,10],[90,10],[90,90],[10,90]]}],
    image:{id:"aaaaaaaaaaaaaaaa",width:512,height:512,src:"/api/data/photos/aaaaaaaaaaaaaaaaaaaa.jpg",source:"Filed aerial",date:"2026-01-01",bounds}};
  const layouts={version:1,reviewedOn:"2026-01-09",sites:{[id]:sourceRow}};
  const current={reviewedOn:"2026-01-19",row:{...sourceRow,revision:"ffffffffffff"}};
  const row={id,city,financeVisible:true};
  const read=async(url:string)=>{assert.ok(url.endsWith(id));return {ok:true,json:async()=>({assessment:current})};};
  const frames=await readCanonicalVisitFrames([row],[],areas,undefined,register,layouts,read);
  const proof=frames!.get(id)!;
  assert.equal(proof.layoutRevision,current.row.revision);
  const facts={serviceAreaMethod:"reviewed-frame",serviceArea:"inside",serviceAreaPolygon:"Miami service area (current)",
    serviceAreaDistanceRangeMi:[0,0],serviceAreaFrame:proof};
  const match=(extra:object={},expected=frames)=>visitReachMatches([{...row,visitFacts:{...facts,...extra}}],[],areas,undefined,expected);
  assert.ok(match());
  assert.equal(match({serviceAreaDistanceMi:0}),false);
  assert.equal(match({serviceAreaDistanceRangeMi:[0.1,0.2]}),false);
  assert.equal(match({serviceAreaFrame:{...proof,bounds:[-80.29,25.61,-80.28,25.60]}}),false);
  assert.equal(match({serviceAreaFrame:{...proof,countySource:"https://example.org"}}),false);
  assert.equal(match({},new Map()),false);
  const moved={...current,row:{...current.row,image:{...current.row.image,id:"bbbbbbbbbbbbbbbb"}}};
  const absent=await readCanonicalVisitFrames([row],[],areas,undefined,register,layouts,
    async()=>({ok:true,json:async()=>({assessment:moved})}));
  assert.equal(absent!.size,0);
});
