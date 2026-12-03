import { isExcludedSite } from "../alerts/excluded";
import { InputError } from "../actions/text";
import { groundObservationSchema, type GroundObservation } from "./groundEvidence";

export type { GroundObservation };
export const GROUND_NOTE_PREFIX = "Ground observation v1\n";
const PIPE = /^PIPE-(PHX|LAS|MIA|SNA)-\d{4,}$/;
const UNIVERSE = /^(?:WB-(PHX|LAS|MIA|SNA)-\d+|(?:PHX|LAS|MIA|SNA)-U\d{1,6})$/;

export function groundObservationTarget(id: string): { targetKind: "site" | "deal"; targetId: string } | null {
  if (isExcludedSite(id)) return null;
  if (PIPE.test(id)) return { targetKind: "deal", targetId: id };
  return UNIVERSE.test(id) ? { targetKind: "site", targetId: id } : null;
}

export function groundObservationBody(observation: GroundObservation) {
  const checked = groundObservationSchema.safeParse(observation);
  if (!checked.success) throw new InputError(checked.error.issues[0]?.message || "Check the observation and its source.");
  const body = GROUND_NOTE_PREFIX + JSON.stringify(checked.data);
  if (body.length > 2000) throw new InputError("Shorten the observation and source reference to fit a team note.");
  return body;
}

export function readGroundObservation(body: string): GroundObservation | null {
  if (!body.startsWith(GROUND_NOTE_PREFIX) || body.length > 2000) return null;
  try {
    const parsed = groundObservationSchema.safeParse(JSON.parse(body.slice(GROUND_NOTE_PREFIX.length)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Validate even when a caller uses the ordinary note endpoint directly. */
export function validateGroundObservationNote(body: string, kind: string, id: string, parentId?: string | null) {
  if (!body.startsWith(GROUND_NOTE_PREFIX)) return;
  if (groundObservationTarget(id)?.targetKind !== kind || parentId) {
    throw new InputError("Save ground evidence on its acquisition site or Universe record.");
  }
  if (!readGroundObservation(body)) throw new InputError("The observation or its source is invalid.");
}

/** Notifications link the team back to the protected record for the source details. */
export function groundObservationNotification(body: string) {
  const observation = readGroundObservation(body);
  return observation ? "Ground observation recorded for " + observation.area + "." : body;
}
