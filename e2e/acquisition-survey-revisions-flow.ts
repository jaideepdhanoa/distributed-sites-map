import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { withConnectionString } from "../lib/actions/db";
import type { SurveyHistoryEntry, SurveyPreviewRow } from "../lib/acquisition/surveyRevisions";
import type { AcquisitionSite, AcquisitionSource } from "../lib/acquisition/serverTypes";
import { project } from "../scripts/acquisition/gmail_seal.mjs";

const revisions = "/api/acquisition/survey-revisions";
const mailbox = "survey@example.test";
const database = "postgres://postgres:postgres@127.0.0.1:" + Number(process.env.E2E_DATABASE_PORT || 55433) + "/postgres";

function fixture(packet: string, sequence: number, market: string, offMarket = false) {
  const items = Array.from({length: offMarket ? 1 : 12}, (_, i) => {
    const address = (101 + i) + " Synthetic Survey Road";
    const rent = i === 3 ? "" : (i === 6 && sequence === 3 ? "70" : "67") + " USD/SF/year";
    const evidence = ["Address: " + address, "Market: " + market, "Rent: " + rent];
    if (i === 1) evidence.push("Suite A: 8000 SF", "Suite B: 16000 SF");
    return { kind:"lead", location:"survey.pdf / page " + (i + 1), market, address, evidence:evidence.join("\n") };
  });
  const [, payload] = project({
    profileEmail:mailbox, classification:"confirmed", labelIds:["accepted"],
    messageId:packet + "-" + sequence, threadId:packet, receivedAt:`2030-01-0${sequence}T12:00:00Z`, items,
  }, {mailbox, label:"accepted"}) as [string, {records:{sourceKey:string; revision:string; address:string; sourceText:string}[]}];
  return {records:payload.records};
}

async function login(request:APIRequestContext, username:string) {
  const res = await request.post("/api/login",{data:{ username, password:process.env.E2E_PASSWORD || "e2e-pass-actions" }});
  expect(res.status()).toBe(200);
}

async function submit(request:APIRequestContext, data:ReturnType<typeof fixture>, key:string) {
  const headers = {Authorization:"Bearer e2e-survey-relay", "Idempotency-Key":key};
  const res = await request.post("/api/acquisition/import",{headers,data});
  expect(await res.json()).toMatchObject({imported:data.records.length, unchanged:0,replayed:false});
  const retry = await request.post("/api/acquisition/import",{headers,data});
  expect(await retry.json()).toMatchObject({replayed:true});
  const reread = await request.post("/api/acquisition/import",{headers:{...headers,"Idempotency-Key":key+"-retry"},data});
  expect(await reread.json()).toMatchObject({imported:0, unchanged:data.records.length});
  // The private runner receives only counts. This query finds the seeded test IDs without widening its response.
  const keys = data.records.map(r=>r.sourceKey);
  const rows = await withConnectionString(database,sql=>sql.query<{source_key:string;site_id:string}>(
    "SELECT source_key,site_id FROM acq_sources WHERE source_system='gmail' AND source_key=ANY($1::text[])",[keys]));
  const ids = new Map(rows.rows.map(row=>[row.source_key,row.site_id]));
  expect(ids.size).toBe(keys.length);
  return keys.map(key=>ids.get(key)!);
}

async function candidates(request:APIRequestContext, primaryId:string, incomingId:string):Promise<SurveyPreviewRow[]> {
  const response = await request.get(revisions,{params:{primaryId,incomingId}});
  expect(response.status()).toBe(200);
  return (await response.json()).options;
}

function selection(row:SurveyPreviewRow) {
  expect(row.candidates).toHaveLength(1);
  const {primary,predecessor} = row.candidates[0];
  const {incoming} = row;
  return {
    primaryId:primary.siteId, primaryKey:primary.key, primaryRevision:primary.revision, primaryVersion:primary.version,
    predecessorId:predecessor.siteId, predecessorKey:predecessor.key, predecessorRevision:predecessor.revision, predecessorVersion:predecessor.version,
    incomingId:incoming.siteId, incomingKey:incoming.key, incomingRevision:incoming.revision, incomingVersion:incoming.version,
    sameOffer:true,sameSuite:true,reason:"Confirmed the same synthetic offer and suites against both source versions.",
  };
}

async function inMarket(request:APIRequestContext, market:string) {
  const ids:string[]=[];
  let cursor:string|null=null;
  do {
    const params:Record<string,string> = {limit:"50"};
    if (cursor) params.cursor=cursor;
    const res=await request.get("/api/acquisition",{params});
    expect(res.status()).toBe(200);
    const page=await res.json() as {sites:AcquisitionSite[];nextCursor:string|null};
    ids.push(...page.sites.filter(s=>s.market===market).map(s=>s.id));
    cursor=page.nextCursor;
  } while(cursor);
  return ids.sort();
}

test("reviewed broker survey retains twelve actionable cases across an identical forward and a rent correction", async ({request,playwright,baseURL})=>{
  test.slow();
  const packet=randomUUID(), market="Survey "+packet;
  await login(request,"acqreviewer");
  const first=fixture(packet,1,market), forward=fixture(packet,2,market), correct=fixture(packet,3,market);
  const primary=await submit(request,first,packet+"-original");
  const primarySorted=[...primary].sort();
  expect(await inMarket(request,market)).toEqual(primarySorted);

  const caseIds:string[]=[];
  const writeHeaders={"Sec-Fetch-Site":"same-origin"};
  for(const id of primary) {
    const response=await request.post("/api/acquisition/cases",{headers:{...writeHeaders,"Idempotency-Key":randomUUID()},
      data:{action:"create",siteId:id,name:"Synthetic offer review",use:"Charging pit stop",route:"Lease"}});
    expect(response.status()).toBe(200);
    caseIds.push((await response.json()).id as string);
  }
  const reader=await playwright.request.newContext({baseURL});
  const restricted=await playwright.request.newContext({baseURL});
  try {
    await login(reader,"acqsourceviewer");
    await login(restricted,"projectreviewer");
    const native={siteId:primary[6],sourceSystem:"gmail",sourceKey:first.records[6].sourceKey};
    const publication="/api/acquisition/publication";
    const state=await (await request.get(publication,{params:native})).json();
    const published=await request.post(publication,{headers:{...writeHeaders,"Idempotency-Key":randomUUID()},
      data:{...native,action:"publish",revision:state.revision,expectedSummaryVersion:state.summaryVersion,summary:state.suggested}});
    expect(published.status(),await published.text()).toBe(200);
    for(const [index,delivery] of [forward,correct].entries()) {
      const incoming=await submit(request,delivery,packet+"-delivery-"+index);
      const rows=await candidates(request,primary[0],incoming[0]);
      expect(rows).toHaveLength(12);
      const changed=rows.filter(row=>row.candidates[0]?.kind==="correction");
      expect(changed).toHaveLength(index);
      if(index===1) expect(changed[0].incoming.key).toBe(correct.records[6].sourceKey);
      const body={options:rows.map(selection)};
      expect((await reader.get(revisions,{params:{primaryId:primary[0],incomingId:incoming[0]}})).status()).toBe(200);
      expect((await reader.post(revisions,{headers:writeHeaders,data:body})).status()).toBe(403);
      expect((await restricted.get(revisions,{params:{siteId:primary[0]}})).status()).toBe(403);
      expect((await restricted.post(revisions,{headers:writeHeaders,data:body})).status()).toBe(403);
      const headers={...writeHeaders,"Idempotency-Key":randomUUID()};
      const accepted=await request.post(revisions,{headers,data:body});
      expect(accepted.status(),await accepted.text()).toBe(200);
      const reviewed=await accepted.json();
      expect(reviewed.results).toHaveLength(12);
      expect(reviewed.results.filter((r:{kind:string})=>r.kind==="correction")).toHaveLength(index);
      const retry=await request.post(revisions,{headers,data:body});
      expect(await retry.json()).toMatchObject({replayed:true,results:reviewed.results});
      expect(await inMarket(request,market)).toEqual(primarySorted);
    }
    const current=await request.get("/api/acquisition",{params:{siteId:primary[6]}});
    const currentSite=(await current.json()).sites[0] as AcquisitionSite;
    expect(currentSite.id).toBe(primary[6]);
    expect(currentSite.sources.some(s=>s.isCurrent&&s.sourceText.includes("70 USD/SF/year"))).toBe(true);

    for(const [i,id] of primary.entries()) {
      const history=await reader.get(revisions,{params:{siteId:id}});
      expect(history.status()).toBe(200);
      const entries=(await history.json()).entries as SurveyHistoryEntry[];
      expect(entries.map(e=>e.kind).sort()).toEqual((i===6?["original","repeat","correction"]:["original","repeat","repeat"]).sort());
      expect(new Set(entries.map(e=>e.key))).toHaveProperty("size",3);
      expect(entries.every(e=>e.sourceUrl.endsWith("/#all/"+packet))).toBe(true);
      if(i===1||i===3||i===6) {
        for(const entry of entries) {
          const detail=await reader.get("/api/acquisition/detail",{params:{siteId:entry.siteId}});
          expect(detail.status()).toBe(200);
          const sources=(await detail.json()).sources as AcquisitionSource[];
          const source=sources.find(s=>s.sourceKey===entry.key&&s.revision===entry.revision);
          expect(source).toBeDefined();
          const originalVersion=entry.key===first.records[i].sourceKey;
          const relayVersion=entry.key===forward.records[i].sourceKey;
          const sourceRow=(originalVersion?first:relayVersion?forward:correct).records[i];
          expect(source!.sourceText).toBe(sourceRow.sourceText);
        }
      }
      const cases=await request.get("/api/acquisition/cases",{params:{siteId:id}});
      expect((await cases.json()).cases).toMatchObject([{id:caseIds[i],version:0,events:[]}]);
    }
    expect((await restricted.get("/api/acquisition/detail",{params:{siteId:primary[6]}})).status()).toBe(404);
    expect((await restricted.get("/api/acquisition/cases",{params:{siteId:primary[6]}})).status()).toBe(403);
    // The effective private offer may change while a summary continues to belong to the original native source.
    const summaryView=await restricted.get("/api/acquisition",{params:{siteId:primary[6]}});
    const displayed=(await summaryView.json()).sites as AcquisitionSite[];
    expect(displayed).toHaveLength(1);
    expect(displayed[0].sources).toEqual([]);
    expect(JSON.stringify(displayed)).not.toContain("USD/SF/year");
    const memberRef={...native,sourceKey:correct.records[6].sourceKey};
    expect((await request.get(publication,{params:memberRef})).status()).toBe(404);
    const livePublication=await (await request.get(publication,{params:native})).json();
    expect(livePublication.summary).toEqual(state.suggested);
    expect(livePublication.revision).toBe(first.records[6].revision);
    const withdrawn=await request.post(publication,{headers:{...writeHeaders,"Idempotency-Key":randomUUID()},data:{
      ...native,action:"withdraw",revision:livePublication.revision,expectedSummaryVersion:livePublication.summaryVersion,summary:null,
    }});
    expect(withdrawn.status(),await withdrawn.text()).toBe(200);
    const afterWithdrawal=await restricted.get("/api/acquisition",{params:{siteId:primary[6]}});
    expect((await afterWithdrawal.json()).sites).toEqual([]);
    expect(await inMarket(restricted,market)).toEqual([]);
    const unrelated=await submit(request,fixture(packet,4,"Other "+packet,true),packet+"-other");
    const mismatch=await candidates(request,primary[0],unrelated[0]);
    expect(mismatch).toHaveLength(1);
    expect(mismatch[0].candidates).toEqual([]);
    const history=await request.get(revisions,{params:{siteId:primary[0]}});
    const {entries,primaryVersion}=await history.json() as {entries:SurveyHistoryEntry[];primaryVersion:number};
    const previous=entries.find(e=>e.key===correct.records[0].sourceKey)!;
    const other=mismatch[0].incoming;
    const mismatchedReview={
      primaryId:primary[0], primaryKey:first.records[0].sourceKey, primaryRevision:first.records[0].revision, primaryVersion,
      predecessorId:previous.siteId, predecessorKey:previous.key, predecessorRevision:previous.revision, predecessorVersion:previous.version,
      incomingId:other.siteId, incomingKey:other.key, incomingRevision:other.revision, incomingVersion:other.version,
      sameOffer:true,sameSuite:true,reason:"Identical street address in another market.",
    };
    const refused=await request.post(revisions,{headers:{...writeHeaders,"Idempotency-Key":randomUUID()},data:{options:[mismatchedReview]}});
    expect(refused.status()).toBe(409);
    expect((await refused.json()).error).toContain("match");
    expect(await inMarket(request,"Other "+packet)).toEqual(unrelated);

    // Independent work reopens matching while the primary stays tied to the exact evidence its reviewer approved.
    const beforeSplit=await request.get("/api/acquisition",{params:{siteId:primary[6]}});
    const [pending]=(await beforeSplit.json()).sites as AcquisitionSite[];
    expect(pending.sources.some(s=>s.isCurrent&&s.sourceText.includes("70 USD/SF/year"))).toBe(true);
    const revisedHistory=await reader.get(revisions,{params:{siteId:primary[6]}});
    const revisedEntries=(await revisedHistory.json()).entries as SurveyHistoryEntry[];
    const member=revisedEntries.find(e=>e.kind==="correction")!;
    const independentCase=await request.post("/api/acquisition/cases",{headers:{...writeHeaders,"Idempotency-Key":randomUUID()},
      data:{action:"create",siteId:member.siteId,name:"Independent offer follow-up",use:"Service center",route:"Lease"}});
    expect(independentCase.status()).toBe(200);
    const afterSplit=await request.get("/api/acquisition",{params:{siteId:primary[6]}});
    const [pinned]=(await afterSplit.json()).sites as AcquisitionSite[];
    expect(pinned.surveyPrimary?.needsReview).toBe(true);
    expect(pinned.sources.some(s=>s.isCurrent&&s.sourceKey===member.key&&s.revision===member.revision&&s.sourceText===correct.records[6].sourceText)).toBe(true);
    expect(await inMarket(request,market)).toContain(member.siteId);
    const independent=await request.get("/api/acquisition/cases",{params:{siteId:member.siteId}});
    expect((await independent.json()).cases).toHaveLength(1);
    const updatedHistory=await reader.get(revisions,{params:{siteId:primary[6]}});
    const updated=await updatedHistory.json() as {primaryVersion:number;entries:SurveyHistoryEntry[]};
    const latest=updated.entries.find(e=>e.key===member.key)!;
    expect(latest.active).toBe(true);
    const undo=await request.post(revisions,{headers:{...writeHeaders,"Idempotency-Key":randomUUID()},data:{withdraw:{
      primaryId:primary[6],incomingId:member.siteId,reviewId:latest.reviewId,
      primaryVersion:updated.primaryVersion,incomingVersion:latest.version,reason:"Reopen both opportunities for separate review.",
    }}});
    expect(undo.status(),await undo.text()).toBe(200);
    const staleDecision=await request.post("/api/acquisition/decision",{headers:{...writeHeaders,"Idempotency-Key":randomUUID()},
      data:{siteId:primary[6],expectedVersion:pinned.version,decision:"pursue",reason:"Reviewed the earlier displayed corrected terms."}});
    expect(staleDecision.status(),await staleDecision.text()).toBe(409);
    const reopened=await request.get("/api/acquisition",{params:{siteId:primary[6]}});
    const [refreshed]=(await reopened.json()).sites as AcquisitionSite[];
    expect(refreshed.version).toBeGreaterThan(pinned.version);
    expect(refreshed.decision).toBeNull();
    expect(refreshed.sources.some(s=>s.isCurrent&&s.sourceText.includes("67 USD/SF/year"))).toBe(true);
  } finally {
    await reader.dispose();
    await restricted.dispose();
  }
});
