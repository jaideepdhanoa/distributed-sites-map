import { useId, useRef, useState, type FormEvent } from "react";
import { saveGroundObservation } from "@/lib/spaces/groundObservationClient";
import { groundApproachId, groundFootprintId, groundObservationSchema, type GroundObservation } from "@/lib/spaces/groundEvidence";
import { outlineId } from "@/lib/spaces/outlineAnchor";
import type { Assessment, Zone } from "@/lib/spaces/options";

export const sourceKinds = {
  "field-measurement": "Field measurement", "site-photo": "Site photo", "site-plan": "Site plan",
  operator: "Operator confirmation", lease: "Lease or control document", "street-view": "Licensed street imagery", other: "Other source",
};
export const findingLabels = {candidate: "Candidate area", supports: "Supports use", obstruction: "Obstruction", unavailable: "Unavailable"};
export function zoneKey(zone: Zone) {
  return ("id" in zone && typeof zone.id === "string" && zone.id) || outlineId(zone);
}
type Props = {site: string; row?: Assessment; zone?: Zone; edge: number | null; newArea: boolean; observations: GroundObservation[]; suggestedRoutes: string[]; onSaved: () => void; onClose: () => void};

export default function GroundObservationForm({site, row, zone, edge, newArea, observations, suggestedRoutes, onSaved, onClose}: Props) {
  const [kind, setKind] = useState<GroundObservation["source"]["kind"]>("field-measurement");
  const [permission, setPermission] = useState<GroundObservation["source"]["permission"]>("reference-only");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const routesList = useId();
  const [routeScope, setRouteScope] = useState(false);
  const busy = useRef(false);
  const receipt = useRef({signature: "", id: "", key: ""});
  const mapped = !!zone && !newArea;
  const claims = mapped && permission === "permitted" && kind !== "street-view";
  const photo = kind === "street-view" || kind === "site-photo";
  const routeSource = ["field-measurement", "site-plan", "lease", "operator"].includes(kind);
  const countSource = kind === "field-measurement" || kind === "site-plan";
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current) return;
    const fields = new FormData(event.currentTarget);
    const value = (name: string) => String(fields.get(name) ?? "").trim();
    const low = value("low"), high = value("high");
    if (claims && countSource && (low || high) && (!low || !high || Number(low) > Number(high))) {
      setError("Enter both ends of the stall range in ascending order."); return;
    }
    const submitted = {
      area: mapped && zone ? zone.label : value("area"),
      ...(mapped && zone ? {areaId: zoneKey(zone), ...(row ? {footprint: groundFootprintId(row, zone)} : {})} : {}),
      revision: row?.revision || "unassessed", ...(row?.image ? {frame: row.image.id} : {}),
      source: {kind, reference: value("reference"), date: value("date"), permission,
        ...(permission === "permitted" && photo ? {permissionBasis: value("basis")} : {})},
      finding: mapped ? value("finding") : "candidate", detail: value("detail"),
      ...(claims && countSource && low && high ? {stalls: [Number(low), Number(high)]} : {}),
      ...(claims && value("access") ? {access: value("access")} : {}),
      ...(claims && value("control") ? {control: value("control")} : {}),
      ...(claims && value("operations") ? {operations: value("operations")} : {}),
      ...(claims && value("period") ? {period: value("period")} : {}),
      ...(claims && routeSource && zone && edge !== null && routeScope ? {edge, approach: value("route") || groundApproachId(zone, edge)} : {}),
      ...(claims && value("supersedes") ? {supersedes: [value("supersedes")]} : {}),
    };
    const signature = JSON.stringify(submitted);
    if (signature !== receipt.current.signature) receipt.current = {signature, id: crypto.randomUUID(), key: crypto.randomUUID()};
    const parsed = groundObservationSchema.safeParse({...submitted, id: receipt.current.id});
    if (!parsed.success) { setError(parsed.error.issues.map(issue => issue.path.join(".") + " · " + issue.message).join(" ")); return; }
    busy.current = true; setPending(true); setError("");
    try {
      await saveGroundObservation(site, parsed.data, receipt.current.key);
      onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to confirm this observation. Retry the same submission.");
    } finally { busy.current = false; setPending(false); }
  }
  return <form onSubmit={submit} className="space-edit">
    <fieldset disabled={pending}>
      <legend>{mapped && zone ? "Ground observation · " + zone.label : "Record an overlooked area"}</legend>
      {!mapped && <label>Area or landmark<input className="field" name="area" required maxLength={160} placeholder="Where should the next reviewer look?" /></label>}
      <div className="layout-inputs">
        <label>Source type<select className="secondary" value={kind} onChange={event => setKind(event.target.value as typeof kind)}>{Object.entries(sourceKinds).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
        {kind === "street-view" ? <label>Image capture date<input className="field" type="text" name="date" required
          placeholder="YYYY, YYYY-MM or YYYY-MM-DD" /></label> : <label>Source date<input className="field" type="date" name="date" required /></label>}
      </div>
      <label>Source reference<input className="field" name="reference" required placeholder="Document, photo reference or field visit record" /></label>
      <label>Evidence permission<select className="secondary" value={permission} onChange={event => setPermission(event.target.value as typeof permission)}>
        <option value="reference-only">Reference only</option><option value="permitted">Permitted for assessment</option></select></label>
      {photo && permission === "permitted" && <label>Permission basis<input className="field" name="basis" required
        placeholder={kind === "street-view" ? "Agreement or permission covering this imagery" : "Team-owned image or documented license"} /></label>}
      {mapped && <label>Finding<select name="finding" aria-label="Finding" className="secondary">{Object.entries(findingLabels).map(([key,label]) => <option key={key} value={key}>{label}</option>)}</select></label>}
      <label>What did the source establish?<textarea className="field" name="detail" required rows={3} placeholder="Identify the area, evidence and remaining field check." /></label>
      {claims && <details className="disclosure"><summary className="disclosure">Stalls, access and operating conditions</summary>
        {countSource && <div className="layout-inputs"><label>Lowest supported stalls<input className="field" name="low" type="number" min="0" step="1"/></label>
          <label>Highest supported stalls<input className="field" name="high" type="number" min="0" step="1"/></label></div>}
        <div className="layout-inputs">{[["access","Access and turning"], ["control","Rights to dedicate the area"]].map(([name,label]) => <label key={name}>{label}
          <select name={name} className="secondary"><option value="">Unknown</option><option value="confirmed">Confirmed</option><option value="conditional">Conditional</option><option value="blocked">Blocked</option></select></label>)}</div>
        {routeSource && zone && edge !== null && <><label><input className="check" type="checkbox" checked={routeScope} onChange={event => setRouteScope(event.target.checked)}/> Access finding applies to edge {edge+1}</label>
          {routeScope && <label>Vehicle approach<input className="field" key={edge} name="route" list={routesList} placeholder={groundApproachId(zone,edge)} maxLength={240}/>
            <datalist id={routesList}>{suggestedRoutes.map(id => <option key={id} value={id}/>)}</datalist><small>Use the same route name on both edges when the source shows a shared drive.</small></label>}</>}
        <label>Existing operation<select name="operations" className="secondary"><option value="">Unknown</option><option value="released">Released for fleet use</option><option value="conditional">Conditional</option><option value="retained">Retained for existing use</option></select></label>
        <label>Hours covered by the source<input className="field" name="period" placeholder="e.g. weekdays 20:00–06:00" /></label>
        <small>Enter all-hours only when the source covers every operating period.</small>
        {observations.length > 0 && <label>Replaces earlier observation<select className="secondary" name="supersedes"><option value="">Keep earlier evidence</option>
          {observations.map(o => <option key={o.id} value={o.id}>{o.source.date} · {o.detail.slice(0,80)}</option>)}</select></label>}
      </details>}
      <div className="space-actions"><button type="submit" className="primary">{pending ? "Saving…" : "Save observation"}</button>
        <button type="button" className="paper-btn" onClick={onClose}>Cancel</button></div>
    </fieldset>
    {error && <p role="alert">{error}</p>}
  </form>;
}
