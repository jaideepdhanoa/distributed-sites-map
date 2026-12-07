import { chargingActionLabel } from "@/lib/charging/merit";
import { nextDecision, offeredTransaction, recommendation } from "@/lib/selection/opportunityDisplay";
import { WorkingAcquisitionLayout } from "./WorkingAcquisitionLayout";
import { workingDrawingHref } from "@/lib/spaces/reviewLink";
import { displayedDepot, displayedFit, pipelineCost, pricedCaseContext, pricedCaseLabel, screenBasis } from "@/lib/charging/pipelineCost";
import {ChargingLink} from "@/components/ChargingLink";
import { filedScreenLabel } from "@/lib/charging/summary";
import MapPanelGrip from "./MapPanelGrip";
import MapPowerCard, { type GridCoverage } from "./MapPowerCard";
import { useEffect, useRef, useState } from "react";
import { ArrowRight, LocateFixed } from "lucide-react";
import { displayAddress } from "@/lib/format";
import { previewFitFigure, screeningEvidence } from "@/lib/screeningEvidence";
import { canWrite, useActionStatus } from "./actions/panel";
import { PowerFollowUp } from "./PowerEvidence";
import SpaceOptions from "./spaces/SpaceOptions";
import FinancialsEntry from "./FinancialsEntry";
import type { DealProps, SiteProps, UnscreenedProps } from "@/lib/types";

import MarketEvidence, { type WashInspection } from "./MarketEvidence";

type PreviewProps = {
  marketMode?: import("@/lib/siteMeasures").MapMeasure | null; washInspection?: WashInspection;
  onOpenSpaces?: () => void;
  site?: SiteProps | null;
  deal?: DealProps | null;
  listing?: UnscreenedProps | null;
  linkedDeal?: DealProps | null;
  signedIn: boolean;
  powerMode: boolean;
  powerSite?: SiteProps | null;
  powerDeal?: DealProps | null;
  grid: GridCoverage;
  onGrid: () => void;
  loading: boolean;
  compared: boolean;
  comparisonFull: boolean;
  onCompare?: () => void;
  onSatellite?: () => void;
  onOpen: (panel?: "purchase" | "open-land" | "finding" | "space-options") => void;
  onClose: () => void;
};

export default function MapSitePreview(props: PreviewProps) {
  const { site, deal, listing, onOpen, onClose } = props;
  const record = deal || site || listing;
  const id = deal?.deal_id || site?.site_id || listing?.listing_id;
  const access = useActionStatus();
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => { titleRef.current?.focus({ preventScroll: true }); }, [id]);
  const [tab, setTab] = useState<"site" | "power" | null>(null);
  useEffect(() => { setTab(null); }, [id, props.powerMode, props.marketMode]);
  if (!record) return null;
  const canSeePower = props.signedIn && !listing;
  const showingPower = canSeePower && (tab === "power" || (tab == null && props.powerMode && !props.marketMode));
  const { figures, status, review, origin, evidence, missing } = screeningEvidence({ site, deal: deal || props.linkedDeal, listing, signedIn: props.signedIn });
  const fact = previewFitFigure(figures);
  const powerDeal = deal || props.linkedDeal;
  const spaceId = site && !site.quarantine ? site.site_id : powerDeal?.kind === "pipeline" ? powerDeal.deal_id : undefined;
  const commercial = props.signedIn && !listing ? powerDeal?.opportunityReview : undefined;
  const asking = commercial && figures.find(figure => figure.label === "Asking price");
  const fit = props.signedIn && !listing ? displayedFit(powerDeal?.chargingSpace,powerDeal?.charging) : undefined;
  const cost = pipelineCost(powerDeal?.charging);
  const priced = pricedCaseContext(powerDeal?.charging);
  const depot=powerDeal?.charging && displayedDepot(powerDeal.charging);
  const power = props.signedIn && !listing && access.enabled && !evidence && /power|utility|electrical/i.test(review) && powerDeal?.kind !== "land" && !site?.land_only && powerDeal?.stage_group !== "dropped";
  const address = displayAddress(record.address);
  return (
    <aside data-map-panel="preview" className={`drawer map-preview${showingPower ? " with-power" : ""}`} aria-labelledby="pin-preview-title" data-record={id}
      onKeyDown={event => { if (event.key === "Escape" && !document.querySelector(".pnl-overlay, dialog[open]")) { event.stopPropagation(); onClose(); } }}>
      <div className="preview-topline">
        <div className="panel-grip-row"><MapPanelGrip label="Site preview" /><span className="preview-stage"><LocateFixed size={17} aria-hidden="true" />{status}</span></div>
        <button className="close" type="button" aria-label="Close site preview" onClick={onClose}>×</button>
      </div>
      <h2 id="pin-preview-title" ref={titleRef} tabIndex={-1}>{record.name || address || id}</h2>
      {record.name && address && address !== record.name && <p className="preview-address">{address}</p>}
      {deal?.universe_id && <p className="preview-address">Linked to a census site</p>}
      {canSeePower && !props.grid.open && <div className="segmented power-tabs" role="group" aria-label="Pin details">
        <button type="button" className={`segmented ${!showingPower ? "on" : ""}`} aria-pressed={!showingPower} onClick={() => {if (props.grid.open) props.onGrid(); setTab("site");}}>Site fit</button>
        <button type="button" className={`segmented ${showingPower ? "on" : ""}`} aria-pressed={showingPower} onClick={() => setTab("power")}>Power</button>
      </div>}
      {!showingPower && props.marketMode && !listing && <MarketEvidence metric={props.marketMode} deal={powerDeal} site={site} inspection={props.washInspection} expanded={Boolean(props.washInspection?.radius)} onOpenSpaces={props.onOpenSpaces} />}
      {showingPower ? <MapPowerCard deal={props.powerDeal} site={props.powerSite} grid={props.grid} onGrid={props.onGrid}/> : <dl className="preview-facts">
        {commercial && <div><dt>Opportunity register recommendation</dt><dd>{recommendation(commercial.primary)}<small className="preview-missing">{offeredTransaction(commercial.primary, powerDeal?.selectionResearch?.scope)}</small></dd></div>}
        {commercial && powerDeal?.pendingDrop && <div><dt>Drop proposal</dt><dd>Awaiting approval</dd></div>}
        {asking && <div><dt>Asking price</dt><dd>{asking.value}{asking.source && <small className="preview-missing">{asking.source}</small>}</dd></div>}
        {fit ? <div><dt>{powerDeal?.charging?.workingLayout ? "Shared layout" : fit.groundFit ? "Site-wide stall evidence" : "Charging spaces"}</dt><dd>{powerDeal?.charging?.workingLayout?.drawingAvailable
            ? <a className="text-link" href={workingDrawingHref(powerDeal.deal_id, powerDeal.charging.workingLayout.mixId)}>{fit.value}</a>
            : <button type="button" className="text-link" onClick={()=>onOpen("space-options")}>{fit.value}</button>}<small className="preview-missing">{fit.basis}</small></dd></div> : fact ? <div><dt>{fact.label}</dt><dd>{fact.value}{fact.date && ` · ${fact.date}`}{fact.source && <small className="preview-missing">{fact.source}</small>}</dd></div> : <div><dt>Site fit</dt><dd>{props.loading ? "Checking…" : "No site-fit figure on file"}</dd></div>}
        <div><dt>Next check</dt><dd>{powerDeal?.chargingSizeCheck || (commercial ? nextDecision(commercial) : powerDeal?.charging?.merit.next ?? review)}<small className="preview-missing">{commercial ? [commercial.primary.owner || "Decision owner unassigned", commercial.primary.revisitOn].filter(Boolean).join(" · ") : powerDeal?.charging ? "Charging case" : origin}</small>{!commercial && missing && !props.loading && <small className="preview-missing">{missing}</small>}</dd></div>
      </dl>}
      {!showingPower && evidence?.kind !== "layout" && props.signedIn && !listing && !site?.land_only && spaceId && <SpaceOptions key={spaceId} site={spaceId} compact onOpen={() => onOpen("space-options")} />}
      {!showingPower && props.signedIn && powerDeal?.charging && !site?.land_only && (powerDeal.charging.workingLayout
        ? <WorkingAcquisitionLayout site={powerDeal.deal_id} working={powerDeal.charging.workingLayout}/>
        : <section className="charging-preview">
        <strong>Charging economics</strong><span>{chargingActionLabel(powerDeal.charging.merit.action)}</span>
        <p>{powerDeal.charging.utility ? <ChargingLink site={powerDeal.deal_id} basis="utility">{cost.value} / charge</ChargingLink> : cost.amount == null ? cost.value : cost.value + " / charge"}
          {depot?.amount!=null && " · $"+depot.amount.toFixed(2)+" "+depot.label}</p>
        {priced && <small>{pricedCaseLabel(priced)}</small>}
        <small>{cost.basis}</small>
        {(powerDeal.charging.result.peakSessions!=null || powerDeal.charging.result.opening || powerDeal.charging.merit.downsideGap!=null) && <small>
          {powerDeal.charging.stale ? "Saved operating assumptions, recalculation needed" : powerDeal.charging.selected ? "Saved operating case" : "Detailed operating model"} · {powerDeal.charging.name}
          {powerDeal.charging.selectedStalls!=null && " · "+powerDeal.charging.selectedStalls+" stalls"}
          {powerDeal.charging.merit.downsideGap!=null && " · downside gap $"+powerDeal.charging.merit.downsideGap.toFixed(2)+" per charge"}
          {powerDeal.charging.result.peakSessions!=null && " · "+powerDeal.charging.result.peakSessions+" peak charges"}
          {powerDeal.charging.result.opening && " · "+powerDeal.charging.result.opening}</small>}
        {!powerDeal.charging.selected && <p className="layer-meta">{filedScreenLabel(powerDeal.charging.screen)}</p>}<ChargingLink site={powerDeal.deal_id} basis={screenBasis(powerDeal.charging)} revision={powerDeal.charging.selected}/>
      </section>)}
      {!props.grid.open && <div className="preview-actions">
      {!showingPower && power && <PowerFollowUp deal={props.powerDeal} site={props.powerSite} primary />}
      {!showingPower && evidence?.kind === "county" && <a className="primary preview-open" href={evidence.href} target="_blank" rel="noopener noreferrer">Open county record <span aria-hidden="true">↗</span><span className="sr"> (opens in a new tab)</span></a>}
      {!showingPower && evidence?.kind === "layout" && <button className="primary preview-open" type="button" onClick={() => onOpen("space-options")}>Inspect layout</button>}
      {!showingPower && evidence?.kind === "space" && <button className="primary preview-open" type="button" onClick={() => onOpen("open-land")}>Check open land</button>}
      {!showingPower && evidence?.kind === "financials" && <FinancialsEntry dealId={evidence.id} compact />}
      {props.signedIn && powerDeal?.kind==="pipeline" && !site?.land_only && <button type="button" className="paper-btn preview-open" onClick={()=>onOpen("purchase")}>Site financials</button>}
      {props.onCompare && <button className="paper-btn preview-open" type="button" onClick={props.onCompare}
        disabled={props.comparisonFull && !props.compared}>{props.compared ? "Remove from comparison" : props.comparisonFull ? "Comparison full" : "Add to comparison"}</button>}
      <button type="button" className={showingPower || evidence || power ? "text-link preview-open" : "primary preview-open"} onClick={() => onOpen()}>Open site record <ArrowRight size={16} aria-hidden="true" /></button>
      {(props.onSatellite || (props.signedIn && !listing && access.enabled && canWrite(access.actionRole))) && <details className="disclosure preview-more"><summary className="disclosure">More actions</summary>
      {props.onSatellite && <button className="text-link preview-open" type="button" onClick={props.onSatellite}>View satellite</button>}
      {props.signedIn && !listing && access.enabled && canWrite(access.actionRole) && <button type="button" className="text-link preview-open" onClick={() => onOpen("finding")}>Record finding</button>}
      </details>}
      </div>}
    </aside>
  );
}
