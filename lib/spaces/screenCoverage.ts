import {currentPhotoChecks} from "./photoChecks";
import { hasGroundCoverage } from "./groundEvidence";
import { kinds, type Assessment } from "./options";

export type ScreenCoverage = {
  basis: "parcel-aerial" | "site-plan" | "ground-evidence" | "pending";
  areas: number;
  areasWithEvidence: number;
  questions: {area: string; check: string}[];
};

/** Completeness of the inspection is independent of its result. A documented obstruction counts as reviewed. */
export function screenCoverage(assessment?: Assessment | null, businessType?: string | null, eligiblePhotoCount = 0,
  currentZones=assessment?.zones, outlinesCurrent=true): ScreenCoverage {
  const zones = currentZones?.filter(z => z.kind !== "clear") ?? [];
  const covered = new Set(assessment ? zones.filter(zone => hasGroundCoverage(assessment, zone)) : []);
  const derived=currentPhotoChecks(assessment ?? undefined,zones,outlinesCurrent);
  for (const zone of zones) if (derived.some(check=>check.anchored && check.area===zone.label)) covered.add(zone);
  const questions = zones.filter(zone => !covered.has(zone)).map(zone => ({
    area:zone.label, check:zone.check?.trim() || kinds[zone.kind].check,
  }));
  for (const item of derived) if (!questions.some(q=>q.area===item.area && q.check===item.nextCheck)) questions.push({area:item.area,check:item.nextCheck});
  const mapped = new Set(zones.map(zone => zone.kind));
  const category = (businessType || assessment?.segment || "").toLowerCase();
  const wash = /wash|lavado/.test(category) || mapped.has("vacuum");
  const repair = /repair|automotive|mechanic|tire|collision|lube/.test(category);
  const yard = /yard|industrial|trucking|storage/.test(category);
  if (!mapped.has("ground") && !mapped.has("pad")) questions.push({
    area:"Side and rear ground",check:"Check the entire inside parcel edge for a separate row. Identify drainage, landscaping or a neighbor's land before drawing it.",
  });
  if (!mapped.has("parking")) questions.push({
    area:"Independent parking",check:"Look for a curbside or end row reachable from the entrance. Establish which spaces customers or tenants need at peak.",
  });
  if (wash && !mapped.has("bay")) questions.push({
    area:"Wash and detail bays",check:"Check for a former detail tenant or unused end bay. Measure its exit and record the wash income displaced by any conversion.",
  });
  const route = wash ? "Trace the wash queue, vacuum traffic and bay exit. Check whether fleet vehicles could enter and leave during the busiest period."
    : repair ? "Trace customer drop-off, cars waiting for repair and the tow truck's path alongside the proposed rows."
    : yard ? "Trace loading and truck turns through the yard. Identify any area the tenant can release with independent access."
    : "Trace a route from the street through the proposed stalls and back out. Check gates, shared access and turning room during operating hours.";
  if (covered.size !== zones.length || !zones.length) questions.push({area:"Entrance and exit",check:route});
  if (!assessment?.image) questions.push({area:"Parcel and scale",check:"Obtain a parcel-matched, scaled plan before converting potential areas into a stall count."});
  if (eligiblePhotoCount > 0 && !assessment?.groundReview) questions.push({area:"Filed ground photos",check:"Check the permitted photos against these areas and locate each observation on the parcel."});
  const basis = covered.size ? "ground-evidence" : assessment?.image?.kind === "site-plan" ? "site-plan"
    : assessment?.image && assessment.image.kind !== "site-photo" ? "parcel-aerial" : "pending";
  return {basis,areas:zones.length,areasWithEvidence:covered.size,questions};
}

type PortfolioScreen = {
  kind: "pipeline" | "universe";
  groundFit?: {status: "verified" | "conditional" | "hold"};
  screenCoverage: ScreenCoverage;
};

export function groundInventory(rows: PortfolioScreen[]) {
  const records = {pipeline:0, universe:0, supported:0, conditional:0, held:0, awaitingEvidence:0};
  const screening = {drawnAreas:0, areasWithEvidence:0, parcelAerialOnly:0, planOnly:0, awaitingPlanOrSource:0};
  for (const row of rows) {
    records[row.kind]++;
    switch (row.groundFit?.status) {
      case "verified": records.supported++; break;
      case "conditional": records.conditional++; break;
      case "hold": records.held++; break;
      default: records.awaitingEvidence++;
    }
    const screen = row.screenCoverage;
    screening.drawnAreas += screen.areas;
    screening.areasWithEvidence += screen.areasWithEvidence;
    if (screen.basis === "parcel-aerial") screening.parcelAerialOnly++;
    if (screen.basis === "site-plan") screening.planOnly++;
    if (screen.basis === "pending") screening.awaitingPlanOrSource++;
  }
  return {records, screening};
}
