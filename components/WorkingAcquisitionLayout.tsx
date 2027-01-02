"use client";

import { useEffect, useState } from "react";
import type { Aerial, Zone } from "@/lib/spaces/options";
import type { Sketch } from "@/lib/spaces/parcelLayout";
import OptionAerial from "./spaces/OptionAerial";
import { amounts } from "@/lib/charging/model";
import type { ChargingSummary } from "@/lib/charging/summary";
import { workingDrawingHref } from "@/lib/spaces/reviewLink";
import { savedLayoutNote } from "@/lib/decisionCopy";
import { ChargingLink } from "./ChargingLink";

type WorkingLayout = NonNullable<ChargingSummary["workingLayout"]>;

type Drawing = {mixId: string; image: Aerial; zones: Zone[]; sketch: Sketch};

function ParcelDrawing({site, mix, stalls, thumbnail = false}: {site: string; mix: string; stalls: number; thumbnail?: boolean}) {
  const [drawing, setDrawing] = useState<Drawing | null>();
  useEffect(() => {
    const controller = new AbortController();
    setDrawing(undefined);
    const query = new URLSearchParams({site, view:"drawing", mix});
    fetch("/api/data/space-options?" + query, {signal:controller.signal, cache:"no-store"})
      .then(async response => {
        if (!response.ok) throw Error();
        const data = await response.json();
        if (!controller.signal.aborted) setDrawing(data.drawing?.mixId === mix && data.drawing.sketch.stalls.length === stalls ? data.drawing : null);
      })
      .catch(() => { if (!controller.signal.aborted) setDrawing(null); });
    return () => controller.abort();
  }, [site, mix, stalls]);
  if (drawing === undefined) return thumbnail ? <small role="status">Loading drawing…</small> : <p className="layer-meta" role="status">Loading parcel drawing…</p>;
  if (!drawing) return thumbnail ? <small role="status">Drawing unavailable</small> : <p className="layer-meta" role="status">Drawing preview unavailable.</p>;
  return <div aria-label={stalls + "-stall parcel drawing"}><OptionAerial image={drawing.image} zones={drawing.zones}
    focus={drawing.zones} sketch={drawing.sketch} thumbnail={thumbnail}/></div>;
}

/** The higher allowance is filed or estimated at +50% of the base allowance. Each figure says which. */
export function higherUtilityLabel(working: WorkingLayout) {
  return working.higherUtility == null ? "+50% estimate · " + amounts(working.baseUtility * 1.5) : amounts(working.higherUtility);
}

function layoutNote(working: WorkingLayout) {
  return savedLayoutNote(working.condition, working.reason, working.status === "priced");
}

export function WorkingAcquisitionLayout({site, working, returnTo, header = false, inLedger = false, preview = false, trial = false, compact = false}: {
  site: string;
  working: WorkingLayout;
  returnTo?: string;
  header?: boolean;
  inLedger?: boolean;
  preview?: boolean;
  trial?: boolean;
  compact?: boolean;
}) {
  const priced = working.status === "priced";
  const support = working.support === "supported" ? "Supported fit" : working.support === "conditional" ? "Conditional fit" : "Drawn fit";
  const drawingHref = workingDrawingHref(site, working.mixId, returnTo, working.layoutRevision);
  if (header) return <section className="record-charging working-acquisition-layout working-layout-header" aria-label="Shared acquisition layout">
    {working.drawingAvailable && <a className="working-layout-thumb" href={drawingHref} aria-label={"Open the " + working.stalls + "-stall drawing"}>
      <ParcelDrawing key={site + working.mixId} site={site} mix={working.mixId} stalls={working.stalls} thumbnail/></a>}
    <div>
      <h3>Saved working layout</h3>
      <p>{working.drawingAvailable ? <a className="text-link" href={drawingHref}>Open the {working.stalls}-stall drawing</a> : <b>{working.stalls}-stall drawing awaiting verification</b>}
        {" · "}{priced ? support : "Needs review"}</p>
      {!compact && <p className="working-layout-condition" title={working.condition}>{layoutNote(working)}</p>}
      <p className="layer-meta"><a className="text-link" href={working.source} target="_blank" rel="noreferrer">Acquisition assumptions ↗</a> · <time dateTime={working.asOf}>{working.asOf}</time></p>
    </div>
  </section>;
  return <section className="record-charging working-acquisition-layout" aria-label="Shared acquisition layout">
    <h3>{trial ? "Saved layout with trial assumptions" : "Saved working layout"}</h3>
    <p>{working.drawingAvailable ? <a className="text-link" href={drawingHref}>Open the {working.stalls}-stall drawing</a> : <b>{working.stalls}-stall drawing awaiting verification</b>}
      {" · "}{priced ? support : "Needs review"}</p>
    {preview && working.drawingAvailable && <ParcelDrawing key={site + working.mixId} site={site} mix={working.mixId} stalls={working.stalls}/>}
    {priced && <dl className="short-case-costs">
      <div><dt>Base utility · {amounts(working.baseUtility)}</dt><dd>{trial || inLedger ? amounts(working.baseCost, 2) + " / charge" :
        <ChargingLink site={site} basis="working" workingMix={working.mixId} workingRevision={working.layoutRevision} returnTo={returnTo}>{amounts(working.baseCost, 2) + " / charge"}</ChargingLink>}</dd></div>
      <div><dt>Higher utility · {higherUtilityLabel(working)}</dt>
        <dd>{working.higherCost == null ? "Unpriced" : amounts(working.higherCost, 2) + " / charge"}</dd></div>
    </dl>}
    {!compact && <p>{layoutNote(working)}</p>}
    {compact && !priced && <p role="status">{layoutNote(working) || "Needs review"}</p>}
    {inLedger ? <>
      <dl className="visit-metrics">
        <div><dt>Modeled purchase price</dt><dd>{amounts(working.price)}</dd></div>
        <div><dt>Annual operating cash before displacement</dt><dd>{amounts(working.retainedCash)}</dd></div>
        <div><dt>Additional conversion works</dt><dd>{amounts(working.conversionCost)}</dd></div>
        <div><dt>Annual cash lost to conversion</dt><dd>{amounts(working.annualDisplaced)}</dd></div>
        <div><dt>Depot benchmark per charge</dt><dd>{amounts(working.benchmark, 2)}</dd></div>
      </dl>
      <p><a className="text-link" href={working.source} target="_blank" rel="noreferrer">Acquisition assumptions ↗</a> · <time dateTime={working.asOf}>{working.asOf}</time></p>
    </> : <ChargingLink site={site} basis="working" workingMix={working.mixId} workingRevision={working.layoutRevision} returnTo={returnTo}>{trial ? "Open the original shared case" : "Open cost per charge"}</ChargingLink>}
  </section>;
}
