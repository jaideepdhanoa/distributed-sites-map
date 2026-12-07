import assert from "node:assert/strict";
import test from "node:test";
import { readEnrollmentManifest, requestEnrollment } from "../../app/acquisition/document-enrollment/manifest";

const blob = (value: unknown) => new Blob([JSON.stringify(value)], { type: "application/json" });
const commands = [{ action: "example", marker: "synthetic private value" }];
const semantic = { version: 2, worksheets: [{ worksheet: "example" }], references: [{ source: "example" }] };
const receipt = {
  status: "completed", release: "a".repeat(40), digest: "b".repeat(64),
  counts: { worksheets: 2, ordinaryLinks: 3, nativeLinks: 4 },
  receipt: { actor: "synthetic-reviewer", when: "2030-01-01T12:30:00Z" }
};

test("preserves the exact approved manifest contents for validation", async () => {
  assert.deepEqual(await readEnrollmentManifest(blob(semantic)), semantic);
});

test("rejects changed envelopes, invalid JSON and oversized files without including their contents", async () => {
  for (const invalid of [[], {}, commands, {version: 1, commands}, {version: 3, commands}, {...semantic, allowPageImages: true},
    {version: 1, commands, allowSharedProperty: true}, {...semantic, references: []}]) {
    await assert.rejects(readEnrollmentManifest(blob(invalid)), {message: "Choose a supported enrollment manifest in JSON format."});
  }
  await assert.rejects(readEnrollmentManifest(new Blob(["synthetic private value"])), /supported enrollment manifest/);
  await assert.rejects(readEnrollmentManifest(new Blob([new Uint8Array(4 * 1024 * 1024 + 1)])), /4 MB/);
});

test("reads a release-scoped receipt and sends only the requested private operation to the same origin", async t => {
  const calls: {url: string; init?: RequestInit}[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    calls.push({url, init});
    return Response.json(receipt);
  });
  assert.deepEqual(await requestEnrollment(), receipt);
  assert.equal(calls[0].init?.body, undefined);
  assert.deepEqual(await requestEnrollment("preview", await readEnrollmentManifest(blob(semantic)), receipt.release), receipt);
  assert.deepEqual(await requestEnrollment("apply", await readEnrollmentManifest(blob(semantic)), receipt.release), receipt);
  for (const { url, init } of calls) {
    assert.equal(url, "/api/acquisition/depot-document-enrollment");
    assert.equal(init?.credentials, "same-origin");
    assert.equal(init?.cache, "no-store");
    assert.equal(init?.redirect, "error");
  }
  assert.deepEqual(JSON.parse(String(calls[1].init?.body)), {...semantic, action: "preview", release: receipt.release});
  assert.deepEqual(JSON.parse(String(calls[2].init?.body)), {...semantic, action: "apply", release: receipt.release});
});

test("redacts errors and refuses incomplete confirmation", async t => {
  let response = new Response("synthetic private value", {status: 409});
  t.mock.method(globalThis, "fetch", async () => response);
  await assert.rejects(requestEnrollment(), /on hold or has changed/);
  response = Response.json({...receipt, receipt: undefined});
  await assert.rejects(requestEnrollment(), /incomplete enrollment receipt/);
  response = Response.json({...receipt, counts: {...receipt.counts, nativeLinks: -1}});
  await assert.rejects(requestEnrollment(), /incomplete enrollment receipt/);
  response = new Response("synthetic private value");
  await assert.rejects(requestEnrollment(), /unreadable enrollment receipt/);
  response = new Response("synthetic private value", {status: 403});
  await assert.rejects(requestEnrollment(), /unavailable for this account/);
});
