import assert from "node:assert/strict";
import test from "node:test";
import { nextGroundJobs, nextPhotoReviews, priorityWash, spaceCoverage } from "../../lib/spaces/groundQueue";

const wash = {id:"A",cohort:"active",serviceArea:"inside",operating:"Confirmed operating wash",businessType:"Self-serve car wash",ground:false};

test("eligible inside-area operating washes lead, with multiple-view evidence first", () => {
  const others = [
    {...wash,id:"Q",operating:"Operating status unconfirmed",ground:true},
    {...wash,id:"X",serviceArea:"outside",ground:true}, {...wash,id:"Y",cohort:"dropped",ground:true},
    {...wash,id:"S",operating:"Not operating",ground:true}, {...wash,id:"B",businessType:"Auto repair",ground:true},
    {...wash,id:"N",operating:"",ground:true}, {...wash,id:"Z",operating:"No evidence of an operating wash",ground:true},
    {...wash,id:"T",businessType:"Truck wash",ground:true},
  ];
  assert.ok(priorityWash(wash));
  assert.ok(others.every(site => !priorityWash(site)));
  const jobs = [...others,wash,{...wash,id:"W",ground:true}];
  const picked = nextGroundJobs(jobs,null,2);
  assert.deepEqual(picked.map(next => next.job.id),["W","A"]);
  assert.ok(others.some(site => site.id === nextGroundJobs(jobs,picked[1].cursor,1)[0].job.id));
});

test("physical coverage counts known parcel groups and keeps unresolved and unlinked records separate", () => {
  const pair = [{id:"A",physicalSiteId:"verified-one"},{id:"B",physicalSiteId:"verified-one"}];
  assert.deepEqual(spaceCoverage([...pair, {id:"C",linkedSiteIds:["D"]}, {id:"D",linkedSiteIds:["C"]}, {id:"E"}]), {
    records:5, verifiedPhysicalSites:1, recordsOnVerifiedSites:2, unresolvedLinkedRecords:2, unlinkedRecords:1,
  });
  assert.equal(spaceCoverage([pair[0]]).verifiedPhysicalSites,1);
  assert.equal(spaceCoverage([]).verifiedPhysicalSites,0);
});

test("new in-area and nearby acquisitions have their own turn during the historical sweep",()=>{
  const near={...wash,id:"Near",serviceArea:"near_0_5"};
  const farther={...wash,id:"Far",serviceArea:"near_5_10"};
  const repair={...wash,id:"Repair",businessType:"Auto repair"};
  const historic={...wash,id:"Z",cohort:"dropped",ground:true};
  const input=[repair,farther,historic,near,wash];
  const first=nextPhotoReviews(input,null,"0:Y");
  assert.deepEqual(first.map(n=>n.job.id),[wash.id,"Z"]);
  assert.deepEqual(nextPhotoReviews(input,first[0].cursor,first[1].cursor).map(n=>n.job.id),["Near","Z"]);
  const onlyActive=nextPhotoReviews([farther,near,repair],null,null);
  assert.deepEqual(onlyActive.map(n=>n.job.id),["Near","Far"]);
});
