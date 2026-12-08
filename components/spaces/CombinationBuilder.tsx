import { useState } from "react";
import type { CombinationChoice } from "@/lib/spaces/areaCombination";
import type { Zone } from "@/lib/spaces/options";
import { outlineId } from "@/lib/spaces/outlineAnchor";

type Props = {
  site: string;
  zones: Zone[];
  choices: CombinationChoice[];
  stalls: number;
  valid: boolean;
  reviewingExpansion?: boolean;
  reason?: string;
  selected: number;
  activeArea?: string;
  startingName?: string;
  atStart: boolean;
  hasUndo: boolean;
  cost?: { value: string; name: string; href: string };
  onChange: (ids: string[]) => void;
  onClear: () => void;
  onUndo: () => void;
  onRestore: () => void;
  onClose: () => void;
  onReset?: () => void;
  onInspect: (area: string) => void;
};

function trialLink(site: string, zone: Zone) {
  const query = new URLSearchParams({ spaces: "1", spaceSite: site, spaceArea: outlineId(zone), rowTrial: "1" });
  return "/?" + query;
}

export default function CombinationBuilder({ site, zones, choices, stalls, selected, valid, reviewingExpansion, reason, activeArea, startingName, atStart, hasUndo, cost,
  onChange, onClear, onUndo, onRestore, onClose, onReset, onInspect }: Props) {
  const [copyStatus, setCopyStatus] = useState("");
  const order = {add: 0, included: 1, replace: 2, blocked: 3};
  const ordered = [...choices].sort((a, b) => {
    if (a.area === activeArea) return -1;
    if (b.area === activeArea) return 1;
    return order[a.state] - order[b.state];
  });
  const available = choices.filter(c => c.state === "add").length;
  return <section aria-label="Personal area combination" className="space-combination-builder">
    <h3>Personal area combination</h3>
    <p className="space-combination-total" aria-live="polite"><strong>{valid ? stalls + (stalls === 1 ? " modeled stall" : " modeled stalls") : "Drawing unavailable"}</strong>
      <span>{startingName ? "Starting drawing · " + startingName : "Started with an empty drawing"}</span></p>
    <p>{valid && <><b>{selected}</b> {selected === 1 ? "area included" : "areas included"} · <b>{available}</b> available to add. </>}Select an outline on the map or choose an area below.</p>
    {reason && <p role="status">{reason}</p>}
    {onReset && <button type="button" className="paper-btn" onClick={onReset}>Open current site drawing</button>}
    {valid && selected > 0 && <p>{cost ? <><b>{cost.value}</b> per charge · {cost.name}. <a className="text-link" href={cost.href}>Cost assumptions</a></>
      : reviewingExpansion ? "The expansion review above shows this trial’s current cost status." : "Cost per charge needs a cost case for this exact combination."}</p>}
    <div className="space-combination-actions">
      <button type="button" className="paper-btn" onClick={onUndo} disabled={!hasUndo}>Undo</button>
      <button type="button" className="paper-btn" onClick={onClear} disabled={!selected}>Clear selection</button>
      <button type="button" className="text-link" onClick={onRestore} disabled={atStart}>Restore starting selection</button>
    </div>
    <ul>{ordered.map((choice, index) => {
      const matches = zones.filter(z => z.label === choice.area);
      const zone = matches.length === 1 ? matches[0] : undefined;
      const canTrial = zone && !zone.fitHold && zone.kind !== "bay" && zone.kind !== "clear" && zone.useRight?.status !== "unavailable";
      const release = zone && choice.state !== "blocked" && ({
        bay: "Assumes the bay can be converted and any lost wash or service income is accounted for.",
        vacuum: "Assumes these vacuum positions can be released from the wash.",
        ground: "Requires buildable ground, paving and drainage.",
        parking: "Requires release of these spaces while retaining required parking.",
        storage: "Requires an alternative for the displaced vehicle storage.",
        apron: "Requires the working apron to be released without obstructing vehicle movements.",
        pad: "Requires control of the pad and access to the charging row.",
        clear: "",
      })[zone.kind];
      const action = choice.state === "included" ? "Remove" : choice.state === "add" ? "Add" : choice.state === "replace" ? "Replace" : undefined;
      const displaced = choice.state === "replace" ? choices.reduce((n, c) => n + (c.state === "included" && choice.conflicts.includes(c.area) ? c.stalls : 0), 0) : 0;
      const count = choice.state === "included" ? choice.stalls + " included" : choice.state === "add" ? "+" + choice.stalls + " if added"
        : choice.state === "replace" ? choice.stalls + " here after swap" : "";
      const name = action === "Replace" ? "Replace " + choice.conflicts.join(", ") + " with " + choice.area : action + " " + choice.area;
      return <li key={choice.area + index}>
        <div>{zone ? <button type="button" className="text-link" onClick={() => onInspect(choice.area)} aria-label={"Inspect " + choice.area}>{choice.area}</button> : <b>{choice.area}</b>}
          {count && <span>{count}</span>}</div>
        {choice.reason && <p>{choice.reason}</p>}
        {choice.state === "replace" && <p>Replacing {displaced} included {displaced === 1 ? "stall" : "stalls"} would give {stalls - displaced + choice.stalls} sitewide.</p>}
        {release && <p>{release}</p>}
        {zone?.check && (choice.state === "blocked" || activeArea === choice.area) && !choice.reason.includes(zone.check) && <p>{zone.check}</p>}
        {action && choice.nextIds && <button type="button" className="paper-btn" aria-label={name} onClick={() => onChange(choice.nextIds!)}>
          {action === "Replace" ? "Replace " + choice.conflicts.join(", ") : action === "Add" ? "Add area" : "Remove area"}
        </button>}
        {choice.upgrade && <button type="button" className="paper-btn" aria-label={"Try " + choice.upgrade.stalls + " stalls in " + choice.area}
          onClick={() => onChange(choice.upgrade!.nextIds)}>Try {choice.upgrade.stalls} stalls here</button>}
        {choice.upgrade && <p>{choice.upgrade.reason}</p>}
        {zone && choice.state === "blocked" && zone.kind !== "clear" && <a className="text-link" href={"/space-review?" + new URLSearchParams({site, panel:"space-options", outline:outlineId(zone), ground:"1"})}
          target="_blank" rel="noopener noreferrer">Review footprint evidence ↗</a>}
        {canTrial && (choice.state === "blocked" || choice.state === "replace") && <a className="text-link" href={trialLink(site, zone)} target="_blank" rel="noopener noreferrer">Test a row in this area ↗</a>}
      </li>;
    })}</ul>
    <div className="space-combination-actions">
      <button type="button" className="text-link" onClick={async () => {
        try { await navigator.clipboard.writeText(window.location.href); setCopyStatus("Combination link copied."); }
        catch { setCopyStatus("Copy the current address to share this selection."); }
      }}>Copy combination link</button>
      <button type="button" className="text-link" onClick={onClose}>Exit builder</button>
    </div>
    <small role="status">{copyStatus || "Your choices are stored in this map link."}</small>
  </section>;
}
