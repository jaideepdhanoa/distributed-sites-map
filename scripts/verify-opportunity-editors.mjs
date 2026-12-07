import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";

export class EditorReadError extends Error {}

/** Each editor rebuilds the same portfolio. Read one at a time and retry only transient GET failures. */
export async function editorProjectionsMatch(examples, read) {
  let match = true;
  for (const row of examples) {
    const path = "/api/actions/charging?site=" + encodeURIComponent(row.id);
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt) await sleep(1000);
      try {
        const reply = await read(path);
        if (reply.ok) {
          const { site, source } = await reply.json();
          if (source !== row.charging.sourceRevision || site.charging?.selected !== row.charging.selected ||
              !isDeepStrictEqual(site.chargingSpace, row.chargingSpace) ||
              !isDeepStrictEqual(site.charging?.preliminary, row.charging.preliminary) ||
              !isDeepStrictEqual(site.charging?.offerCase, row.charging.offerCase)) match = false;
          break;
        }
        if (reply.status !== 408 && reply.status !== 429 && reply.status < 500) {
          match = false;
          break;
        }
      } catch (error) {
        if (error?.name !== "TimeoutError" && error?.name !== "AbortError" &&
            !(error instanceof TypeError && error.message === "fetch failed")) throw error;
      }
      if (attempt === 1) throw new EditorReadError("Charging editor GET failed after its retry.");
    }
  }
  return match;
}
