import { pipelineCost } from "@/lib/charging/pipelineCost";
import { isEmptyPhrase, normalizeMoneyText, plainDollars } from "@/lib/displayMoney";
import { contactFromComms } from "@/lib/visitDisplay";
import { askingView } from "@/lib/selection/acquisitionPrice";
import EmptyValue from "./EmptyValue";
import type { PowerRecords } from "@/lib/powerLinkIndex";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { DealProps, SiteProps, UnscreenedProps } from "@/lib/types";
import { cleanNote, folderHref, formatRecordedDate, leadSourceLine, listingCue, shownBroker, shownFirm, shownPriceSource } from "@/lib/format";
import { NEAR_TIP, contactDate, serviceAreaChip, serviceAreaShort } from "@/lib/cardStatus";
import { cityLabel } from "@/lib/search/siteLine";
import { marketEvidence } from "@/lib/marketContext";
import "./site-record.css";
import { safePackageHref } from "@/lib/financials";
import DrawerGrip from "./DrawerGrip";
import { NextStepCard, WorkbookActivity } from "./actions/NextStepCard";
import Timeline from "./timeline/Timeline";
import { ChipFace } from "./ChipFace";
import { stageChipLabel } from "@/lib/chips";
import { droppedDecisionLine } from "@/lib/droppedLine";
import { isQuickLube, nextStepText, plainVerdict, QUICK_LUBE_LABEL, stageTone, statusOf } from "@/lib/labels";
import { acreUnit, cashTile, checkedPhrase, factsForDeal, factsForSite, fullMoney, isOpenLandBlank, powerSummary, revenueTile, sheetMoney, spareLandSqft, universeTrafficLine } from "@/lib/keyNumbers";
import { MeritCard } from "./SiteMerit";
import { PendingFigure, usePnlTiles, type PnlTiles } from "./FinancialsEntry";
import { basisBadge } from "@/lib/pricing";
import { nearestSheetSnap, stepSheet, type SheetSnap } from "@/lib/sheetSnap";
import { cardPhotos, isPanoUrl, withCardFrontage } from "@/lib/photos";
import { aerialTile } from "@/lib/aerial";
import KeyStrip, { CapacityFacts, SitePacket } from "./KeyStrip";
import SiteVisit from "./SiteVisit";
import dynamic from "next/dynamic";
const LoiWorkspace = dynamic(() => import("./loi/Workspace"));
import PanelSections, { RecordNavigation } from "./PanelSections";
import PurchaseReview from "./PurchaseReview";
import Economics from "./Economics";
import MarketEvidence, {type WashInspection} from "./MarketEvidence";
import RecordBrief from "./RecordBrief";
import SitePhotos from "./SitePhotos";
import SpaceOptions, { type MapOutline } from "./spaces/SpaceOptions";
import SpaceSummary from "./spaces/SpaceSummary";
import { NdaChip } from "./NdaChip";
import NdaCardLine from "./NdaCardLine";
import { cardNdaLabel } from "@/lib/nda";
import { LocationFix } from "./LocationFix";
import { siteHref } from "@/lib/siteLink";
import { ChipRow, TagChip } from "./TagChip";
import { chipsForDeal } from "@/lib/tags/show";
import { DILIGENCE_FAMILIES, sectionChips } from "@/lib/tags/vocab";
import type { TagView } from "@/lib/tags/map";

function acres(value: number | null | undefined, text?: string) {
  const shown = acreUnit(value, text);
  return shown || "—";
}

function websiteLabel(url: string) {
  try {
    const parsed = new URL(url);
    return parsed.hostname.replace(/^www\./, "");
  } catch {
    return url.replace(/^https?:\/\//i, "");
  }
}

type SheetControl = {
  expanded: boolean;
  snap?: SheetSnap;
  onToggle: () => void;
  onSnap?: (snap: SheetSnap) => void;
  onStep?: (direction: "more" | "less") => void;
};

function SheetHandle({ sheet }: { sheet?: SheetControl }) {
  const drag = useRef<{ y: number; height: number; moved: boolean } | null>(null);
  const ignoreClick = useRef(false);
  function step(direction: "more" | "less") {
    if (sheet?.onStep) {
      sheet.onStep(direction);
      return;
    }
    sheet?.onSnap?.(stepSheet(sheet.snap ?? "peek", direction));
  }
  return (
    <div className="sheet-handle" data-testid="sheet-handle">
      <button
        type="button"
        className="sheet-grab"
        aria-label="Drag sheet"
        aria-keyshortcuts="ArrowUp ArrowDown"
        onPointerDown={(event) => {
          if (!sheet?.onSnap) return;
          const drawer = event.currentTarget.closest(".drawer") as HTMLElement | null;
          if (!drawer) return;
          ignoreClick.current = false;
          const measured = drawer.getBoundingClientRect().height;
          drag.current = { y: event.clientY, height: measured, moved: false };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          const info = drag.current;
          if (!info) return;
          const drawer = event.currentTarget.closest(".drawer") as HTMLElement | null;
          if (!drawer) return;
          const delta = info.y - event.clientY;
          if (Math.abs(delta) > 8) info.moved = true;
          if (!info.moved) return;
          const next = Math.min(window.innerHeight * 0.92, Math.max(140, info.height + delta));
          drawer.style.height = `${Math.round(next)}px`;
        }}
        onPointerUp={(event) => {
          const info = drag.current;
          drag.current = null;
          const drawer = event.currentTarget.closest(".drawer") as HTMLElement | null;
          if (!info || !drawer || !sheet?.onSnap) return;
          if (!info.moved) {
            drawer.style.height = "";
            return;
          }
          ignoreClick.current = true;
          const dragged = Number.parseFloat(drawer.style.height);
          const height = Number.isFinite(dragged) ? dragged : info.height || drawer.getBoundingClientRect().height;
          drawer.style.height = "";
          sheet.onSnap(nearestSheetSnap(height, window.innerHeight));
        }}
        onPointerCancel={() => {
          drag.current = null;
          const drawer = document.querySelector(".drawer") as HTMLElement | null;
          if (drawer) drawer.style.height = "";
        }}
        onClick={() => {
          if (ignoreClick.current) {
            ignoreClick.current = false;
            return;
          }
          step("more");
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowUp" || event.key === "ArrowRight") {
            event.preventDefault();
            step("more");
          }
          if (event.key === "ArrowDown" || event.key === "ArrowLeft") {
            event.preventDefault();
            step("less");
          }
        }}
      />
    </div>
  );
}

function DecisionChips({
  deal,
  waiting,
  extras = [],
  testId,
}: {
  deal?: DealProps | null;
  waiting?: TagView | null;
  extras?: TagView[];
  testId?: string;
}) {
  if (!deal && !waiting && !extras.length) return null;
  return (
    <div className="card-chips decision-chips" data-testid={testId}>
      {deal ? <><span className="sr">Deal stage</span><StageChip deal={deal} /></> : null}
      {waiting ? <TagChip chip={waiting} compact /> : null}
      {extras.map((chip) => <TagChip key={chip.family} chip={chip} compact />)}
    </div>
  );
}

function factText(record: object | null | undefined, key: string): string {
  if (!record) return "";
  const value = (record as Record<string, unknown>)[key];
  if (value == null || value === "") return "";
  return String(value);
}

function QuickLubeFacts({ site, deal }: { site?: SiteProps | null; deal?: DealProps | null }) {
  if (!isQuickLube(site?.business_type) && !isQuickLube(deal?.business_type)) return null;
  const record = { ...(deal || {}), ...(site || {}) };
  const text = (key: string) => factText(record, key);
  const brand = text("brand_type");
  const verdict = text("owner_verdict");
  const miles = text("miles_to_depot");
  return (
    <section data-testid="quick-lube-facts">
      <h3>{QUICK_LUBE_LABEL}</h3>
      <div className="kv">
        <span>Brand</span>
        <div>
          {brand ? <ChipFace className="stage-pill tone-pine" label={brand} testId="brand-chip" /> : "—"}
          {text("brand_note") ? ` ${text("brand_note")}` : ""}
        </div>
        <span>Bays</span><div>{text("bay_count") || "—"}</div>
        <span>Lifts</span><div>{text("lift_count") || "—"}</div>
        <span data-evidence="land">Lot</span><div>{text("lot_sqft") ? `${text("lot_sqft")} sq ft` : "—"}</div>
        <span>Outside</span><div>{text("outside_sqft") ? `${text("outside_sqft")} sq ft` : "—"}{text("outside_note") ? ` ${text("outside_note")}` : ""}</div>
        <span>Owner</span><div>{text("owner_of_record") || text("owner") || "—"}</div>
        <span>Owns the lot</span>
        <div>{verdict ? <ChipFace className="stage-pill tone-sand" label={verdict} testId="owner-verdict-chip" /> : "—"}</div>
        <span>Listed</span><div>{text("listing_status") || "—"}{text("listing_source") ? ` ${text("listing_source")}` : ""}</div>
        <span>Depot</span><div>{miles ? `${miles} mi` : "—"}</div>
      </div>
      {text("source_tag") ? <p className="note">{text("source_tag")}</p> : null}
    </section>
  );
}

function FigureSkeleton() {
  return (
    <div className="skeleton-block" data-testid="figures-loading" aria-busy="true">
      <span className="skeleton" />
      <span className="skeleton short" />
      <span className="skeleton" />
      <p className="sr">Loading figures</p>
    </div>
  );
}

function SiteSnapshot({ site, deal, signedIn, tiles, pending }: {
  site?: SiteProps | null; deal?: DealProps | null; signedIn: boolean; tiles: PnlTiles | null; pending: boolean;
}) {
  const market = marketEvidence(deal, site);
  const power = powerSummary(deal ? factsForDeal(deal) : site ? factsForSite(site) : []);
  const cash = deal && cashTile(deal);
  const revenue = deal && revenueTile(deal);
  const showIncome = signedIn && cash && !cash.hidden;
  const ask = deal ? askingView(deal).text : sheetMoney(site?.asking_price, site?.asking_price_display);
  const statementLabel = tiles?.cash.note.split(" · ")[0];
  const cashLabel = statementLabel || deal?.cash_flow_label || "Cash flow";
  const cashNote = tiles ? tiles.cash.note.replace(cashLabel + " · ", "") : [cash?.note, basisBadge(deal?.earnings_basis) || basisBadge(cash?.basis)].filter(Boolean).join(" · ");
  const revenueNote = tiles ? tiles.revenue.note : deal?.revenue_basis;
  const cashTitle = /normal/i.test(cashLabel) ? cashLabel : `Stated ${cashLabel}`;
  const figure = (value: string | undefined, hint?: string) => {
    const text = normalizeMoneyText(value || "");
    return isEmptyPhrase(text) ? <EmptyValue hint={hint} /> : text;
  };
  return <section className="record-snapshot" aria-label="Site at a glance" data-testid="card-numbers">
    <h3>Site at a glance</h3>
    <dl>
      {signedIn && <div><dt>Asking price</dt><dd>{figure(ask, "Check the listing or ask the broker")}</dd></div>}
      {showIncome && <>
        <div data-testid="overview-revenue"><dt>Stated revenue</dt><dd>{pending ? <PendingFigure/> : <><strong>{figure(tiles?.revenue.text || revenue?.text, "Ask for the annual statement")}</strong>
          {revenueNote && <small>{revenueNote}</small>}</>}</dd></div>
        <div data-testid="overview-cash"><dt>{cashTitle}</dt><dd>{pending ? <PendingFigure/> : <><strong>{figure(tiles?.cash.text || cash.value, "Ask for earnings")}</strong>
          {cashNote && <small>{cashNote}</small>}</>}</dd></div>
      </>}
      <div><dt>Power evidence</dt><dd>{power || <EmptyValue hint="Add a utility reading" />}</dd></div>
      <div><dt>{market.trafficBasis || "Road traffic"}</dt><dd>{market.traffic == null ? <EmptyValue hint="No traffic count recorded" /> : market.traffic.toLocaleString("en-US") + " vehicles/day"}</dd></div>
      {market.washes != null && <div><dt>Washes within 1 mi</dt><dd>{market.washes}</dd></div>}
    </dl>
    {showIncome ? <p className="layer-meta">Stated figures are the seller package. Financials shows the normalized recast when one is on file.</p> : null}
  </section>;
}

const correspondenceCache = new Map<string, { name: string; email: string } | null>();

function useCorrespondenceContact(siteId: string, enabled: boolean) {
  const [contact, setContact] = useState<{ name: string; email: string } | null>(() => correspondenceCache.get(siteId) ?? null);
  const [settled, setSettled] = useState(() => !enabled || correspondenceCache.has(siteId));
  useEffect(() => {
    if (!enabled || !siteId) return undefined;
    const cached = correspondenceCache.get(siteId);
    if (cached !== undefined) {
      setContact(cached);
      setSettled(true);
      return undefined;
    }
    setContact(null);
    let cancel = false;
    const controller = new AbortController();
    setSettled(false);
    fetch(`/api/data/comms?id=${encodeURIComponent(siteId)}`, { signal: controller.signal, cache: "no-store" })
      .then(async (response) => (response.ok ? response.json() as Promise<{ rows?: { person?: string; summary?: string }[]; internal?: { person?: string; summary?: string }[] }> : null))
      .then((body) => {
        const next = contactFromComms([...(body?.rows || []), ...(body?.internal || [])]);
        correspondenceCache.set(siteId, next);
        if (!cancel) {
          setContact(next);
          setSettled(true);
        }
      })
      .catch(() => {
        if (!cancel) setSettled(true);
      });
    return () => {
      cancel = true;
      controller.abort();
    };
  }, [siteId, enabled]);
  return { contact, settled };
}

function SummaryStrip({ deal, site, signedIn, pending }: { deal: DealProps; site?: SiteProps | null; signedIn: boolean; pending: boolean }) {
  const ask = askingView(deal);
  const cash = cashTile(deal);
  const cost = deal.charging ? pipelineCost(deal.charging).value : "";
  const next = deal.opportunityReview?.primary.next || deal.next_step || "";
  const phone = site?.phone?.trim() || "";
  const broker = shownBroker(deal);
  const correspondence = useCorrespondenceContact(deal.deal_id, signedIn && !phone && !broker);
  const normalized = deal.purchase?.inputs?.normalized;
  const statedEmpty = !signedIn || cash.hidden || isEmptyPhrase(cash.value);
  const statedLabel = /normal/i.test(deal.cash_flow_label || "") ? (deal.cash_flow_label || "Normalized EBITDA") : "Stated EBITDA";
  const showNormalized = normalized != null && Number.isFinite(normalized);
  const earningsLabel = statedEmpty && showNormalized ? "Normalized EBITDA" : statedLabel;
  const earningsValue = statedEmpty && showNormalized ? plainDollars(normalized) : normalizeMoneyText(cash.value);
  const contactName = broker || correspondence.contact?.name || "";
  const contactEmail = correspondence.contact?.email || "";
  return <dl className="summary-strip" aria-label="Site summary">
    <div><dt>Stage</dt><dd><StageChip deal={deal} /></dd></div>
    <div><dt>Ask</dt><dd>{!signedIn || isEmptyPhrase(ask.amount) ? <EmptyValue hint="Check the listing" /> : normalizeMoneyText(ask.amount)}</dd></div>
    <div><dt>{earningsLabel}</dt><dd>{!signedIn ? <EmptyValue /> : pending && !showNormalized ? <PendingFigure /> : isEmptyPhrase(earningsValue) ? <EmptyValue hint="Ask for earnings" /> : <>
      {earningsValue}
      {!statedEmpty && showNormalized ? <small>Normalized {plainDollars(normalized)}</small> : null}
    </>}</dd></div>
    <div><dt>Per charge</dt><dd>{!signedIn || isEmptyPhrase(cost) ? <EmptyValue hint="Needs a layout" /> : cost}</dd></div>
    <div><dt>Next</dt><dd>{next ? <span className="summary-next" title={next}>{next}</span> : <EmptyValue hint="Choose the next check" />}</dd></div>
    <div><dt>Contact</dt><dd>{phone ? <a className="text-link" href={`tel:${phone}`}>{contactName || phone}</a> : contactEmail ? <a className="text-link" href={`mailto:${contactEmail}`}>{contactName || contactEmail}</a> : contactName ? <a className="text-link" href={`/?site=${encodeURIComponent(deal.deal_id)}&panel=activity&sheet=full`}>{contactName}</a> : !correspondence.settled ? <span className="skeleton" aria-busy="true"><span className="sr">Loading contact</span></span> : <EmptyValue hint="Add a contact on the property record" />}</dd></div>
  </dl>;
}

function visibleChips(deal: DealProps, signedIn: boolean): TagView[] {
  return chipsForDeal({ ...deal }, signedIn);
}

function StageChip({ deal }: { deal: DealProps }) {
  const pending = String(deal.stage_pending || "").trim();
  const decision = droppedDecisionLine(deal);
  return (
    <span className="stage-block">
      <ChipFace
        className={`stage-pill tone-${stageTone(deal)}`}
        testId="stage-chip"
        label={stageChipLabel(deal.stage, deal.stage_group)}
        detail={decision}
        pending={pending}
      />
      {decision ? <span className="stage-decision" data-testid="dropped-decision">{decision}</span> : null}
    </span>
  );
}

function AreaChip({ record }: { record: { service_area_class?: DealProps["service_area_class"]; service_area_distance_mi?: number | null } }) {
  const label = serviceAreaChip(record);
  if (!label) return null;
  const near = record.service_area_class === "near_0_5" || record.service_area_class === "near_5_10";
  return <span className={record.service_area_class === "outside" ? "badge gone" : "badge quiet near-chip"} data-testid={near ? "near-chip" : "service-area-chip"} data-short={near ? serviceAreaShort(record) : undefined} title={near ? NEAR_TIP : undefined}>{label}</span>;
}

function CardLink({ href, label, testId, title }: { href?: string; label: string; testId: string; title?: string }) {
  if (!href) return <span className="card-link missing" data-testid={testId}>{label}</span>;
  return (
    <a className="text-link" data-testid={testId} href={href} target="_blank" rel="noopener noreferrer" title={title}>
      {label} ↗
    </a>
  );
}

function CardLinks({
  listing,
  folder,
  packageHref,
  map,
  street,
  signedIn,
  listingTitle,
  streetLabel = "Street View",
  hideEmptyStreet = false,
}: {
  listing?: string;
  folder?: string;
  packageHref?: string;
  map?: string;
  street?: string;
  signedIn: boolean;
  listingTitle?: string;
  streetLabel?: string;
  hideEmptyStreet?: boolean;
}) {
  return (
    <p className="card-links">
      <CardLink href={listing} label={listing ? "Listing" : "No listing on file"} testId="listing-link" title={listingTitle} />
      {folder && <CardLink href={folder} label="Site folder" testId="site-folder-link" />}
      {signedIn && packageHref && <CardLink href={packageHref} label="Financial package" testId="package-link" />}
      <CardLink href={map} label="Map" testId="map-link" />
      {hideEmptyStreet && !street ? null : <CardLink href={street} label={streetLabel} testId="street-view-link" />}
    </p>
  );
}

function CardFooter({ onOpenReview, onCompare, compared }: { onOpenReview?: () => void; onCompare?: () => void; compared?: boolean }) {
  if (!onOpenReview && !onCompare) return null;
  return (
    <div className="card-footer">
      {onOpenReview ? <button className="text-link" type="button" onClick={onOpenReview}>Open in Review</button> : null}
      {onCompare ? (
        <button className="text-link" type="button" aria-pressed={Boolean(compared)} onClick={onCompare}>{compared ? "In compare" : "Add to compare"}</button>
      ) : null}
    </div>
  );
}

function usePackageHref(id: string, signedIn: boolean) {
  const [href, setHref] = useState("");
  useEffect(() => {
    if (!signedIn || !id) {
      setHref("");
      return undefined;
    }
    let cancel = false;
    fetch(`/api/data/financials/${encodeURIComponent(id)}`, { cache: "no-store" })
      .then(async (response) => (response.ok ? await response.json() as { packageHref?: string } : null))
      .then((body) => {
        if (!cancel) setHref(safePackageHref(body?.packageHref, true));
      })
      .catch(() => undefined);
    return () => {
      cancel = true;
    };
  }, [id, signedIn]);
  return href;
}

function mapHref(lat?: number | null, lng?: number | null) {
  if (lat == null || lng == null || Number.isNaN(lat) || Number.isNaN(lng)) return "";
  return `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;
}

function mapsLinks(
  lat?: number | null,
  lng?: number | null,
  listing?: { listing_url?: string | null; listing_removed?: boolean | null } | null,
  required = false,
  folderUrl?: string | null,
  streetViewUrl?: string | null,
) {
  const hasMap = lat != null && lng != null && !Number.isNaN(lat) && !Number.isNaN(lng);
  const cue = listing ? listingCue(listing) : null;
  const showListing = Boolean(cue && (required || cue.url));
  const folder = folderHref(folderUrl);
  const point = hasMap ? `${lat},${lng}` : "";
  const generated = hasMap ? `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${point}` : "";
  const street = streetViewUrl && isPanoUrl(streetViewUrl) ? streetViewUrl : generated;
  if (!hasMap && !showListing && !folder && !street) return null;
  return (
    <p className="map-links">
      {hasMap ? (
        <a href={`https://www.google.com/maps/search/?api=1&query=${point}`} target="_blank" rel="noopener noreferrer">Open in Google Maps</a>
      ) : null}
      {street ? (
        <a href={street} target="_blank" rel="noopener noreferrer" data-testid="street-view-link">Street View</a>
      ) : null}
      {showListing && cue ? (
        cue.url ? (
          <a className="listing-link" data-testid="listing-link" href={cue.url} target="_blank" rel="noopener noreferrer">{cue.label}</a>
        ) : (
          <span className="listing-link muted" data-testid="listing-link">{cue.label}</span>
        )
      ) : null}
      {folder ? (
        <a className="listing-link" data-testid="site-folder-link" href={folder} target="_blank" rel="noopener noreferrer">Open site folder ↗</a>
      ) : null}
    </p>
  );
}

function RecordDrawer({ id, name, address, context, status, banner, tools, navigation = true, visits = false, offers = false, sheet, onClose, onSwipe, signedIn, children }: {
  id: string; name: string; address?: string; context?: string; status?: ReactNode; banner?: ReactNode; tools?: ReactNode; navigation?: boolean; visits?: boolean; offers?: boolean;
  sheet?: SheetControl; onClose?: () => void; onSwipe?: (direction: "next" | "prev") => void; signedIn: boolean; children: ReactNode;
}) {
  return <aside aria-label={name || id} data-record={id} className={`drawer site-record ${sheet?.expanded ? "expanded" : ""} snap-${sheet?.snap || (sheet?.expanded ? "full" : "half")}`}
      onTouchStart={(event) => {
        if ((event.target as HTMLElement).closest(".drawer-grip, .sheet-handle, .panel-tabs, input, select, textarea, button, a")) return;
        (event.currentTarget as HTMLElement).dataset.x = String(event.changedTouches[0]?.clientX ?? "");
        (event.currentTarget as HTMLElement).dataset.y = String(event.changedTouches[0]?.clientY ?? "");
      }}
      onTouchEnd={(event) => {
        if ((event.target as HTMLElement).closest(".drawer-grip, .sheet-handle, .panel-tabs, input, select, textarea, button, a")) return;
        const startX = Number((event.currentTarget as HTMLElement).dataset.x || "");
        const startY = Number((event.currentTarget as HTMLElement).dataset.y || "");
        const dx = (event.changedTouches[0]?.clientX ?? startX) - startX;
        const dy = (event.changedTouches[0]?.clientY ?? startY) - startY;
        if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy)) return;
        onSwipe?.(dx < 0 ? "next" : "prev");
      }}
    >
      <span className="sr">{id}</span>
      <DrawerGrip />
      <SheetHandle sheet={sheet} />
      <header className="record-identity" data-testid="panel-top">
        <div className="record-title">
          <p className="eyebrow">{context || "Site record"}</p>
          <h2>{name || address || id}</h2>
          {address && address !== name && <p className="record-address">{address}</p>}
          {status}
        </div>
        <div className="record-close">
          {sheet?.onSnap ? <button type="button" className="text-link only-mobile" onClick={() => sheet.onSnap?.("peek")}>Map</button> : null}
          <button className="close" type="button" aria-label="Close" onClick={onClose}>×</button>
        </div>
      </header>
      {navigation && <RecordNavigation financials={signedIn} visits={visits} offers={offers} />}
      <div className="drawer-scroll">{banner}{tools}{children}</div>
    </aside>;
}

export default function Detail({
  site,
  depotMiles,
  lat,
  lng,
  onOpenDeal,
  onOpenParty,
  linkedDeal,
  onAddCompare,
  compared = false,
  onOpenReview,
  sameOwner,
  onClose,
  sheet,
  extras,
  acquisitionLinks,
  banner,
  onSwipe,
  figuresReady = true,
  related,
  signedIn = false,
  offerAccess = false,
  outsideFilter = false,
  locationFix = null,
  savedLots,
  spaceCount = 0,
  spaceSlots = 0,
  spaceSqft = 0,
  onMarkSpace,
  spaceNote,
  onLayoutOverlay,
  washInspection,
  power,

  onOpenNda,
}: {
  washInspection?: WashInspection;
  power?: PowerRecords;

  site: SiteProps | null;
  depotMiles?: number | null;
  lat?: number | null;
  lng?: number | null;
  onOpenDeal?: () => void;
  onOpenParty?: (name: string) => void;
  linkedDeal?: DealProps | null;
  onAddCompare?: () => void;
  compared?: boolean;
  onOpenReview?: () => void;
  sameOwner?: { site_id: string; name: string }[];
  onClose?: () => void;
  sheet?: SheetControl;
  extras?: ReactNode;
  acquisitionLinks?: ReactNode;
  banner?: ReactNode;
  onSwipe?: (direction: "next" | "prev") => void;
  figuresReady?: boolean;
  related?: ReactNode;
  signedIn?: boolean;
  offerAccess?: boolean;
  outsideFilter?: boolean;
  locationFix?: "edit" | "propose" | null;
  savedLots?: ReactNode;
  spaceCount?: number;
  spaceSlots?: number;
  spaceSqft?: number;
  onMarkSpace?: () => void;
  spaceNote?: string;
  onLayoutOverlay?: (next: MapOutline | null) => void;
  onOpenNda?: (id: string) => void;
}) {
  const packageHref = usePackageHref(linkedDeal?.deal_id || site?.linked_deal_id || "", signedIn);
  const pnl = usePnlTiles(signedIn && linkedDeal && linkedDeal.kind !== "land" ? linkedDeal.deal_id : "");
  const figuresPending = !pnl.settled;
  if (!site) return null;
  const card = withCardFrontage(cardPhotos(site, linkedDeal), lat, lng, site.street_view_url);
  const pano = card.frontageUrl;
  const aerial = card.status === "Deferred" ? null : aerialTile(lat, lng);
  const price = site.asking_price_display;
  const why = site.summary_why || "Not screened yet.";
  const next = nextStepText(site);
  const unscreened = !site.verdict && (!site.summary_why || site.summary_why === "Not screened yet.") && next === "Not screened yet.";
  const waitingChip = linkedDeal ? visibleChips(linkedDeal, signedIn).find((chip) => chip.family === "waiting_on" && chip.code !== "nothing") || null : null;
  const nextCard = (
    <NextStepCard
      kind="site"
      id={site.site_id}
      stageGroup={linkedDeal?.stage_group}
      stage={linkedDeal?.stage || site.pipeline_stage}
      signedIn={signedIn}
      workbookId={linkedDeal?.deal_id || site.linked_deal_id || ""}
      suggestedDrop={linkedDeal?.suggested_drop}
      commercialReview={Boolean(linkedDeal?.opportunityReview)}
      blocker={linkedDeal}
      waitingShown={Boolean(waitingChip)}
    />
  );
  const screening = statusOf(site);
  const screeningBadge = <span data-testid="site-screening-status" className={`badge ${site.verdict === "PASS" ? "checked" : site.verdict === "FAIL" || site.verdict === "NOT_A_WASH" ? "gone" : "pending"}`} title={screening.note}>{screening.label}</span>;
  return (
    <RecordDrawer key={site.site_id} offers={offerAccess && signedIn && linkedDeal?.kind==="pipeline" && linkedDeal.stage_group!=="dropped" && !!linkedDeal.charging} id={site.site_id} name={site.name} address={site.address} context={[cityLabel(site.city), site.business_type || (site.land_only ? "Land" : "Universe site")].filter(Boolean).join(" · ")}
      status={linkedDeal ? <DecisionChips deal={linkedDeal} waiting={waitingChip} /> : <div className="card-chips">{screeningBadge}</div>} banner={banner} sheet={sheet} onClose={onClose} onSwipe={onSwipe} signedIn={signedIn}
      tools={<>
        {locationFix ? <LocationFix id={site.site_id} mode={locationFix} address={site.address || ""} lat={lat} lng={lng} /> : null}
        {outsideFilter ? <p className="note" data-testid="outside-filter">Outside the current filter</p> : null}
        {site.land_only ? <p className="note">Land site</p> : null}
        {site.origin === "off-market" ? <p className="note">Other off-market</p> : null}

      </>}>
      <PanelSections
        offer={offerAccess && signedIn && linkedDeal?.kind==="pipeline" && linkedDeal.stage_group!=="dropped" && !!linkedDeal.charging && <LoiWorkspace key={linkedDeal.deal_id} deal={linkedDeal}/>}
        purchase={signedIn && linkedDeal?.kind==="pipeline" && !site.land_only && <PurchaseReview power={power} key={linkedDeal.deal_id} deal={linkedDeal} pnl={pnl}/>}
        market={<MarketEvidence deal={linkedDeal} site={site} inspection={washInspection} expanded />}
        economics={<>{signedIn && linkedDeal?.charging && (linkedDeal.kind !== "pipeline" || site.land_only) && <MeritCard deal={linkedDeal}/>}<Economics pnl={pnl} deal={linkedDeal} site={site} signedIn={signedIn} /></>}
        overview={
          <>
            <SitePhotos layout="frame" card={card} siteKey={site.site_id} />
            {acquisitionLinks}
            <RecordBrief power={power} target={{ kind: "site", id: site.site_id }} pnl={pnl} site={site} deal={linkedDeal} signedIn={signedIn}
              snapshot={figuresReady ? <SiteSnapshot site={site} deal={linkedDeal} signedIn={signedIn} tiles={pnl.tiles} pending={figuresPending} /> : <FigureSkeleton />} />
            <details className="disclosure record-disclosure">
              <summary className="disclosure">Property, contacts and sources</summary>
              <CardLinks
                listing={linkedDeal?.listing_url || site.listing_url || ""}
                folder={folderHref(site.folder_url || linkedDeal?.folder_url)}
                packageHref={packageHref}
                map={mapHref(lat, lng)}
                hideEmptyStreet
                signedIn={signedIn}
                listingTitle={linkedDeal?.listing_removed ? "May be removed" : undefined}
              />
              {related}
              <div className="record-ids">
                <button className="text-link" type="button" data-testid="copy-site-link" onClick={() => void navigator.clipboard.writeText(siteHref(window.location.origin, site.site_id))}>Copy site link</button>
                {site.also_known_as && <p>Also known as {site.also_known_as}</p>}
                <AreaChip record={linkedDeal?.service_area_class ? linkedDeal : site} />
                {linkedDeal && screeningBadge}
                <p>{site.site_id}{site.linked_deal_id ? ` · ${site.linked_deal_id}` : ""}</p>
              </div>
              {unscreened ? (
                <p>Not screened yet.</p>
              ) : (
                <>
                  <h3>Summary</h3>
                  <p><strong>{plainVerdict(site.verdict)}.</strong> {why}</p>
                  <p>Next step: {next}</p>
                </>
              )}
              <h3>Lead source</h3>
              <p>{leadSourceLine(site, linkedDeal)}</p>
              {linkedDeal && (shownBroker(linkedDeal) || shownFirm(linkedDeal) || linkedDeal.last_broker_contact) ? (
                <>
                  <h3>Broker</h3>
                  <div className="kv">
                    <span>Broker</span>
                    <div>
                      {shownBroker(linkedDeal) ? <button className="text-link" type="button" data-testid="broker-link" onClick={() => onOpenParty?.(shownBroker(linkedDeal))}>{shownBroker(linkedDeal)}</button> : <span title="Not on file">—</span>}
                      {linkedDeal.last_broker_contact ? ` · Last contact ${contactDate(linkedDeal.last_broker_contact)}` : ""}
                    </div>
                    <span>Firm</span>
                    <div>{shownFirm(linkedDeal) ? <button className="text-link" type="button" data-testid="firm-link" onClick={() => onOpenParty?.(shownFirm(linkedDeal))}>{shownFirm(linkedDeal)}</button> : <span title="Not on file">—</span>}</div>
                  </div>
                </>
              ) : null}
              {site.place_note ? (
                <>
                  <h3>Contact</h3>
                  <div className="kv">
                    <span>Note</span><div>{site.place_note}{site.place_note_source ? ` · ${site.place_note_source}` : ""}</div>
                  </div>
                </>
              ) : site.phone || site.website ? (
                <>
                  <h3>Contact</h3>
                  <div className="kv">
                    {site.phone ? <><span>Phone</span><div>{site.phone}{site.phone_source ? ` · ${site.phone_source}` : ""}</div></> : null}
                    {site.website ? (
                      <>
                        <span>Website</span>
                        <div>
                          <a href={site.website} target="_blank" rel="noopener noreferrer">{websiteLabel(site.website)}</a>
                          {site.website_source ? ` · ${site.website_source}` : ""}
                        </div>
                      </>
                    ) : null}
                  </div>
                </>
              ) : null}
              <QuickLubeFacts site={site} deal={linkedDeal} />
              <h3>Owner</h3>
              <p>{site.owner || "—"}</p>
              {site.owner_mail ? <p className="note">Mailing address: {site.owner_mail}</p> : null}
              {sameOwner && sameOwner.length ? (
                <>
                  <h3>Other sites with this owner</h3>
                  <ul>{sameOwner.map((item) => <li key={item.site_id}>{item.name || item.site_id}</li>)}</ul>
                </>
              ) : null}
              {site.assessor_source ? <p className="note">{site.assessor_source}</p> : null}
              <h3>Verdict</h3>
              <div className="kv">
                <span>Verdict</span><div>{plainVerdict(site.verdict)}</div>
                <span>Operating</span><div>{site.operating || "—"}</div>
                <span>Tenure</span><div>{site.tenure || "—"}</div>
              </div>
              {site.research_sources ? (
                <>
                  <h3>Research sources</h3>
                  <p>{site.research_sources}</p>
                  {site.research_note ? <p>{site.research_note}</p> : null}
                </>
              ) : null}
              {cleanNote(site.evidence) ? (
                <details className="disclosure">
                  <summary className="disclosure">Research notes</summary>
                  <p>{cleanNote(site.evidence)}</p>
                </details>
              ) : null}
              <h3>Status</h3>
              <div className="kv">
                <span>Listed</span><div>{site.listed ? "Yes" : "No"}</div>
                <span>Contacted</span><div>{site.contacted ? "Yes" : "No"}</div>
                <span>Depot</span><div title={depotMiles == null && site.miles_to_depot == null ? "Not on file" : undefined}>{depotMiles == null ? (site.miles_to_depot == null ? "—" : `${site.miles_to_depot.toFixed(1)} mi`) : `${depotMiles.toFixed(1)} mi`}</div>
                <span>County parcel</span><div>{site.county_url ? <a href={site.county_url} target="_blank" rel="noopener noreferrer">Open county record</a> : "—"}</div>
                <span>Parcel</span><div>{site.parcel_match === "none" ? "No parcel found" : site.parcel_match === "pin location" ? "Matched by pin location" : site.parcel_match === "parcel number" ? "Matched by parcel number" : "—"}</div>
                {site.listed ? (
                  <>
                    <span>Listing</span>
                    <div>
                      {site.listing_url ? (
                        <a href={site.listing_url} target="_blank" rel="noopener noreferrer">View listing</a>
                      ) : (
                        "No listing link on file"
                      )}
                    </div>
                  </>
                ) : null}
              </div>
              {site.linked_deal_id ? (
                <>
                  <h3>Pipeline deal</h3>
                  <p>
                    <button className="text-link" type="button" data-testid="pipeline-deal-link" onClick={onOpenDeal}>
                      {site.linked_deal_name || site.linked_deal_id}
                    </button>
                    {site.linked_deal_stage ? ` · ${site.linked_deal_stage}` : ""}
                  </p>
                </>
              ) : null}
            </details>
          </>
        }
        numbers={figuresReady ? (
          <>
            {signedIn && !site.land_only && !site.quarantine && <>
              <SpaceOptions key={site.site_id} site={site.site_id} photos={card} onOverlay={onLayoutOverlay} />
              {linkedDeal?.kind === "pipeline" && <a className="text-link" href={"/?" + new URLSearchParams({site:linkedDeal.deal_id,
                city:linkedDeal.city,funnel:"pipeline",panel:"space-options",sheet:"full"})}>Open the linked acquisition layout</a>}
            </>}
            <details className="disclosure record-disclosure record-imagery"><summary className="disclosure">View imagery</summary><SitePhotos card={card} aerialUrl={aerial?.url || ""} siteKey={site.site_id} emptyNote={aerial && !pano ? "Aerial only — no site photos yet" : ""} /></details>
            {signedIn && <SpaceSummary count={spaceCount} slots={spaceSlots} sqft={spaceSqft} note={spaceNote} onMark={onMarkSpace} />}
            {signedIn && savedLots}
            <SitePacket power={power} site={site} deal={linkedDeal} hasPin={lat != null && lng != null} signedIn={signedIn} tiles={pnl.tiles} pending={figuresPending} />
            <details className="disclosure record-disclosure"><summary className="disclosure">Parcel and source readings</summary>
              <div className="kv">
                <span data-evidence="asking">Asking price</span>
                <div>
                  {price || "—"}
                  {site.asking_price_source ? ` · ${site.asking_price_source}` : ""}
                </div>
                <span data-evidence="land">Lot</span><div>{site.parcel_acres != null ? `${site.parcel_acres} ac` : acres(site.lot_ac)}{site.parcel_acres != null || site.lot_ac_source ? ` · ${site.lot_ac_source || "County assessor"}` : ""}</div>
                <span data-evidence="open-land">Open land</span><div title={isOpenLandBlank(spareLandSqft(linkedDeal?.open_land_sqft, site.spare_ac_own, linkedDeal?.open_land_basis).value) ? "Not on file" : undefined}>{(() => { const spare = spareLandSqft(linkedDeal?.open_land_sqft, site.spare_ac_own, linkedDeal?.open_land_basis); return spare.note ? `${spare.value} · ${spare.note}` : spare.value; })()}</div>
                <span data-evidence="power">Power</span>
                <div><CapacityFacts facts={factsForSite(site, linkedDeal)} /></div>
                <span>Adjoining</span><div>{acres(site.spare_ac_adjoining, site.spare_ac_adjoining_text)}</div>
                <span data-evidence="zoning">Zoning</span><div>{site.zoning || "—"}{site.zoning_source ? ` · ${site.zoning_source}` : ""}</div>
                <span data-evidence="traffic">Traffic</span><div title={universeTrafficLine(site) ? undefined : "Not on file"}>{universeTrafficLine(site) || "—"}</div>
                <span>Flood</span><div>{site.flood_zone || "—"}</div>
                <span>Year built</span><div>{site.year_built || "—"}</div>
                <span>County assessed value</span><div>{site.assessed_value_display || "—"}</div>
                <span>County full cash value</span><div>{site.full_cash_value_display || "—"}</div>
                <span>Last recorded sale</span><div>{[formatRecordedDate(site.last_sale_date), site.last_sale_price_display].filter(Boolean).join(" · ") || "—"}</div>
              </div>
              {site.listed && site.in_area && site.apn ? (
                <>
                  <h3>County record</h3>
                  <span className="badge checked">County record pulled</span>
                  <div className="kv">
                    <span>Acres</span><div>{site.parcel_acres != null ? `${site.parcel_acres} ac` : site.lot_ac != null ? `${site.lot_ac} ac` : "—"}</div>
                    <span>Owner</span><div>{site.owner || "—"}</div>
                    <span>Land use</span><div>{site.land_use || site.zoning || "—"}</div>
                    <span>County link</span><div>{site.county_url ? <a href={site.county_url} target="_blank" rel="noopener noreferrer">Open county record</a> : "—"}</div>
                  </div>
                </>
              ) : null}
            </details>
          </>
        ) : <p className="note">Loading figures</p>}
        activity={<>{signedIn && linkedDeal?.opportunityReview && <WorkbookActivity id={linkedDeal.deal_id}/>}<Timeline recordId={site.site_id} relatedId={site.linked_deal_id || ""} ndaId={linkedDeal?.nda_id || ""} onOpenNda={onOpenNda} /></>}
        workflow={<section className="decision-block record-workflow" data-testid="decision-block">
          <h3>Deal actions</h3>
          {nextCard}
          <div className="card-chips">
            <NdaChip deal={linkedDeal || undefined} signedIn={signedIn} showMissing onOpen={onOpenNda} />
            {onOpenNda && linkedDeal?.nda_id && cardNdaLabel(linkedDeal, Boolean(signedIn)) ? (
              <NdaCardLine ndaId={linkedDeal.nda_id} mirror={linkedDeal} onOpen={onOpenNda} />
            ) : null}
          </div>
        </section>}
        discussion={extras}
      />
      <CardFooter onOpenReview={onOpenReview} onCompare={onAddCompare} compared={compared} />
    </RecordDrawer>
  );
}

export function DealDetail({
  deal,
  peers,
  universeSite,
  universeName,
  depotMiles,
  lat,
  lng,
  onOpenSite,
  onOpenParty,
  onClose,
  onCompare,
  onOpenReview,
  compared,
  sheet,
  extras,
  acquisitionLinks,
  banner,
  onSwipe,
  signedIn = false,
  offerAccess = false,
  figuresReady = true,
  related,
  outsideFilter = false,
  locationFix = null,
  savedLots,
  spaceCount = 0,
  spaceSlots = 0,
  spaceSqft = 0,
  onMarkSpace,
  spaceNote,
  onLayoutOverlay,
  washInspection,
  power,

  onOpenNda,
}: {
  washInspection?: WashInspection;
  power?: PowerRecords;

  deal: DealProps;
  peers?: DealProps[];
  universeSite?: SiteProps | null;
  universeName?: string;
  depotMiles?: number | null;
  lat?: number | null;
  lng?: number | null;
  onOpenSite?: () => void;
  onOpenParty?: (name: string) => void;
  onClose?: () => void;
  onCompare?: (on: boolean) => void;
  onOpenReview?: () => void;
  compared?: boolean;
  sheet?: SheetControl;
  extras?: ReactNode;
  acquisitionLinks?: ReactNode;
  banner?: ReactNode;
  onSwipe?: (direction: "next" | "prev") => void;
  signedIn?: boolean;
  offerAccess?: boolean;
  figuresReady?: boolean;
  related?: ReactNode;
  outsideFilter?: boolean;
  locationFix?: "edit" | "propose" | null;
  savedLots?: ReactNode;
  spaceCount?: number;
  spaceSlots?: number;
  spaceSqft?: number;
  onMarkSpace?: () => void;
  spaceNote?: string;
  onLayoutOverlay?: (next: MapOutline | null) => void;
  onOpenNda?: (id: string) => void;
}) {
  const packageHref = usePackageHref(deal.deal_id, signedIn);
  const pnl = usePnlTiles(signedIn && deal.kind !== "land" ? deal.deal_id : "");
  const figuresPending = !pnl.settled;
  const hasPin = lat != null && lng != null;
  const photos = cardPhotos(deal, universeSite);
  const overviewPhotos = withCardFrontage(photos, lat, lng, deal.street_view_url);
  const aerial = photos.status === "Deferred" ? null : aerialTile(lat, lng);
  const cash = cashTile(deal);
  const revenue = revenueTile(deal);
  const cue = listingCue(deal);
  const chips = visibleChips(deal, signedIn);
  const waiting = chips.find((chip) => chip.family === "waiting_on" && chip.code !== "nothing") || null;
  const gap = chips.find((chip) => chip.family === "biggest_gap");
  const recordChips = sectionChips(chips, ["drop_reason", "advance_reason", "package", "listing", "lead_source", "business_check", "photos", "nda"]);
  const diligence = sectionChips(chips, DILIGENCE_FAMILIES);
  const nextCard = (
    <NextStepCard
      kind="deal"
      id={deal.deal_id}
      stageGroup={deal.stage_group}
      stage={deal.stage}
      signedIn={signedIn}
      suggestedDrop={deal.suggested_drop}
      commercialReview={Boolean(deal.opportunityReview)}
      blocker={deal}
      chips={chips}
      waitingShown={Boolean(waiting)}
    />
  );
  return (
    <RecordDrawer key={deal.deal_id} offers={offerAccess && signedIn && deal.kind==="pipeline" && deal.stage_group!=="dropped" && !!deal.charging} visits={signedIn && deal.kind==="pipeline"} id={deal.deal_id} name={deal.name} address={deal.address} context={[cityLabel(deal.city), deal.business_type || (deal.kind === "land" ? "Land" : "Pipeline site")].filter(Boolean).join(" · ")}
      status={<DecisionChips deal={deal} waiting={waiting} extras={gap ? [gap] : []} testId="header-chips" />} banner={<>{deal.kind === "pipeline" ? <SummaryStrip deal={deal} site={universeSite} signedIn={signedIn} pending={figuresPending} /> : null}{banner}</>} sheet={sheet} onClose={onClose} onSwipe={onSwipe} signedIn={signedIn}
      tools={<>
        {locationFix ? <LocationFix id={deal.deal_id} mode={locationFix} address={deal.address || ""} lat={lat} lng={lng} /> : null}
        {outsideFilter ? <p className="note" data-testid="outside-filter">Outside the current filter</p> : null}

      </>}>
      <PanelSections
        offer={offerAccess && signedIn && deal.kind==="pipeline" && deal.stage_group!=="dropped" && !!deal.charging && <LoiWorkspace key={deal.deal_id} deal={deal}/>}
        visit={signedIn && deal.kind==="pipeline" && <SiteVisit siteId={deal.deal_id}/>}
        purchase={signedIn && deal.kind==="pipeline" && <PurchaseReview power={power} key={deal.deal_id} deal={deal} pnl={pnl}/>}
        market={<MarketEvidence deal={deal} site={universeSite} inspection={washInspection} expanded />}
        economics={<>{signedIn && deal.kind !== "pipeline" && deal.charging && <MeritCard deal={deal}/>}<Economics pnl={pnl} deal={deal} site={universeSite} signedIn={signedIn} /></>}
        overview={
          <>
            {acquisitionLinks}
            <RecordBrief power={power} target={{ kind: "deal", id: deal.deal_id }} pnl={pnl} deal={deal} site={universeSite} signedIn={signedIn}
              snapshot={figuresReady ? <SiteSnapshot site={universeSite} deal={deal} signedIn={signedIn} tiles={pnl.tiles} pending={figuresPending} /> : <FigureSkeleton />} />
            {figuresReady ? <KeyStrip power={power} deal={deal} hasPin={hasPin} peers={peers || []} universeSite={universeSite} signedIn={signedIn} tiles={pnl.tiles} pending={figuresPending} /> : null}
            <SitePhotos layout="frame" card={overviewPhotos} siteKey={deal.deal_id} />
            <details className="disclosure record-disclosure">
              <summary className="disclosure">Property, contacts and sources</summary>
              <CardLinks
                listing={cue.url}
                folder={folderHref(deal.folder_url)}
                packageHref={packageHref}
                map={mapHref(lat, lng)}
                street={overviewPhotos.frontageUrl}
                hideEmptyStreet={photos.status === "Deferred"}
                signedIn={signedIn}
                listingTitle={deal.listing_removed ? "May be removed" : undefined}
              />
              {related}
              <div className="record-ids">
                <p>{deal.deal_id}{deal.universe_id ? ` · ${deal.universe_id}` : ""}</p>
              </div>
              <AreaChip record={deal} />
              <ChipRow chips={recordChips} testId="section-chips" />
              <QuickLubeFacts site={universeSite} deal={deal} />
              {deal.checked_live && <p className="note">{checkedPhrase(deal.checked_live)}</p>}
              <h3>Broker and property record</h3>
              <div className="kv">
                <span>Broker</span>
                <div>
                  {shownBroker(deal) ? <button className="text-link" type="button" data-testid="broker-link" onClick={() => onOpenParty?.(shownBroker(deal))}>{shownBroker(deal)}</button> : <span title="Not on file">—</span>}
                  {deal.last_broker_contact ? ` · Last contact ${contactDate(deal.last_broker_contact)}` : ""}
                </div>
                <span>Firm</span>
                <div>{shownFirm(deal) ? <button className="text-link" type="button" data-testid="firm-link" onClick={() => onOpenParty?.(shownFirm(deal))}>{shownFirm(deal)}</button> : <span title="Not on file">—</span>}</div>
                <span>Lead source</span><div>{leadSourceLine({ origin: deal.source_kind === "off-market" ? "off-market" : "universe", research_sources: "", verification: "" } as SiteProps, deal)}</div>
                <span>Parcel</span><div>{deal.parcel_match === "none" ? "No parcel found" : deal.parcel_match === "pin location" ? "Matched by pin location" : deal.parcel_match === "parcel number" ? "Matched by parcel number" : "Not matched"}</div>
                <span>Depot</span><div title={depotMiles == null && hasPin ? "Not on file" : undefined}>{depotMiles == null ? (hasPin ? "—" : "No pin yet") : `${depotMiles.toFixed(1)} mi`}</div>
                <span>Listing</span>
                <div>
                  {deal.listing_url ? (
                    <a href={deal.listing_url} target="_blank" rel="noopener noreferrer">{listingCue(deal).label}</a>
                  ) : (
                    cue.label
                  )}
                </div>
              </div>
              {deal.universe_id ? (
                <div data-testid="universe-preview">
                  <h3>Universe site</h3>
                  <p>
                    <button className="text-link" type="button" onClick={onOpenSite}>{universeName || deal.universe_id}</button>
                    {` · ${deal.universe_id}`}
                  </p>
                  <p>{universeTrafficLine(universeSite) || "—"}</p>
                </div>
              ) : hasPin ? (
                <p className="note" data-testid="universe-gap">This listing has a location and is not linked to a universe site yet.</p>
              ) : null}
            </details>
          </>
        }
        numbers={
          <>
            {signedIn && deal.kind === "pipeline" && <SpaceOptions key={deal.deal_id} site={deal.deal_id} workingMix={deal.charging?.workingLayout?.mixId} recordedStalls={deal.charging?.workingLayout?.stalls ?? deal.opportunityReview?.workingLayout?.stalls ?? deal.charging?.selectedStalls ?? null} photos={photos} onOverlay={onLayoutOverlay} />}
            <details className="disclosure record-disclosure record-imagery"><summary className="disclosure">View imagery</summary><SitePhotos card={photos} siteKey={deal.deal_id} aerialUrl={aerial?.url || ""} /></details>
            {signedIn && <SpaceSummary count={spaceCount} slots={spaceSlots} sqft={spaceSqft} note={spaceNote} onMark={onMarkSpace} />}
            {signedIn && savedLots}
            {figuresReady ? <KeyStrip power={power} deal={deal} hasPin={hasPin} peers={peers || []} universeSite={universeSite} signedIn={signedIn} tiles={pnl.tiles} pending={figuresPending} /> : null}
            <ChipRow chips={diligence} testId="diligence-strip" titled />
            <details className="disclosure record-disclosure"><summary className="disclosure">Parcel and source readings</summary>
              <div className="kv">
                <span data-evidence="asking">Asking price</span>
                <div>
                  {signedIn ? askingView(deal).text : "—"}
                </div>
                <span data-evidence="per-acre">Per acre</span>
                <div>{signedIn && deal.price_per_acre != null ? fullMoney(deal.price_per_acre) : "—"}</div>
                <span data-evidence="open-land">Open land</span>
                <div title={isOpenLandBlank(spareLandSqft(deal.open_land_sqft, universeSite?.spare_ac_own, deal.open_land_basis).value) ? "Not on file" : undefined}>{(() => { const spare = spareLandSqft(deal.open_land_sqft, universeSite?.spare_ac_own, deal.open_land_basis); return spare.note ? `${spare.value} · ${spare.note}` : spare.value; })()}</div>
                <span data-evidence="power">Power</span>
                <div><CapacityFacts facts={factsForDeal(deal)} /></div>
                {signedIn && !cash.hidden ? <span data-evidence="revenue">Revenue</span> : null}
                {signedIn && !cash.hidden ? (figuresPending ? <div data-testid="summary-revenue" aria-busy="true"><span className="skeleton figure-line" data-testid="figure-loading" /><span className="sr">Loading figures</span></div> : <div data-testid="summary-revenue" title={(pnl.tiles?.revenue || revenue).title}>{pnl.tiles ? [pnl.tiles.revenue.text, pnl.tiles.revenue.note].filter(Boolean).join(" · ") : [revenue.text, deal.revenue_basis].filter(Boolean).join(" · ")}</div>) : null}
                {signedIn && !cash.hidden ? <span data-evidence="cash-flow">Cash flow</span> : null}
                {signedIn && !cash.hidden ? (figuresPending ? <div data-testid="summary-cash" aria-busy="true"><span className="skeleton figure-line" data-testid="figure-loading" /><span className="sr">Loading figures</span></div> : <div data-testid="summary-cash" title={pnl.tiles?.cash.title || (cash.value === "—" ? "Not on file" : cash.value)}>{pnl.tiles ? [pnl.tiles.cash.text, pnl.tiles.cash.note].filter(Boolean).join(" · ") : [cash.value || "—", cash.note, basisBadge(deal.earnings_basis) || basisBadge(cash.basis)].filter(Boolean).join(" · ")}</div>) : null}
              </div>
            </details>
          </>
        }
        activity={<>{signedIn && deal.opportunityReview && <WorkbookActivity id={deal.deal_id}/>}<Timeline recordId={deal.deal_id} relatedId={deal.universe_id || ""} ndaId={deal.nda_id || ""} onOpenNda={onOpenNda} /></>}
        workflow={<section className="decision-block record-workflow" data-testid="decision-block">
          <h3>Deal actions</h3>
          {nextCard}
          <section aria-label="What has been verified?">
            <h3>What has been verified?</h3>
            {diligence.length ? <ul className="verified-list">{diligence.map((chip) => <li key={chip.family + chip.code}><ChipRow chips={[chip]} testId="diligence-home" titled /></li>)}</ul> : <EmptyValue hint="Record a check on this tab" />}
          </section>
          <div className="card-chips">
            <NdaChip deal={deal} signedIn={signedIn} showMissing onOpen={onOpenNda} />
            {onOpenNda && deal.nda_id && cardNdaLabel(deal, Boolean(signedIn)) ? (
              <NdaCardLine ndaId={deal.nda_id} mirror={deal} onOpen={onOpenNda} />
            ) : null}
          </div>
        </section>}
        discussion={extras}
      />
      <CardFooter onOpenReview={onOpenReview} onCompare={onCompare ? () => onCompare(!compared) : undefined} compared={compared} />
    </RecordDrawer>
  );
}

export function UnscreenedDetail({
  row,
  signedIn = false,
  lat,
  lng,
  onClose,
  sheet,
}: {
  row: UnscreenedProps;
  signedIn?: boolean;
  lat?: number | null;
  lng?: number | null;
  onClose?: () => void;
  sheet?: SheetControl;
}) {
  return (
    <RecordDrawer key={row.listing_id} id={row.listing_id} name={row.name} address={row.address} context={row.kind} navigation={false}
      signedIn={signedIn} sheet={sheet} onClose={onClose}
      status={<div className="card-chips">
        <span className="badge quiet">Listed, not yet screened</span>
        {row.approximate && <span className="badge quiet">Approximate location</span>}
        {!row.pinned && <span className="badge quiet">Address withheld</span>}
      </div>}>
      <RecordBrief listing={row} signedIn={signedIn} />
      <details className="disclosure record-disclosure">
        <summary className="disclosure">Listing details</summary>
        <p className="note">{row.listing_id}</p>
        {mapsLinks(lat, lng)}
        <h3>Listing</h3>
        <div className="kv">
          <span>Type</span><div>{row.kind}</div>
          <span data-evidence="asking">Asking price</span>
          <div>
            {row.asking_price_display || "Not published"}
            {row.asking_price_source ? ` · ${row.asking_price_source}` : ""}
          </div>
          <span>Acres</span><div>{row.acres_text || (row.acres != null ? `${row.acres} ac` : "—")}</div>
          <span>Listing</span>
          <div>
            {row.listing_url ? (
              <a href={row.listing_url} target="_blank" rel="noopener noreferrer">View listing</a>
            ) : (
              "No listing link on file"
            )}
          </div>
        </div>
      </details>
    </RecordDrawer>
  );
}
