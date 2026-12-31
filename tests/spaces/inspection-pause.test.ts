import assert from "node:assert/strict";
import test from "node:test";
import {browserQueueState} from "../../lib/spaces/browserQueue";
import {eligibleInspectionSite} from "../../lib/spaces/inspectionScope";
import {inventorySpaceSites} from "../../lib/spaces/spacePortfolio";

test("seller holds suspend the browser schedule without removing a map record or changing its stage",()=>{
  const id="PIPE-PHX-9911";
  const deal={properties:{deal_id:id,kind:"pipeline",city:"PHX",stage:"Desk",address:"100 Example St"}};
  function current(disposition:string,next="",unavailable=false) {
    const inputs={stage:"Desk",land:false,segment:"",control:false,unavailable,section:"",screen:null,recorded:null};
    const sites=inventorySpaceSites([deal],[],[],{[id]:inputs},undefined,{[id]:{primary:{disposition,next}}});
    assert.equal(sites.length,1);
    assert.equal(sites[0].stage,"Desk");
    return sites[0];
  }
  const pending={review:null,locationChanged:false};
  for(const item of [current("Watch availability"),current("Hold"),current("Investigate","",true),
    current("Shortlist","Wait for the seller to reopen discussions.")]) {
    assert.equal(eligibleInspectionSite(item),false);
    assert.equal(browserQueueState(item,pending).state,"held");
  }
  const released=current("Shortlist","Seller reopened after a pause. Review access.");
  assert.equal(eligibleInspectionSite(released),true);
  assert.equal(browserQueueState(released,pending).state,"ready");
});
