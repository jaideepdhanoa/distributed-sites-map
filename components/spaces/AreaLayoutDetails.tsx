import type { ReactNode } from "react";
import type { GroundObservation } from "@/lib/spaces/groundEvidence";
import { kinds, type Zone } from "@/lib/spaces/options";
import type { ParcelCase } from "@/lib/spaces/parcelLayout";
import type { PhotoCheck } from "@/lib/spaces/photoChecks";
import { isHistoricalCapture } from "@/lib/spaces/angleCoverage";
import { PhotoSource } from "./PhotoFitChecks";

const purpose: Record<Zone["kind"], string> = {
  ground: "Reviewed to see whether part of this ground could be paved for charging.",
  parking: "Reviewed to see whether existing parking spaces could be released for charging.",
  vacuum: "Reviewed to see whether part of the vacuum row could be released while the wash operates.",
  apron: "Reviewed to see whether charging could fit alongside vehicle movements and queuing.",
  pad: "Reviewed for charging on the existing pad while keeping vehicle access open.",
  storage: "Reviewed to see whether stored vehicles could be relocated to make room for charging.",
  bay: "Reviewed to see how many charging stalls could fit if this bay were converted.",
  clear: "Reserved for vehicle access or operations. Charging stalls must stay outside this area.",
};

function contribution(layout: ParcelCase, label: string) {
  let area = 0, total = 0;
  for (const row of layout.rows) {
    total += row.count;
    if (row.area === label) area += row.count;
  }
  return { area, total };
}

type Props = {
  zone: Zone;
  unique: boolean;
  current?: ParcelCase;
  parent?: ParcelCase;
  custom: boolean;
  personal?: boolean;
  excluded: boolean;
  cases: ParcelCase[];
  ready: boolean;
  loading: boolean;
  inTrial: boolean;
  sharedCondition?: string;
  evidence: GroundObservation[];
  children: ReactNode;
  checks?: PhotoCheck[];
  onLayout: (layout: ParcelCase) => void;
  onOverview: () => void;
};

export default function AreaLayoutDetails({ zone, unique, current, parent, custom, personal, excluded, cases, ready, loading, inTrial, sharedCondition, evidence, checks, onLayout, onOverview, children }: Props) {
  const selected = current && unique ? contribution(current, zone.label) : undefined;
  const alternatives = unique ? cases.flatMap(candidate => {
    if (!custom && parent === candidate) return [];
    const count = contribution(candidate, zone.label);
    return count.area ? [{ candidate, ...count }] : [];
  }) : [];
  const observations = unique ? checks?.filter(c => c.anchored && !c.referenceOnly && !c.route && c.area === zone.label) : undefined;
  const observation = observations?.find(c => !isHistoricalCapture(c.date) && c.effect === "constraint")
    ?? observations?.find(c => !isHistoricalCapture(c.date)) ?? observations?.[0];
  const hold = zone.fitHold === "footprint" ? "The mapped footprint needs verification."
    : zone.fitHold === "aisle" ? "The vehicle approach or drive aisle needs verification." : "";
  return <section className="space-area-layout" aria-label="Selected area and charging layouts">
    <h3 data-testid="map-space-title">{zone.label}</h3>
    <p><b>{kinds[zone.kind].label}.</b> {purpose[zone.kind]} { /\bfrontage\b/i.test(zone.label) && "Frontage means the side facing the street."}</p>
    <div className="space-area-contribution" aria-live="polite">
      {selected && current ? <>
        <strong>{selected.area} of {selected.total} modeled stalls</strong>
        <span>{personal ? "From this area in your personal combination." : <>From this area in {custom ? "your combination based on " : sharedCondition ? "the shared drawing, " : "the drawing, "}{current.name}.</>}</span>
        {excluded && <span>You excluded this area from the combination.</span>}
      </> : <span>{!unique ? "This area name matches multiple outlines. Its stall contribution is unknown."
        : loading ? "Loading this site’s drawing…"
        : inTrial ? "A row trial is displayed. Choose a site layout to compare this area’s contribution."
        : "No current site drawing is selected or available to establish this area’s stall contribution."}</span>}
    </div>
    {evidence.map(note => <p key={note.id}><b>{note.approach ? "Approach finding" : "Area finding"}</b> · {note.source.kind.replaceAll("-", " ")} · {note.source.date}<br/>{note.detail}</p>)}
    {observation && <p>{observation.observation} <PhotoSource source={observation}/></p>}
    {(hold || zone.useRight?.status === "unavailable" || observation?.nextCheck || zone.check || kinds[zone.kind].check) && <p>
      <b>What to check</b><br/>{hold && <>{hold} </>}{zone.useRight?.status === "unavailable" && <>Use of this area is unavailable. </>}
      {observation?.nextCheck || zone.check || kinds[zone.kind].check}
    </p>}
    {sharedCondition && <p><b>Shared acquisition condition</b><br/>{sharedCondition}</p>}
    {current?.condition && current.condition !== sharedCondition && <details className="disclosure">
      <summary className="disclosure">{custom ? "Original layout assumptions" : "Layout assumptions"}</summary>
      <p>{current.condition}</p>
    </details>}
    {ready && unique && !personal && <div className="space-area-alternatives">
      {alternatives.length ? <>
        <b>Other layouts using this area</b>
        <ul>{alternatives.map(({candidate, area, total}) => <li key={candidate.mixId ?? candidate.name}>
          <button type="button" className="text-link" aria-label={"Show layout " + candidate.name} onClick={() => onLayout(candidate)}>{candidate.name}</button>
          <span>{area} here · {total} sitewide</span>
        </li>)}</ul>
      </> : <p>{selected?.area ? "No other compatible drawing uses this area." : "No compatible drawing on file uses this area."}</p>}
    </div>}
    {children}
    <button type="button" className="text-link" onClick={onOverview}>View whole layout</button>
  </section>;
}
