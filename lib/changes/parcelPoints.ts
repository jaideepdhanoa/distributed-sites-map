import { createHash } from "node:crypto";

// One private manifest. The production handler and source reader use the same byte-level check.
const digest = "be0c52113f2a56dd85b5975634b247faa5d99be7eb3c3a9c40045837ea851d75";
export const key = "parcel-points-" + digest;
export const expires = Date.parse("2026-12-31T12:00:00Z");
type Point = { lat: number; lng: number };
export type Correction = {
  id: string; linked: string; address: string; apn: string; market: string; stage: string;
  old: Point; point: Point; source: string; views: string;
};
export type Current = {
  site_id: string; universe_id: string; address: string; apn: string; market: string; stage: string;
  lat: string; lng: string; coord_status: string; photo_status: string; version: number | string;
  fact_sources: Record<string, string> | null; reserved: unknown; open_fields: number;
};

export function approved(raw: string): Correction[] {
  if (raw.length > 4096 || createHash("sha256").update(raw).digest("hex") !== digest) throw Error("manifest");
  const { cases } = JSON.parse(raw) as {cases: Correction[]};
  if (cases.length !== 2 || cases[0].id === cases[1].id) throw Error("manifest");
  return cases;
}

const clean = (s: string) => s.trim().toUpperCase().replace(/\s+/g, " ");
const parcel = (s: string) => clean(s).replace(/[. -]/g, "");
export function samePoint(row: Current, p: Point) {
  return (["lat", "lng"] as const).every(k => !!row[k] && Math.abs(Number(row[k]) - p[k]) < 1e-7);
}

export function guard(row: Current, c: Correction) {
  if (!row || row.site_id !== c.id || row.market !== c.market || row.universe_id !== c.linked ||
      parcel(row.apn) !== parcel(c.apn) || ![clean(c.address), c.market + " " + clean(c.address)].includes(clean(row.address)) ||
      row.stage !== c.stage || clean(row.photo_status || "") === "DEFERRED" ||
      !Number.isSafeInteger(Number(row.version)) || Number(row.version) <= 0) throw Error("identity");
}

export function plan(row: Current, c: Correction) {
  guard(row, c);
  if (row.open_fields || clean(row.coord_status) !== "GEOCODED" || !samePoint(row, c.old)) throw Error("stale");
  return {
    site_id: c.id, entity_type: "site", expected_version: Number(row.version), source: c.source,
    payload: { lat: c.point.lat, lng: c.point.lng, sources: { lat: c.source, lng: c.source } },
  };
}

export function verify(before: Current, after: Current, correction: Correction, version: number) {
  guard(after, correction);
  if (Number(after.version) !== version || !samePoint(after, correction.point) ||
      after.fact_sources?.lat !== correction.source || after.fact_sources?.lng !== correction.source ||
      JSON.stringify(before.reserved) !== JSON.stringify(after.reserved)) throw Error("readback");
}
