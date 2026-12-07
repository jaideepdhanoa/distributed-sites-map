import assert from "node:assert/strict";
import test from "node:test";
import { depotAssessmentPassages } from "../../lib/acquisition/depotAssessmentPassages";
import type { DepotDocumentView, DepotRegion } from "../../lib/acquisition/depotDocuments";

test("only the offer's current matched passages enter each assessment family, retaining source and annotation lineage",()=>{
  const regions:DepotRegion[]=[
    {kind:"power",text:"Utility service label: 400 A",box:[0,0,.1,.1]},
    {kind:"access",text:"A reviewer located the eastern gate.",basis:"reviewed",box:[.2,.2,.4,.4]},
  ];
  const doc:DepotDocumentView={id:"doc",siteId:"offer",resultId:"result",title:"Example plan",origin:"source",
    rightsBasis:"Internal review",status:"extracted",sourceHref:null,sourceDate:"2030-01-01",documentHref:null,
    reason:null,matchBasis:"Exact premises",premises:"Example",sourceLabel:"Example plan",revision:"r1",
    pages:[{page:3,width:100,height:100,source:"text",match:"matched",imageHref:null,regions},
      {page:4,width:100,height:100,source:"ocr",match:"unresolved",imageHref:null,regions}]};
  const offers=[doc,{...doc,siteId:"other"},{...doc,resultId:null},{...doc,status:"revoked" as const}];
  for (const [family,criterion] of [["service","shop-power"],["parking","lot-power"],["charging","power"]] as const) {
    const readings=depotAssessmentPassages(offers,"offer",family);
    assert.equal(readings.size,2);
    assert.deepEqual(readings.get(criterion),[{documentId:"doc",resultId:"result",page:3,region:0,title:"Example plan",sourceDate:"2030-01-01",text:regions[0].text,annotation:false}]);
    assert.deepEqual(readings.get("access"),[{documentId:"doc",resultId:"result",page:3,region:1,title:"Example plan",sourceDate:"2030-01-01",text:regions[1].text,annotation:true}]);
  }
});
