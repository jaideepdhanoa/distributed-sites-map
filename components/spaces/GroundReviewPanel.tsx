import { useEffect, useMemo, useState, type ReactNode } from "react";
import Image from "next/image";
import { canWrite, useActionStatus } from "@/components/actions/panel";
import { streetViewEmbedSrc } from "@/lib/photos";
import type { ScreenCoverage } from "@/lib/spaces/screenCoverage";
import type { FrontageOrientation } from "@/lib/spaces/frontage";
import { groundCheckedZones, groundFootprintId, groundObservationSchema, groundRouteIds, reconcileGroundEvidence, type GroundObservation } from "@/lib/spaces/groundEvidence";
import { fetchGroundObservations } from "@/lib/spaces/groundObservationClient";
import { kinds, type Assessment, type Zone } from "@/lib/spaces/options";
import { assessedCases } from "@/lib/spaces/assessedMix";
import GroundObservationForm, { findingLabels, sourceKinds, zoneKey } from "./GroundObservationForm";
import { groundOrientation } from "./groundOrientation";
import OptionAerial from "./OptionAerial";
import styles from "./GroundReview.module.css";

const sourceLabels = {site_visit: "Site visit", broker_listing: "Broker listing", broker_email: "Broker email", mapillary: "Mapillary", other: "Filed source"};
const photoEffects = {candidate: "Photo candidate", obstruction: "Possible obstruction", unlocated: "Area to locate"};
const statusLabels = {verified: "Verified", conditional: "Conditional", hold: "On hold"};
const frontageLabels = {available:"Street View coverage", filed:"Filed frontage", lookup:"Location lookup only", unavailable:"Street View unavailable", unknown:"Coverage unknown"};

function useFrontage(site: string) {
  const [result, setResult] = useState<FrontageOrientation | null>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setResult(undefined);
    fetch("/api/data/space-options?" + new URLSearchParams({view:"frontage", site}), {cache:"no-store", signal:controller.signal})
      .then(async response => { if (!response.ok) throw Error(); return response.json(); })
      .then(body => { if (!controller.signal.aborted) {
        const item = body?.frontage ?? body;
        setResult(item && Object.hasOwn(frontageLabels, item.status) ? item : null);
      }})
      .catch(() => { if (!controller.signal.aborted) setResult(null); });
    return () => controller.abort();
  }, [site, attempt]);
  return {result, retry: () => setAttempt(n => n + 1)};
}

function frontageLink(raw: string | null | undefined) {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" ? u.href : null;
  } catch { return null; }
}
function PhotoFindings({row, area, all = false}: {row?: Assessment; area?: string; all?: boolean}) {
  const review = row?.groundReview;
  if (!review?.findings.length) return null;
  const selected = all ? review.findings : review.findings.filter(f => f.area === area && f.effect !== "unlocated");
  const unlocated = all ? [] : review.findings.filter(f => f.effect === "unlocated" || !row?.zones.some(z => z.label === f.area));
  function items(findings: NonNullable<Assessment["groundReview"]>["findings"]) {
    return findings.map((f, index) => {
      const photo = review!.photos.find(p => p.src === f.photo);
      return <li key={index}><strong>{photoEffects[f.effect]} · {f.area}</strong><p>{f.observation}</p>
        {photo && <small>{sourceLabels[photo.source]} · {photo.date || "Capture date unknown"} · {photo.permission === "team_owned" ? "Team-owned" : "Licensed"} · <a className="text-link" href={photo.src} target="_blank" rel="noopener noreferrer">Open photo</a></small>}
        {photo && <details className="disclosure"><summary className="disclosure">Inspect source photo</summary><Image className={styles.photo} src={photo.src} alt={f.area + " · " + sourceLabels[photo.source]} width={640} height={420} unoptimized/></details>}</li>;
    });
  }
  return <>{selected.length > 0 && <div><h5>Automated photo review</h5><p>Check the visible footprint and its approach against the aerial.</p><ul className={styles.list}>{items(selected)}</ul></div>}
    {unlocated.length > 0 && <details className="disclosure"><summary className="disclosure">Photo leads to locate ({unlocated.length})</summary><ul className={styles.list}>{items(unlocated)}</ul></details>}</>;
}

function ObservationList({items, row}: {items: GroundObservation[]; row?: Assessment}) {
  return <ul className={styles.list}>{items.map((o, i) => {
    const anchor = row?.zones.find(z => o.areaId ? zoneKey(z) === o.areaId : z.label === o.area);
    const prior = !!row && (o.footprint ? !anchor || o.footprint !== groundFootprintId(row,anchor) : o.revision !== row.revision || !!o.frame && o.frame !== row.image?.id);
    const referenceUrl = frontageLink(o.source.reference);
    return <li key={o.id + i}><strong>{findingLabels[o.finding]} · {o.area}</strong>
      <p>{o.detail}</p><small>{sourceKinds[o.source.kind]} · {o.source.date} · {o.source.permission === "permitted" ? "Permitted" : "Reference only"}{prior && " · Earlier layout"}</small>
      <p className={styles.reference}>{referenceUrl ? <a className="text-link" href={referenceUrl} target="_blank" rel="noopener noreferrer">Open source reference</a> : o.source.reference}</p>
      {o.stalls && <p>{o.source.kind === "field-measurement" ? "Field measurement" : "Source count"} · {o.stalls[0] === o.stalls[1] ? o.stalls[0] : o.stalls.join("–")} stalls</p>}
      {(o.access || o.control || o.operations || o.period) && <small>{[o.access && "Access " + o.access, o.control && "Control " + o.control, o.operations && "Operations " + o.operations, o.period].filter(Boolean).join(" · ")}</small>}
      {o.approach && <p className={styles.reference}>Approach{o.edge !== undefined ? " · edge " + (o.edge+1) : ""} · {o.approach}</p>}
    </li>;
  })}</ul>;
}

type Props = {site: string; row?: Assessment; coverage?: ScreenCoverage; alternative?: {row: Assessment; reviewedOn: string}; zone?: Zone; displayedZones?: Zone[]; aerial?: (edge: number | null) => ReactNode; onSaved: () => void};

export default function GroundReviewPanel({site, row, coverage, alternative, zone, displayedZones, aerial, onSaved}: Props) {
  const { result: frontage, retry: retryFrontage } = useFrontage(site);
  const status = useActionStatus();
  const [local, setLocal] = useState<GroundObservation[]>([]);
  const [historyState, setHistoryState] = useState<"loading"|"ready"|"error">("loading");
  const [attempt, setAttempt] = useState(0);
  const [form, setForm] = useState<"area"|"new"|null>(null);
  const [saved, setSaved] = useState(false);
  const [viewer, setViewer] = useState(false);
  const [selectedEdge, setSelectedEdge] = useState<{area: string; index: number}>();
  const areaId = zone ? zoneKey(zone) : "";
  const edge = selectedEdge?.area === areaId && zone?.points[selectedEdge.index] ? selectedEdge.index : null;
  useEffect(() => {
    const controller = new AbortController();
    setHistoryState("loading");
    fetchGroundObservations(site, controller.signal).then(notes => { if (!controller.signal.aborted) {
      if (!Array.isArray(notes)) { setHistoryState("error"); return; }
      setLocal(notes); setHistoryState("ready");
    } })
      .catch(() => { if (!controller.signal.aborted) setHistoryState("error"); });
    return () => controller.abort();
  }, [site, attempt]);
  useEffect(() => { setForm(null); setSaved(false); }, [areaId]);
  const observations = useMemo(() => {
    const combined = [...(row?.groundEvidence?.observations ?? []), ...local];
    const seen = new Set<string>();
    return combined.filter(observation => {
      const key = JSON.stringify(groundObservationSchema.parse(observation));
      if (seen.has(key)) return false;
      seen.add(key); return true;
    }).sort((a,b) => b.source.date.localeCompare(a.source.date));
  }, [row?.groundEvidence, local]);
  const matches = (item: GroundObservation) => zone && (item.areaId ? item.areaId === areaId : item.area === zone.label);
  const areaNotes = observations.filter(matches);
  const unlocated = observations.filter(note => !row?.zones.some(z => note.areaId ? zoneKey(z) === note.areaId : z.label === note.area));
  const suggestedRoutes = row && zone && edge !== null
    ? Array.from(new Set([...groundRouteIds({...row,groundEvidence:{observations}}, zone, edge, displayedZones), ...observations.flatMap(o => o.approach ? [o.approach] : [])]))
    : [];
  const model = useMemo(() => {
    if (!row || !zone || !row.image || (!observations.length && !row.groundReview?.findings.length)) return;
    const zones = displayedZones ?? row.zones;
    const assessment = {...row, groundEvidence:{observations}};
    const checked = groundCheckedZones(assessment, zones);
    if (checked.some(z => z.label === zone.label && z.kind === "clear")) {
      return {status:"hold" as const,low:0,high:0,checks:["Resolve the recorded obstruction before counting this area."]};
    }
    // Extract the selected area's rows only after the solver tests the entire parcel.
    const cases = assessedCases(zones, row.image, assessment).flatMap(proposal => {
      const rows = proposal.rows.filter(r => r.area === zone.label);
      return rows.length ? [{...proposal, rows}] : [];
    });
    if (!cases.length) return;
    const result = reconcileGroundEvidence(assessment, zones, cases);
    if (!result) return;
    return result.cases.slice().sort((a,b) => b.low - a.low || b.high - a.high)[0];
  }, [row, zone, displayedZones, observations]);
  const url = frontageLink(frontage?.url);
  const hasFrontage = frontage?.status === "available" || frontage?.status === "filed";
  const aim = hasFrontage && url ? groundOrientation(url, row?.image, zone, edge) : null;
  // The no-key embed opens nearby coverage. The exact filed panorama stays available in Google Maps.
  const embed = hasFrontage && url ? streetViewEmbedSrc(url.replace(/%2c/gi, ",")) : "";
  const embedUrl = embed && aim ? embed.replace("cbp=12,0,", "cbp=12," + aim.heading + ",") : embed;
  return <section className={styles.review} aria-label="Ground review">
    <div className={styles.compare}>
      {(aerial || zone) && <div className={styles.aerial}>{aerial?.(edge)}
        {zone && zone.points.length > 0 && <label>Area or approach<select className="secondary" value={edge ?? ""} onChange={e => setSelectedEdge(e.target.value === "" ? undefined : {area: areaId, index: Number(e.target.value)})}>
          <option value="">Center of {zone.label}</option>{zone.points.map((_, i) => {
            const shared = zone.approaches?.find(a => a.edge === i);
            return <option key={i} value={i}>Edge {i+1} · {shared ? shared.id : zone.label}</option>;
          })}</select></label>}
      </div>}
      <div className={styles.frontage}>
        <h4>Street frontage</h4>
        {frontage === undefined ? <p role="status">Checking frontage…</p> : frontage === null ? <p role="status">Frontage lookup unavailable. <button type="button" className="text-link" onClick={retryFrontage}>Retry frontage</button></p> : <>
          <strong>{frontageLabels[frontage.status]}</strong><p>{frontage.label}</p>
          {hasFrontage && <small>Capture date · {frontage.captured || "Unknown"}</small>}
          {aim && <small>{aim.heading}° toward {edge === null ? zone?.label : "edge " + (edge+1)}</small>}
          <div className="space-actions">{url && <a className="text-link" href={aim?.url || url} target="_blank" rel="noopener noreferrer">{hasFrontage ? "Open Street View" : "Open location in Maps"}</a>}
            {embedUrl && <button type="button" className="paper-btn" aria-expanded={viewer} onClick={() => setViewer(!viewer)}>{viewer ? "Close street viewer" : "Compare street view"}</button>}</div>
          {viewer && embedUrl && <><iframe title="Explore nearby Street View" src={embedUrl} referrerPolicy="no-referrer-when-downgrade" allowFullScreen/><small>Nearby panorama · pan to follow the entry and aisle. The capture date above belongs to the linked frontage.</small></>}
        </>}
      </div>
    </div>
    <div className={styles.evidence}>
      <h4>{zone ? "Ground review · " + zone.label : "Ground observations"}</h4>
      {coverage && <div><h5>Coverage</h5><strong>{coverage.areas ? "Ground evidence covers " + coverage.areasWithEvidence + " of " + coverage.areas + (coverage.areas === 1 ? " drawn area" : " drawn areas") : "No mapped areas on file"}</strong>
        <p>{({"parcel-aerial":"Parcel aerial", "site-plan":"Site plan", "ground-evidence":"Ground evidence", pending:"Source pending"})[coverage.basis]}{coverage.areas > coverage.areasWithEvidence ? " · " + (coverage.areas - coverage.areasWithEvidence) + " still to inspect" : ""}</p>
        {coverage.questions.filter(q => q.area === zone?.label).map(q => <p key={q.check}><strong>{q.area}</strong> · {q.check}</p>)}
        {coverage.questions.some(q => q.area !== zone?.label) && <details className="disclosure"><summary className="disclosure">Other areas and approaches to check</summary><ul>
          {coverage.questions.filter(q => q.area !== zone?.label).map(q => <li key={q.area + q.check}><strong>{q.area}</strong> · {q.check}</li>)}</ul></details>}</div>}
      {model && <div><strong>{statusLabels[model.status]} · {model.status === "hold" ? "resolve before counting" : (model.low === model.high ? model.low : model.low + "–" + model.high) + " stalls"}</strong>
        {model.checks.length > 0 && <ul>{model.checks.map(check => <li key={check}>{check}</li>)}</ul>}</div>}
      {zone && <div>{!model && <strong>Usable stall count pending</strong>}<p><strong>Field check</strong> · {zone.check || kinds[zone.kind].check}</p></div>}
      <PhotoFindings row={row} area={zone?.label}/>
      {alternative?.row.groundReview?.findings.length ? <details className="disclosure"><summary className="disclosure">Photo leads from a different aerial</summary>
        <p>Alternate review · {alternative.reviewedOn}. Locate these leads on the current plan before counting stalls.</p>
        {alternative.row.image && <OptionAerial image={alternative.row.image} zones={alternative.row.zones}/>}<PhotoFindings row={alternative.row} all/>
      </details> : null}
      {areaNotes.length > 0 && <div><h5>Source observations</h5><ObservationList items={areaNotes} row={row}/></div>}
      {unlocated.length > 0 && <details className="disclosure"><summary className="disclosure">Areas to locate on the parcel ({unlocated.length})</summary><ObservationList items={unlocated} row={row}/></details>}
      {!areaNotes.length && zone && historyState === "ready" && <p>No team ground observation on file for this area.</p>}
      {historyState === "error" && <p role="status">Saved observations could not be refreshed. <button className="text-link" type="button" onClick={() => setAttempt(n => n+1)}>Retry observations</button></p>}
      {status.enabled && canWrite(status.actionRole) && !form && <div className="space-actions">
        {zone && <button type="button" className="paper-btn" onClick={() => {setSaved(false); setForm("area");}}>Record ground observation</button>}
        <button type="button" className="paper-btn" onClick={() => {setSaved(false); setForm("new");}}>Record an overlooked area</button></div>}
      {form && <GroundObservationForm key={site + areaId + form} site={site} row={row} zone={zone} edge={edge} newArea={form === "new"} observations={areaNotes} suggestedRoutes={suggestedRoutes}
        onClose={() => setForm(null)} onSaved={() => {setForm(null); setSaved(true); setAttempt(n=>n+1); onSaved();}}/>}
      {saved && <p role="status">Observation saved.</p>}
    </div>
  </section>;
}
