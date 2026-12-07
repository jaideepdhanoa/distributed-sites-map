import assert from "node:assert/strict";
import test from "node:test";
import { EditorReadError, editorProjectionsMatch } from "../../scripts/verify-opportunity-editors.mjs";

const row = {
  id: "synthetic",
  chargingSpace: { layouts: [{ mixId: "sample", stalls: 3 }] },
  charging: { sourceRevision: "v1", selected: null, preliminary: { layouts: [] }, offerCase: null },
};
const payload = { site: row, source: "v1" };

test("editor reads finish before the next example starts, including response bodies", async () => {
  let active = 0, count = 0;
  const read = async () => {
    assert.equal(active++, 0);
    return { ok: true, json: async () => {
      await Promise.resolve();
      active--;
      count++;
      return payload;
    } };
  };
  assert.equal(await editorProjectionsMatch([row, row, row], read), true);
  assert.equal(count, 3);
});

test("a transient charging GET can recover once, including a timeout reading its body", async () => {
  let calls = 0;
  const read = async () => ++calls === 1
    ? { ok: true, json: async () => { throw new DOMException("timed out", "TimeoutError"); } }
    : Response.json(payload);
  assert.equal(await editorProjectionsMatch([row], read), true);
  assert.equal(calls, 2);
});

test("repeated transient failures stay failed and non-transient responses stay distinct", async () => {
  let calls = 0;
  await assert.rejects(editorProjectionsMatch([row], async () => {
    calls++;
    return new Response(null, { status: 503 });
  }), EditorReadError);
  assert.equal(calls, 2);
  let denied = 0;
  assert.equal(await editorProjectionsMatch([row], async () => {
    denied++;
    return new Response(null, { status: 403 });
  }), false);
  assert.equal(denied, 1);
});

test("well-formed responses must still match all five projected fields", async () => {
  const changes = [
    { ...payload, source: "other" },
    { ...payload, site: { ...row, chargingSpace: {} } },
    ...["selected", "preliminary", "offerCase"].map(key => ({
      ...payload, site: { ...row, charging: { ...row.charging, [key]: "changed" } },
    })),
  ];
  for (const changed of changes) {
    assert.equal(await editorProjectionsMatch([row], async () => Response.json(changed)), false);
  }
});
