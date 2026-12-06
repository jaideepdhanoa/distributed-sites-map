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
  const baseline="2026-01-01";
  const schedule = new Map(input.map(job => [job.id,{queuedAt:baseline,lastAttemptAt:null as string|null,screenedInputs:false}]));
  const first=nextPhotoReviews(input,schedule,baseline,{acquisition:0,portfolio:0});
  assert.deepEqual(first.map(n=>n.job.id),[wash.id,"Z"]);
  const afterInterrupted = nextPhotoReviews(input,schedule,baseline,{acquisition:1,portfolio:0},first[0].lane);
  assert.equal(afterInterrupted[0].lane,"portfolio");
  assert.equal(nextPhotoReviews(input,schedule,baseline,{acquisition:1,portfolio:1},afterInterrupted[0].lane)[0].lane,"acquisition");
  schedule.get(wash.id)!.lastAttemptAt="2026-01-02";
  assert.deepEqual(nextPhotoReviews(input,schedule,baseline,{acquisition:1,portfolio:1}).map(n=>n.job.id),["Near","Z"]);
  const onlyActive=nextPhotoReviews([farther,near,repair],schedule,baseline,{acquisition:0,portfolio:0});
  assert.deepEqual(onlyActive.map(n=>n.job.id),["Near","Far"]);
});

test("changed and new sites get turns through a full cache refresh and the initial backfill keeps advancing", () => {
  const ids=["changed","new","backfill","#refresh","other-lane"];
  const jobs=ids.map(id=>({...wash,id,cohort:id==="other-lane" ? "dropped" : "active"}));
  const baseline="2026-01-01";
  const schedule=new Map(ids.map(id=>[id,{
    queuedAt:id==="changed" ? "2026-01-02" : id==="new" ? "2026-01-03" : baseline,
    lastAttemptAt:null as string|null,screenedInputs:id==="#refresh"
  }]));
  const picked=Array.from({length:5},(_,turn)=>{
    const result=nextPhotoReviews(jobs,schedule,baseline,{acquisition:turn,portfolio:turn});
    assert.equal(result[1].job.id,"other-lane");
    const id=result[0].job.id;
    schedule.get(id)!.lastAttemptAt="2026-01-1"+turn;
    return id;
  });
  assert.deepEqual(picked,["changed","backfill","new","#refresh","changed"]);
});
