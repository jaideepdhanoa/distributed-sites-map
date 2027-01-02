import { useId, useState } from "react";
import type { GuideMode } from "@/lib/spaces/layoutAnnotations";
import { GuideModes, GuideToggle } from "./LayoutGuide";
import { ChevronDown } from "lucide-react";
import { spaceMapColors } from "@/lib/spaces/mapColors";
import { pathColor, conflictColor, parcelColor } from "./VehicleApproach";

const labels = {
  outdoor: "Outdoor area under review",
  bay: "Candidate bay",
  stalls: "Modeled charging stall",
  aisles: "Drive aisle",
  focused: "Selected area",
  clear: "Keep clear",
  approach: "Vehicle approach",
  parcel: "Parcel boundary",
  studyParcel: "Approximate study parcel",
  count: "Mapped areas per site",
} as const;

type Symbol = keyof typeof labels;

export function SpaceMapSwatch({ symbol, source = false, conflict = false }: { symbol: Symbol; source?: boolean; conflict?: boolean }) {
  const color = symbol === "parcel" ? "#f7f3ea" : symbol==="studyParcel" ? parcelColor :
    symbol==="approach" ? (conflict ? conflictColor : pathColor) : spaceMapColors[symbol];
  const line = symbol === "approach" || symbol === "parcel" || symbol === "studyParcel";
  return (
    <svg className="space-key-swatch" width="23" height="17" viewBox="0 0 23 17" aria-hidden="true">
      <rect width="23" height="17" rx="3" fill="#37483f" />
      {symbol === "count" ? <>
        <circle cx="11.5" cy="8.5" r="7" fill={color} stroke="white" />
        <text x="11.5" y="11.5" fill="white" fontSize="9" textAnchor="middle">3</text>
      </> : line ? (
        <><path d="M2 12 L10 5 L21 5" fill="none" stroke={color}
          strokeWidth={symbol === "parcel" ? 1.2 : 2} strokeDasharray={symbol === "approach" ? "4 2" : undefined} />
        {symbol==="approach" && <path d="M16 1 L22 5 L16 9 Z" fill={color} />}</>
      ) : symbol === "clear" && source ? (
        <path d="M3 3H20V14H3ZM3 10L10 3M6 14L17 3M13 14L20 7" fill="none" stroke={color} strokeWidth="1.3" />
      ) : symbol === "stalls" ? (
        <path d="M4 3H19V14H4ZM11.5 3V14" fill={color} stroke="#97ceed" strokeWidth="1.1" />
      ) : (
        <rect x="3" y={symbol === "aisles" ? 6 : 3} width="17" height={symbol === "aisles" ? 5 : 11}
          fill={color} fillOpacity={symbol === "focused" ? .7 : .45} stroke={color}
          strokeWidth={symbol === "focused" ? 2.3 : 1.4} strokeDasharray={symbol === "outdoor" || symbol === "bay" ? "4 2" : undefined} />
      )}
    </svg>
  );
}

export default function SpaceMapKey({ site, source, overlays, guide, onGuide, mode, onMode, hasApproach, conflict, studyParcel }: {
  hasApproach?: boolean; conflict?: boolean; studyParcel?: boolean;
  mode: GuideMode; onMode: (mode:GuideMode)=>void;
  site: boolean; source: boolean; overlays: boolean; guide?: boolean; onGuide?: (shown:boolean)=>void;
}) {
  const [open, setOpen] = useState(false);
  const panel = useId();
  const approach = site && overlays && hasApproach;
  const preview: Symbol[] = overlays ? (site ? [approach ? "approach" : "outdoor", "stalls"] : ["count"]) : [];
  const entries: [Symbol, string][] = [
    ["outdoor", "Ground, parking or working space reviewed for charging. It may yield zero stalls."],
    ["bay", "Wash or service bay studied for conversion."],
    ["stalls", "Each blue rectangle is one modeled charging stall in the displayed drawing."],
    ["aisles", "Room reserved for vehicles to maneuver."],
    ["clear", source ? "Hatched space reserved for access or operations." : "Space reserved for access or operations."],
    ["focused", "Outlined area selected for inspection."],
  ];
  if (approach) entries.unshift(["approach", conflict
    ? "Orange marks a blocked path. Check access before pricing."
    : "Follow the arrows from the circle to the square. The trace ends there. Check turns and the exit on site."]);
  if (overlays && studyParcel) entries.push(["studyParcel", "Yellow outline from the field study. Confirm the property line."]);
  if (!source) {
    entries.push(["parcel", "Thin outline of a mapped property parcel."], ["count", "Number of study areas at this site when zoomed out."]);
  }
  return (
    <div className="space-map-key">
      <button type="button" className="paper-btn" aria-label="Spaces map key" aria-expanded={open} aria-controls={panel} aria-describedby={panel + "-preview"}
        onClick={() => setOpen(value => !value)}>
        <strong>Map key{onGuide && guide && <> · {mode.charAt(0).toUpperCase()+mode.slice(1)}</>}</strong>
        <span className="space-key-preview" id={panel + "-preview"}>
          {preview.map(symbol => (
            <span key={symbol}><SpaceMapSwatch symbol={symbol} conflict={conflict} />{symbol === "stalls" ? "Modeled stall" : labels[symbol]}</span>
          ))}
          {!overlays && "Overlays hidden"}
        </span>
        <ChevronDown size={13} aria-hidden="true" />
      </button>
      <section id={panel} aria-label="Map symbols" className="space-key-panel" tabIndex={0} hidden={!open}>
        {onGuide && <>
          <GuideModes mode={mode} onMode={value=>{onMode(value);onGuide(true);}} />
          <p>{!guide ? "Choose a view to restore labels." : mode==="clean" ? "Grouped stall totals and the selected area."
            : mode==="annotated" ? "Adds keep-clear areas and turn checks where a route is drawn."
            : "Shows individual positions, bank names and modeled aisle widths where space allows."}</p>
          <GuideToggle shown={Boolean(guide)} onChange={onGuide} />
        </>}
        <dl>{entries.map(([symbol, description]) => (
          <div key={symbol}>
            <dt><SpaceMapSwatch symbol={symbol} source={source} conflict={conflict} />{labels[symbol]}</dt>
            <dd>{description}</dd>
          </div>
        ))}</dl>
        <p>Candidate areas have dashed outlines on the original drawing and solid outlines after a team edit. Select an area to see its conditions.</p>
      </section>
    </div>
  );
}
