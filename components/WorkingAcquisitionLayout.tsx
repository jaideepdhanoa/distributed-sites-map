"use client";

import { useEffect, useState } from "react";
import type { Aerial, Zone } from "@/lib/spaces/options";
import type { Sketch } from "@/lib/spaces/parcelLayout";
import OptionAerial from "./spaces/OptionAerial";
import { amounts } from "@/lib/charging/model";
import type { ChargingSummary } from "@/lib/charging/summary";
import { workingDrawingHref } from "@/lib/spaces/reviewLink";
import { ChargingLink } from "./ChargingLink";

type WorkingLayout = NonNullable<ChargingSummary["workingLayout"]>;

type Drawing = {mixId: string; image: Aerial; zones: Zone[]; sketch: Sketch};

function ParcelDrawing({site, mix, stalls}: {site: string; mix: string; stalls: number}) {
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
  if (drawing === undefined) return <p className="layer-meta" role="status">Loading parcel drawing…</p>;
  if (!drawing) return <p className="layer-meta" role="status">Drawing preview unavailable.</p>;
  return <div aria-label={stalls + "-stall parcel drawing"}><OptionAerial image={drawing.image} zones={drawing.zones}
    focus={drawing.zones} sketch={drawing.sketch}/></div>;
}

export function WorkingAcquisitionLayout({site, working, returnTo, inLedger = false, preview = false, trial = false}: {
  site: string;
  working: WorkingLayout;
  returnTo?: string;
  inLedger?: boolean;
  preview?: boolean;
  trial?: boolean;
}) {
  const priced = working.status === "priced";
  const support = working.support === "supported" ? "Supported fit" : working.support === "conditional" ? "Conditional fit" : "Drawn fit";
  return <section className="record-charging working-acquisition-layout" aria-label="Shared acquisition layout">
    <h3>{trial ? "Shared layout with trial assumptions" : "Shared acquisition layout"}</h3>
    <p>{working.drawingAvailable ? <a className="text-link" href={workingDrawingHref(site, working.mixId, returnTo)}>Open the {working.stalls}-stall drawing</a> : <b>{working.stalls}-stall drawing awaiting verification</b>}
      {" · "}{priced ? support : "Needs review"}</p>
    {preview && working.drawingAvailable && <ParcelDrawing key={site + working.mixId} site={site} mix={working.mixId} stalls={working.stalls}/>}
    {priced && <dl className="short-case-costs">
      <div><dt>Base utility · {amounts(working.baseUtility)}</dt><dd>{amounts(working.baseCost, 2)} / charge</dd></div>
      <div><dt>Higher utility{working.higherUtility != null && " · " + amounts(working.higherUtility)}</dt>
        <dd>{working.higherCost == null ? "Unverified" : amounts(working.higherCost, 2) + " / charge"}</dd></div>
    </dl>}
    <p>{working.condition}</p>
    {!priced && <p role="status">{working.reason}</p>}
    {inLedger ? <>
      <dl className="visit-metrics">
        <div><dt>Modeled purchase price</dt><dd>{amounts(working.price)}</dd></div>
        <div><dt>Annual operating cash before displacement</dt><dd>{amounts(working.retainedCash)}</dd></div>
        <div><dt>Additional conversion works</dt><dd>{amounts(working.conversionCost)}</dd></div>
        <div><dt>Annual cash lost to conversion</dt><dd>{amounts(working.annualDisplaced)}</dd></div>
        <div><dt>Depot benchmark per charge</dt><dd>{amounts(working.benchmark, 2)}</dd></div>
      </dl>
      <p><a className="text-link" href={working.source} target="_blank" rel="noreferrer">Acquisition assumptions ↗</a> · <time dateTime={working.asOf}>{working.asOf}</time></p>
    </> : <ChargingLink site={site} returnTo={returnTo} basis="working" workingMix={working.mixId}>{trial ? "Open original shared assumptions" : "See shared cost assumptions"}</ChargingLink>}
  </section>;
}
