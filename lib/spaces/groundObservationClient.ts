import type { StoredGroundObservation } from "./groundObservationStore";
import type { Note } from "../actions/notes";
import { groundObservationBody, groundObservationTarget, type GroundObservation } from "./groundObservationNote";

/** Keep the same request key and observation when retrying an unconfirmed submission. */
export async function saveGroundObservation(siteId: string, observation: GroundObservation, idempotencyKey: string) {
  const target = groundObservationTarget(siteId);
  if (!target) throw Error("Choose an available acquisition site.");
  const body = groundObservationBody(observation);
  const response = await fetch("/api/actions/notes", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": idempotencyKey },
    body: JSON.stringify({ ...target, body }),
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error || "The observation could not be saved.");
  const created: Note = result.note;
  const verify = await fetch("/api/actions/notes?" + new URLSearchParams(target), { cache: "no-store" });
  if (!verify.ok || !(await verify.json()).notes?.some((note: Note) =>
    !note.deleted && note.id === created.id && note.body === body && note.targetId === siteId
  )) {
    throw Error("Save unconfirmed. Retry to verify this observation.");
  }
  window.dispatchEvent(new Event("space-ground-saved"));
  return created;
}

export async function fetchGroundObservations(siteId: string, signal?: AbortSignal): Promise<StoredGroundObservation[]> {
  const target = groundObservationTarget(siteId);
  if (!target) throw Error("Choose an available acquisition site.");
  const response = await fetch("/api/actions/notes?" + new URLSearchParams({ ...target, view: "ground-observations" }), {
    signal, cache: "no-store",
  });
  if (!response.ok) throw Error("The saved observations could not be loaded.");
  return (await response.json()).observations;
}
