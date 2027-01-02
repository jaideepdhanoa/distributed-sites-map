"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import MapPanelGrip from "../MapPanelGrip";
import { useSearchParams } from "next/navigation";
import type { Map } from "maplibre-gl";
import { ChevronLeft, Pencil, MessageSquare, Minus, Plus } from "lucide-react";
import { canWrite, useActionStatus } from "@/components/actions/panel";
import CommentThread from "@/components/comments/CommentThread";
import {
  kinds,
  options,
  outlineDimensions,
  fitRange,
  usableOutline,
  type Option,
  type Aerial,
  type Assessment,
  type Point,
} from "@/lib/spaces/options";
import { remainingBasis, screenLedger, higherUpgradeCase } from "@/lib/charging/screenLedger";
import { amounts } from "@/lib/charging/model";
import { costRange, counted, pipelineCost, screenBasis } from "@/lib/charging/pipelineCost";
import { headlineLayout } from "@/lib/charging/headlineLayout";
import { defaultUtilityTrial, priceLayout, utilityLayouts } from "@/lib/charging/utility";
import { WorkingAcquisitionLayout } from "../WorkingAcquisitionLayout";
import { ChargingLink } from "../ChargingLink";
import { rememberSearch } from "@/lib/navSearch";
import { navigateSpaces } from "@/lib/spaces/navigation";
import { reviewLabel, reviewLink, reviewReturn } from "@/lib/reviewNavigation";
import { outlineId } from "@/lib/spaces/outlineAnchor";
import { reviewBody } from "@/lib/spaces/optionReview";
import { MissingSpaceSite } from "./MissingSpaceSite";
import { clearPreview, resolvePreview, selectPreview } from "@/lib/spaces/mapView";
import { mapDetail, mapDrawingRevision, type MapSpaceSite, type SpaceCatalog } from "@/lib/spaces/mapCatalog";
import OptionReview, { useOptionReviews, useSaveReview } from "./OptionReview";
import { checkSpaceFit, fitChecks, type FitCheck } from "@/lib/spaces/fitCheck";
import MapSpaceFit from "./MapSpaceFit";
import { TrialDetails } from "./LayoutStudy";
import { layoutStudy } from "@/lib/spaces/layoutStudy";
import styles from "./MapLayouts.module.css";
import { LayoutComparison, LayoutFacts, LayoutPicker, LayoutStrip, mapLayouts } from "./MapLayouts";
import { DrawingLabels } from "./LayoutGuide";
import { namedSketch, type GuideMode } from "@/lib/spaces/layoutAnnotations";
import { MapEvidence } from "./VisitAnalysis";
import type { VisitAnalysis as Analysis } from "@/lib/spaces/visitAnalysis";
import OptionAerial from "./OptionAerial";
import { bestRow, sketchCase, sketchRow, type Angle } from "@/lib/spaces/parcelLayout";
import { areaCounts, assessedParcel, layoutRights, rightsSummary } from "@/lib/spaces/assessedMix";
import OutlineTools from "./OutlineTools";
import ParcelInventory from "./ParcelInventory";
import PhotoFitChecks from "./PhotoFitChecks";
import {BrowserReviewLink} from "./BrowserReviewLink";
import SpaceGeography from "./SpaceGeography";
import SpaceMapKey from "./SpaceMapKey";
import { filedApproach } from "@/lib/spaces/layoutAnnotations";
import AreaLayoutDetails from "./AreaLayoutDetails";
import CombinationBuilder from "./CombinationBuilder";
import { useCombinationLink } from "./useCombinationLink";
import { buildCombinationCatalog, combinationChoices, combinationIds, resolveCombination } from "@/lib/spaces/areaCombination";
import { workingEconomicsHref } from "@/lib/charging/evidence";
import { currentAreaEvidence } from "@/lib/spaces/groundEvidence";

const cohorts = { active: "Open sites for layout review", "off-market": "Off market", dropped: "Dropped" } as const;
const markets = { PHX: "Phoenix", LAS: "Las Vegas", MIA: "Miami", SNA: "Orange County" } as Record<
  string,
  string
>;
const catalogUrl = "/api/data/space-options?view=map";
async function readCatalog(signal?: AbortSignal): Promise<SpaceCatalog> {
  const response = await fetch(catalogUrl, { cache: "no-store", signal });
  if (!response.ok) throw Error("The analyzed spaces could not be loaded.");
  const catalog = await response.json();
  if (!Array.isArray(catalog.sites)) throw Error("The space inventory is unavailable.");
  return catalog;
}
function candidates(site: MapSpaceSite) {
  return site.zones.filter((zone) => zone.kind !== "clear");
}
export default function MainMapSpaces({
  map,
  failed,
  enabled,
  blocked,
  market,
  selectedSite,
  previewSite,
  charging,
  mapSiteIds,
  onDraw,
  onDrawAt,
}: {
  map: Map | null;
  failed: boolean;
  enabled: boolean;
  blocked: boolean;
  market: string;
  selectedSite?: string;
  previewSite?: string;
  charging?:import("@/lib/charging/summary").ChargingSummary;
  mapSiteIds: ReadonlySet<string>;
  onDraw?: () => void;
  onDrawAt?: (site: string, center: Point) => void;
}) {
  const estimate=charging?.preliminary;
  const params = useSearchParams();
  const back = reviewReturn(params.get("returnTo"), ["/space-review", "/selection-review", "/charging", "/site-review", "/"], "");
  const open = params.get("spaces") === "1";
  const id = params.get("spaceSite") || "",
    area = params.get("spaceArea") || "";
  const [catalog, setCatalog] = useState<SpaceCatalog | null>(null);
  const [loadError, setLoadError] = useState("");
  const [attempt, retry] = useState(0);
  const [fitCheck,setFitCheck] = useState<FitCheck|"">("");
  const [cohort, setCohort] = useState<MapSpaceSite["cohort"]>("active");
  const [search, setSearch] = useState("");
  const [region, setRegion] = useState("");
  const [analysis,setAnalysis]=useState<{site:string;data:Analysis}>();
  const [assessment, setAssessment] = useState<Assessment>();
  const image = assessment?.image;
  const [overlays, setOverlays] = useState(true);
  const detailMode=params.get("spaceMode");
  const mode:GuideMode=detailMode==="annotated" || detailMode==="engineering" ? detailMode : "clean";
  function changeView(edit:(params:URLSearchParams)=>void) {
    const url=new URL(window.location.href);
    edit(url.searchParams);
    window.history.replaceState(null,"",url);
    rememberSearch(url.pathname+url.search);
  }
  const setMode=(value:GuideMode)=>changeView(p=>value==="clean" ? p.delete("spaceMode") : p.set("spaceMode",value));
  const [guide, setGuide] = useState(true);
  const [imageError, setImageError] = useState("");
  const [compactInspector, setCompactInspector] = useState(false);
  const inspector = useRef<HTMLElement>(null);
  useEffect(() => { setCompactInspector(false); inspector.current?.scrollTo(0, 0); }, [open, id, area]);
  const [sourceView, setSourceView] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [draft, setDraft] = useState<Point[] | null>(null);
  const [corner, setCorner] = useState(0);
  const [thread, setThread] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [discard, setDiscard] = useState<(() => void) | null>(null);
  const locked = useRef(false);
  const status = useActionStatus();
  const save = useSaveReview(id);
  const history = useOptionReviews(open && id ? id : "");
  const site = open ? catalog?.sites.find((s) => s.id === id) : undefined;
  const drawingRevision = site && mapDrawingRevision(site);
  const zones = useMemo(() => (site ? candidates(site) : []), [site]);
  const linked = site?.zones.find(z => outlineId(z) === area);
  const requested = params.get("spaceLayout") as Option | null;
  const filter = !site?.studyOnly && requested && Object.hasOwn(options,requested) ? requested : "all";
  const choices = zones.filter(z => filter === "all" || kinds[z.kind].option === filter);
  const inspected = linked && (linked.kind === "clear" || choices.includes(linked)) ? linked : undefined;
  const active = inspected || (!area && filter !== "all" ? choices[0] : undefined);
  const layout: Option = (active && kinds[active.kind].option) || (filter === "all" ? "retain" : filter);
  const [study,setStudy] = useState("default");
  const [edge,setEdge] = useState(0);
  const [angle,setAngle] = useState<Angle>(90);
  const assessed = useMemo(() => site && !site.studyOnly && assessment?.image?.id===site.frame.id && catalog?.reviewsAvailable
    ? assessedParcel(site.zones,site.frame,assessment) : {cases:[], groups:[]},[site,assessment,catalog?.reviewsAvailable]);
  const cases = assessed.cases;
  const [localMix,setLocalMix]=useState<{site:string;from:string;name:string;omitted:string[]}|null>(null);
  const query=params.toString();
  const builder = useCombinationLink(id, query);
  const combining = !site?.studyOnly && builder.ids !== null;
  // Render a checkbox immediately while the router commits the shareable URL.
  const pending=localMix?.site===id && localMix.from===query ? localMix : null;
  useEffect(()=>{setLocalMix(prev=>prev && (prev.site!==id || prev.from!==query) ? null : prev);},[id,query]);
  const legacyStudy=!pending && params.get("mix")?.startsWith("study:");
  const namedCase=legacyStudy ? null : pending?.name??params.get("mix");
  const exclusions=useMemo(()=>pending?.omitted??params.getAll("omit"),[pending,params]);
  const writeMix=(name:string, omitted:string[])=>{
    setLocalMix({site:id,from:query,name,omitted});
    const url=new URL(window.location.href);
    clearPreview(url.searchParams);
    if (drawingRevision) url.searchParams.set("spaceRevision",drawingRevision);
    url.searchParams.set("mix",name);
    url.searchParams.delete("omit");
    for(const label of omitted) url.searchParams.append("omit",label);
    window.history.replaceState(null,"",url);
    rememberSearch(url.pathname + url.search);
  };
  const headline = charging?.fitReview ? undefined : headlineLayout(estimate, charging?.utility?.key,charging?.decisionFootprint);
  const recommended = headline?.mixId;
  const working = charging?.workingLayout;
  const preferred = working?.mixId ?? recommended ?? (charging?.selected && !charging.stale ? charging.selectedMix : undefined);
  const namedIndex=cases.findIndex(c=>c.mixId===namedCase || c.name===namedCase);
  const preferredIndex = cases.findIndex(c => c.mixId === preferred || c.name === preferred);
  const defaultIndex = namedCase ? namedIndex : Math.max(0, preferredIndex);
  const caseIndex = study === "default" ? defaultIndex : Number(study);
  const contextCase = (combining || filter === "all" || inspected) && Number.isInteger(caseIndex) ? cases[caseIndex] : undefined;
  const selectedCase = !area && !combining ? contextCase : undefined;
  const parts=contextCase ? areaCounts(contextCase.rows) : [];
  const attached=!!contextCase && (contextCase.mixId===namedCase || contextCase.name===namedCase);
  const omitted=attached ? parts.filter(p=>exclusions.includes(p.area)).map(p=>p.area) : [];
  const filtered=useMemo(()=>contextCase && ({...contextCase,
    rows:contextCase.rows.filter(r=>!(attached && exclusions.includes(r.area))),
    approach:attached && exclusions.length>0 ? undefined : contextCase.approach
  }),[contextCase,attached,exclusions]);
  const combinationCatalog = useMemo(() => combining && site && assessment?.image?.id === site.frame.id && catalog?.reviewsAvailable
    ? buildCombinationCatalog(site.zones, site.frame, assessment, cases, assessed.groups) : undefined,
    [combining, site, assessment, catalog?.reviewsAvailable, cases, assessed.groups]);
  const missingStart = Boolean(combinationCatalog && namedCase && namedIndex < 0);
  const personal = useMemo(() => combinationCatalog && !missingStart && builder.ids ? resolveCombination(combinationCatalog, builder.ids, contextCase) : undefined,
    [combinationCatalog, builder.ids, contextCase, missingStart]);
  const offers = useMemo(() => combinationCatalog && !missingStart && builder.ids ? combinationChoices(combinationCatalog, builder.ids, contextCase) : [],
    [combinationCatalog, builder.ids, contextCase, missingStart]);
  const drawnLayout = combining ? personal?.layout : filtered;
  const rights = drawnLayout?.rows.length && site ? layoutRights(drawnLayout.rows,site.zones) : null;
  const matchingCase=omitted.length && filtered ? cases.find(c=>JSON.stringify(c.rows)===JSON.stringify(filtered.rows)) : undefined;
  const canTestRow = active && !active.fitHold && active.kind !== "bay" && active.kind !== "clear";
  const rowTrial = !combining && study === "row" && canTestRow;
  const sketch = useMemo(() => {
    if (draft || !site) return null;
    if (combining) return personal?.valid ? namedSketch(personal.sketch,personal.layout?.rows) : null;
    if (filtered) return namedSketch(sketchCase(filtered,site.zones,site.frame),filtered.rows);
    if (rowTrial && active) {
      const row=sketchRow(active,site.frame,edge,angle,100,site.zones.filter(z=>z.kind==="clear").map(z=>z.points));
      return namedSketch(row,[{area:active.label,angle,count:row?.stalls.length ?? 0}]);
    }
    return null;
  },[active,angle,draft,edge,rowTrial,filtered,site,combining,personal]);
  const siteCost = pipelineCost(charging);
  const utilityLayoutsForSite = useMemo(() => charging?.grid ? utilityLayouts(estimate) : [], [charging, estimate]);
  const costCase=combining ? personal?.matchedCase : matchingCase || selectedCase;
  const savedRevision=!!working?.layoutRevision && working.layoutRevision===drawingRevision;
  const showingWorking = Boolean(savedRevision && working?.drawingAvailable && selectedCase?.mixId === working.mixId && selectedCase.rows.reduce((n, row) => n + row.count, 0) === working.stalls && !omitted.length);
  const priceMatches=costCase && estimate && "layouts" in estimate ? estimate.layouts.filter(l =>
    combining ? !!l.mixId && l.mixId === costCase.mixId && l.stalls === personal?.stalls && l.ledger.terms === charging?.term
      && l.groundFit?.status !== "hold" && (l.groundFit == null || l.groundFit.high >= l.stalls)
      : l.mixId ? l.mixId===costCase.mixId : l.condition===costCase.name+". "+costCase.condition && l.stalls===costCase.rows.reduce((n,r)=>n+r.count,0)) : [];
  const price = !combining || priceMatches.length === 1 ? priceMatches[0] : undefined;
  const subset=!combining && price && !matchingCase && omitted.length ? remainingBasis(price.ledger,omitted,estimate && "layouts" in estimate ? estimate.layouts.map(l=>l.ledger):[]) : undefined;
  const base=subset && screenLedger(subset).perCharge, high=subset && higherUpgradeCase(subset).perCharge;
  const fullLayout = price && estimate && "layouts" in estimate && (combining || !omitted.length || matchingCase)
    ? utilityLayoutsForSite[estimate.layouts.indexOf(price)] : undefined;
  const utilityPrice = fullLayout && charging?.grid ? priceLayout(fullLayout, charging.grid, defaultUtilityTrial) : undefined;
  const studyLedger=working?.status==="needs-review" || charging?.parcelGap || charging?.stale ||
    (!showingWorking && (price?.groundFit?.status==="hold" || (charging?.fitReview && siteCost.amount==null)))
    ? undefined : showingWorking ? working?.ledger : price?.ledger;
  const studyHigh=showingWorking ? working?.higherUtility : utilityPrice?.high;
  const mapLedger=studyLedger && !showingWorking && utilityPrice
    ? {...studyLedger,inputs:{...studyLedger.inputs,upgrade:utilityPrice.central}} : studyLedger;
  const range = utilityPrice ? amounts(utilityPrice.priceCentral, 2) + "–" + amounts(utilityPrice.priceHigh, 2)
    : subset ? base!=null && high!=null ? amounts(base,2)+"–"+amounts(high,2) : null : price ? costRange(price) : null;
  const sharedMatch = savedRevision && personal?.matchedCase && working?.drawingAvailable && working.mixId === personal.matchedCase.mixId && working.stalls === personal.stalls;
  const comboCost = sharedMatch
    ? working.status === "priced" && working.baseCost != null ? {
        value: amounts(working.baseCost, 2) + (working.higherCost == null ? "" : "–" + amounts(working.higherCost, 2)),
        name: working.higherCost == null ? "shared acquisition case at base utility" : working.higherEstimated ? "shared acquisition case at base utility and the +50% higher utility estimate" : "shared acquisition case at base and higher utility", href: workingEconomicsHref(id, working.mixId, "/?" + query, working.layoutRevision) } : undefined
    : personal?.matchedCase && price && price.base.perCharge != null && price.downside.perCharge != null && range ? {
      value: range, name: personal.matchedCase.name + (utilityPrice ? " · central and higher utility" : " · base and downside"),
      href: "/charging?" + new URLSearchParams({ site: id, view: "explain", basis: fullLayout ? "utility" : "screen",
        layout: fullLayout?.mix || fullLayout?.condition || personal.matchedCase.mixId || personal.matchedCase.name, returnTo: "/?" + query }) } : undefined;
  const requestedTrial = Boolean(area && params.get("rowTrial") === "1");
  const prior = history.reviews.find(
    (x) =>
      x.review?.option === layout &&
      x.review.area === active?.label &&
      x.review.disposition !== "Adjust outline",
  );
  const [reviewOpen, setReviewOpen] = useState(false);
  // Field studies and geometry tests are local views. A saved mix remains the
  // starting point for edits, and explicit links always open on their own rows.
  const whole=!!site && filter==="all" && !area && !draft && !combining && !rowTrial;
  const ready=site && assessment?.revision===site.revision && image?.id===site.frame.id && catalog?.reviewsAvailable;
  const review=ready && analysis && analysis.site===id && analysis.data.revision===site.revision &&
    analysis.data.frameId===image?.id ? analysis.data : undefined;
  const uncertain=site?.browserReview?.status==="identity-uncertain" || site?.browserReview?.status==="needs-location";
  const trials=useMemo(()=>whole && ready && site && !site.inspectionPaused && !uncertain && assessment &&
    selectedCase && !omitted.length && sketch ? layoutStudy({
      site,assessment,cases,selected:selectedCase,groups:assessed.groups,ledger:studyLedger,
      workingCondition:showingWorking ? working?.condition : undefined,
      baseUtility:showingWorking ? working?.baseUtility : utilityPrice?.central,higherUtility:studyHigh
    }) : [],[whole,ready,site,uncertain,assessment,selectedCase,omitted.length,sketch,cases,assessed.groups,studyLedger,
      showingWorking,working,utilityPrice?.central,studyHigh]);
  const hold=!!(site?.inspectionPaused || uncertain || charging?.parcelGap ||
    (working && !savedRevision));
  const layouts=useMemo(()=>whole && site && image && ready && (cases.length || review?.cases.length)
    ? mapLayouts(site,image,cases,review,trials,working,hold) : [],
    [whole,site,image,ready,cases,review,trials,working,hold]);
  const allBlocked=!!site?.studyOnly && layouts.length>0 && layouts.every(c=>c.item?.route?.status==="conflict");
  const [checksFor,setChecksFor]=useState("");
  const [focus,setFocus]=useState<{key:string;pin?:number;area?:string}>();
  const scope=JSON.stringify([id,drawingRevision,query]);
  const native=layouts.find(l=>l.key===String(caseIndex));
  const first=layouts.find(l=>l.key===(review?.fieldTest?.first.id ?? review?.initial) &&
    l.item?.zones && l.item.route && l.item.route.status!=="conflict");
  const hasPreview=whole && !pending && (params.has("spacePreview") || !!legacyStudy);
  const requestedView=hasPreview && drawingRevision && !exclusions.length ? resolvePreview(params,layouts,drawingRevision) : undefined;
  const invalidView=!!(ready && whole && ((hasPreview && !requestedView) || (site?.studyOnly &&
    (namedCase || params.has("combine"))) || (namedCase && (namedIndex<0 ||
    (!pending && params.has("spaceRevision") && params.get("spaceRevision")!==drawingRevision)))));
  const initial=site?.studyOnly ? first ?? layouts.find(l=>l.item?.zones && l.key===review?.initial) ?? layouts.find(l=>l.item?.zones) :
    !namedCase && !exclusions.length && !site?.inspectionPaused && !uncertain ? first : undefined;
  const current=omitted.length || invalidView ? undefined : hasPreview ? requestedView : initial ?? native;
  const previewing=!!(invalidView || hasPreview || site?.studyOnly || (current && (current.item?.zones || current.trial || current.key==="none")));
  const selectedKey=current?.key ?? (!invalidView && contextCase ? String(caseIndex) : "missing");
  const focusKey=scope+":"+selectedKey;
  const focused=focus?.key===focusKey ? focus : undefined;
  const checksOpen=checksFor===focusKey;
  const displayedSite=current?.site ?? site;
  const displayedImage=current?.frame ?? image;
  const displayedSketch=current ? current.sketch : previewing ? null : sketch;
  const displayedZones=previewing && displayedSite ? displayedSite.zones : undefined;
  const route=current?.item?.route;
  const conflict=route?.status==="conflict";
  const evidence=current?.item && !current.item.zones ? {...current.item,
    ledger:!hold && !conflict && current.item.ledger && mapLedger?.terms===current.item.ledger.terms &&
      mapLedger?.mixId===current.item.id && mapLedger?.inputs.stalls===displayedSketch?.stalls.length ? mapLedger : undefined,
    high:studyHigh ?? undefined} : current?.item;
  const inSource=Boolean(displayedSite && (sourceView || !displayedSite.frame.bounds || failed || !map));
  const showStrip=layouts.some(c=>c.key!=="none") && (!omitted.length || invalidView);
  const chooseLayout=(key:string)=>{
    setOverlays(true); setZoom(1); setFocus(undefined); setStudy("default");
    const candidate=cases[Number(key)];
    setChecksFor("");
    if (candidate) writeMix(candidate.mixId ?? candidate.name,[]);
    else {
      const choice=layouts.find(c=>c.key===key);
      if (!choice || !site || !drawingRevision) return;
      changeView(p=>{
        if (invalidView || site.studyOnly) {
          p.delete("mix"); p.delete("combine"); p.delete("part");
        }
        selectPreview(p,choice,drawingRevision);
      });
    }
    inspector.current?.scrollTo(0,0);
  };
  const onChecks=(open:boolean)=>{
    setChecksFor(open ? focusKey : "");
    setFocus(undefined);
    if (open) { setOverlays(true); setGuide(true); }
  };
  const onPin=(pin:number)=>{
    setChecksFor(focusKey);
    setCompactInspector(false);setOverlays(true);setGuide(true);
    setFocus({key:focusKey,pin:focused?.pin===pin ? undefined : pin});
    requestAnimationFrame(()=>inspector.current?.querySelector('[data-route-check="'+pin+'"]')?.scrollIntoView({block:"nearest"}));
  };
  const approachProps={route,parcel:current?.parcel,pin:focused?.pin ?? (checksOpen ? -1 : undefined),onPin};
  const layoutControls={choices:layouts,value:selectedKey,choose:chooseLayout};
  const compact=!!(current && !previewing && (review || showingWorking));
  const sharedPrice=showingWorking && working?.status==="priced" && !conflict && !hold;
  const workingCost=site && working && sharedPrice ? <ChargingLink site={site.id} basis="working"
    workingMix={working.mixId} workingRevision={working.layoutRevision} returnTo={"/?" + query}>{amounts(working.baseCost,2)}</ChargingLink> : null;
  const assumptions=site && showingWorking && working && !conflict && !hold ? <ChargingLink site={site.id} basis="working"
    workingMix={working.mixId} workingRevision={working.layoutRevision} returnTo={"/?" + query}>See shared cost assumptions</ChargingLink> : null;
  const dirty = Boolean(draft && JSON.stringify(draft) !== JSON.stringify(active?.points));
  const discussionRequested = params.get("discussion") === "1";
  useEffect(() => {
    if (!enabled && !open) return;
    const controller = new AbortController();
    let version = 0;
    const refresh = () => {
      const request = ++version;
      void readCatalog(AbortSignal.any([controller.signal,AbortSignal.timeout(45000)]))
        .then((data) => {
          if (request === version && !controller.signal.aborted) {
            setCatalog(data);
            setLoadError("");
          }
        })
        .catch(() => {
          if (request === version && !controller.signal.aborted)
            setLoadError("The analyzed spaces could not be loaded.");
        });
    };
    refresh();
    window.addEventListener("focus", refresh);
    window.addEventListener("space-outline-saved", refresh);
    return () => {
      controller.abort();
      window.removeEventListener("focus", refresh);
      window.removeEventListener("space-outline-saved", refresh);
    };
  }, [enabled, open, attempt]);
  const frame = site?.frame.id;
  useEffect(() => {
    setAnalysis(undefined);
    setAssessment(undefined);
    setImageError("");
    setZoom(1);
    setSourceView(false);
    if (!id || !frame || !open) return;
    const controller = new AbortController();
    fetch("/api/data/space-options?" + new URLSearchParams({ site: id }), {
      signal: AbortSignal.any([controller.signal,AbortSignal.timeout(25000)]),
      cache: "no-store",
    })
      .then(async (r) => {
        if (!r.ok) throw Error();
        const doc=await r.json();
        const detail=site && mapDetail(site,doc.assessment?.row,doc.visitAnalysis);
        if (!detail) throw Error();
        if (!controller.signal.aborted) {
          setAssessment(detail.row);
          if(detail.analysis) setAnalysis({site:id,data:detail.analysis});
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setImageError("The source image could not be loaded.");
      });
    return () => controller.abort();
  }, [id, frame, open, attempt, site]);
  useEffect(() => {
    setStudy(requestedTrial ? "row" : "default"); setEdge(0); setAngle(90);
    setDraft(null);
    setCorner(0);
    setReviewOpen(false);
    setOverlays(true);
    setThread(discussionRequested);
    setMessage("");
    setDiscard(null);
  }, [id, area, open, filter, discussionRequested, requestedTrial]);
  useEffect(() => {
    if (!dirty) return;
    const leave = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", leave);
    return () => window.removeEventListener("beforeunload", leave);
  }, [dirty]);
  const fromMap = params.get("spaceScope") === "map";
  const track=params.get("track") || "charging";
  const scoped = useMemo(
    () =>
      (catalog?.sites || []).filter(
        (s) => fromMap ? mapSiteIds.has(s.id) : s.cohort === (site?.cohort || cohort) && (s.cohort!=="active" || (s.pipelineTrack??"charging")===track) && (!region || s.market === region),
      ),
    [catalog, cohort, region, site, fromMap, mapSiteIds,track],
  );
  const needle=search.trim().toLowerCase();
  const list=useMemo(()=>scoped.flatMap(s=>{
    const matchesSite=[s.name,s.id,markets[s.market]].join(" ").toLowerCase().includes(needle);
    if (s.studyOnly) return matchesSite && !fitCheck ? [s] : [];
    const zones=candidates(s).filter(z=>(matchesSite || z.label.toLowerCase().includes(needle))
      && (!fitCheck || checkSpaceFit(z,s.frame).check===fitCheck));
    if(!zones.length) return [];
    return [zones.length===candidates(s).length ? s : {...s,zones}];
  }),[scoped,needle,fitCheck]);
  const footprintCount = list.reduce((total, record) => total + candidates(record).length, 0);
  const visible=useMemo(()=>{
    if(!open) return (catalog?.sites||[]).filter(s=>s.id!==previewSite && s.cohort==="active" && (s.pipelineTrack??"charging")===track && (!market||market==="all"||s.market===market));
    return site ? [...list.filter(s=>s.id!==site.id),site] : list;
  },[open,catalog,previewSite,market,site,list,track]);
  function leave(action: () => void) {
    if (locked.current) return;
    if (dirty) setDiscard(() => action);
    else action();
  }
  function pick(s: string, a?: string) {
    const match = !a && (needle || fitCheck) ? list.find((item) => item.id === s) : undefined;
    const first = match && candidates(match)[0];
    leave(() => navigateSpaces(true, s, a ?? (first && outlineId(first)), s === id && filter !== "all" ? filter : undefined));
  }
  function pickDisplayed(s:string,a?:string) {
    if (s===id && a && current?.item?.zones) {
      const zone=current.item.zones.find(z=>outlineId(z)===a);
      if (zone) {
        setCompactInspector(false);
        setFocus({key:focusKey,area:zone.label});
        requestAnimationFrame(()=>inspector.current?.querySelector('[data-testid="area-review"]')?.scrollIntoView({block:"nearest"}));
      }
      return;
    }
    pick(s,a);
  }
  function move(p: Point, i = corner) {
    setCorner(i);
    setDraft((old) => old?.map((v, j) => (j === i ? p : v)) || null);
  }
  async function commit() {
    if (!site || !active || !draft || !dirty || locked.current) return;
    if (!usableOutline(draft)) {
      setMessage("Move the corners so the outline has area and its edges do not cross.");
      return;
    }
    locked.current = true;
    setSaving(true);
    setMessage("");
    try {
      const latest = await readCatalog();
      const current = latest.sites.find((s) => s.id === site.id);
      const same = current?.zones.find((z) => outlineId(z) === outlineId(active));
      if (
        !latest.reviewsAvailable ||
        !same ||
        current?.frame.id !== site.frame.id ||
        JSON.stringify(same.points) !== JSON.stringify(startPoints.current)
      ) {
        setMessage("The saved outline or source changed. Cancel this edit and reopen the latest outline.");
        setCatalog(latest);
        return;
      }
      await save(
        reviewBody({
          disposition: "Adjust outline",
          option: kinds[active.kind].option!,
          area: active.label,
          revision: site.revision,
          frame: site.frame.id,
          points: draft,
          reason: "Updated the outline.",
        }),
      );
      const verified = await readCatalog();
      setCatalog(verified);
      const saved = verified.sites
        .find((s) => s.id === site.id)
        ?.zones.find((z) => outlineId(z) === outlineId(active));
      if (!saved?.edited || JSON.stringify(saved.points) !== JSON.stringify(draft))
        throw Error("The saved outline could not be confirmed. Reload to check the latest version.");
      setDraft(null);
      setMessage("Outline saved.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "The outline could not be saved.");
    } finally {
      locked.current = false;
      setSaving(false);
    }
  }
  const startPoints = useRef<Point[]>([]);
  const activePoint = draft?.[corner];
  const dims = outlineDimensions(active, image?.bounds, image);
  const original = assessment?.zones.find((z) => active && outlineId(z) === outlineId(active));
  const originalDims = outlineDimensions(original, image?.bounds, image);
  const predicted = originalDims && fitRange(...originalDims, Math.min(6, originalDims[1]), "stalls_90");
  const plotted =
    site?.zones
      .filter((z) => filter === "all" || z.kind === "clear" || kinds[z.kind].option === filter)
      .map((z) => (active && outlineId(z) === outlineId(active) && draft ? { ...z, points: draft } : z)) ||
    [];
  const inspectable = site?.zones.filter(z => z.kind === "clear" || filter === "all" || kinds[z.kind].option === filter) ?? [];
  const areaPicker = site && inspectable.length > 0 && (inspectable.length > 1 || !active) && <label>
    Space
    <select aria-label="Selected footprint" className="secondary" disabled={saving} value={active ? outlineId(active) : ""}
      onChange={event => pick(site.id, event.target.value)}>
      {!active && <option value="" disabled>Inspect an area</option>}
      {inspectable.map(z => <option key={outlineId(z)} value={outlineId(z)}>{z.label}</option>)}
    </select>
  </label>;
  const startIds = () => combinationIds(filtered);
  const openBuilder = () => {
    setStudy("default");
    setOverlays(true);
    builder.begin(startIds(), contextCase?.mixId);
    inspector.current?.scrollTo(0, 0);
  };
  const includedAreas=selectedCase && parts.map(p=><label key={p.area}><input className="check" type="checkbox" checked={!omitted.includes(p.area)}
    onChange={e=>writeMix(selectedCase.mixId ?? selectedCase.name,e.target.checked ? omitted.filter(x=>x!==p.area) : [...omitted,p.area])}/><span>{p.area}</span><b>{p.stalls}</b></label>);
  const builderEntry = site && !site.studyOnly && !draft && !combining && <button type="button" className="paper-btn" onClick={openBuilder}>Build a combination</button>;
  return (
    <>
      <SpaceGeography
        map={map}
        sites={visible}
        site={displayedSite}
        {...approachProps}
        active={active}
        draft={draft}
        image={displayedImage}
        workspace={open}
        sheet={compactInspector ? "compact" : checksOpen ? "checks" : "default"}
        muted={blocked || (!enabled && !open) || inSource}
        layout={filter}
        mode={mode} guide={guide && !draft} sketch={displayedSketch} whole={filter==="all" && !area && !draft && !rowTrial}
        overlays={!site || overlays}
        edit={Boolean(draft) && !saving}
        onPick={pickDisplayed}
        onPoint={move}
      />
      {open && (
        <div className="space-map-open" data-testid="map-spaces-workspace">
          <div className="space-map-header"><header className="space-map-bar">
            <button type="button" className="paper-btn" onClick={() => leave(() => back ? window.location.assign(back) : navigateSpaces(false))}>
              <ChevronLeft size={16} />
              {back ? reviewLabel(back) : "Main map"}
            </button>
            <h2>Spaces</h2>
            {site && (
              <button
                type="button"
                className="paper-btn"
                onClick={() =>
                  leave(() => {
                    setCohort(site.cohort);
                    navigateSpaces(true);
                  })
                }
              >
                Browse spaces
              </button>
            )}
          </header>
          {site && !site.studyOnly && !combining && (
            <div className="space-map-layouts space-tabs" role="group" aria-label="Operating layout">
              {(["all",...Object.keys(options)] as ("all"|Option)[]).map((key) => (
                <button
                  type="button"
                  className={key === filter ? "segmented on" : "segmented"}
                  aria-pressed={key === filter}
                  key={key}
                  disabled={saving}
                  onClick={() => {
                    if (key !== filter) leave(() => navigateSpaces(true, site.id, undefined, key === "all" ? undefined : key));
                  }}
                >
                  {key === "all" ? "All areas" : options[key]}
                </button>
              ))}
            </div>
          )}
          <div className="space-map-key-row">
            <SpaceMapKey hasApproach={!!filedApproach(displayedSketch).length} conflict={conflict}
              studyParcel={!!current?.parcel} mode={mode} onMode={setMode} site={Boolean(site)} source={inSource} overlays={!site || overlays}
              guide={guide} onGuide={site && !draft && overlays ? setGuide : undefined} />
            {site && !draft && (
              <button type="button" className="paper-btn" aria-pressed={overlays} onClick={() => setOverlays(value => !value)}>
                {overlays ? "Hide overlays" : "Show overlays"}
              </button>
            )}
          </div>
          </div>
          {inSource && (
            <div className="space-map-source">
              {displayedImage ? (
                <div
                  className="space-source-surface"
                  style={{ width: zoom * 100 + "%", height: zoom * 100 + "%" }}
                >
                  <OptionAerial
                    image={displayedImage}
                    {...approachProps}
                    zones={overlays ? displayedZones ?? plotted : []}
                    sketch={overlays ? displayedSketch : null}
                    focus={displayedSite?.zones}
                    mode={mode} guide={guide && overlays && !draft} labels={Boolean(active)} inspectClear
                    active={active?.label}
                    reviewed={(displayedSite?.zones ?? []).filter((z) => z.edited).map((z) => z.label)}
                    onSelect={
                      draft
                        ? undefined
                        : (_label, zone) => pickDisplayed(id, outlineId(zone))
                    }
                    onPoint={draft && !saving ? move : undefined}
                    corner={draft ? corner : undefined}
                    onCorner={setCorner}
                  />
                </div>
              ) : (
                <p role="status">
                  {imageError || "Loading source image…"}{" "}
                  {imageError && (
                    <button type="button" className="text-link" onClick={() => retry((n) => n + 1)}>
                      Retry
                    </button>
                  )}
                </p>
              )}
            </div>
          )}
          {inSource && displayedImage && (
            <div className="space-source-zoom" role="group" aria-label="Source zoom">
              <button
                type="button"
                className="paper-btn"
                aria-label="Zoom out of source"
                onClick={() => setZoom((v) => Math.max(1, v - 0.5))}
                disabled={zoom <= 1}
              >
                <Minus size={16} />
              </button>
              <button
                type="button"
                className="paper-btn"
                aria-label="Zoom into source"
                onClick={() => setZoom((v) => Math.min(4, v + 0.5))}
                disabled={zoom >= 4}
              >
                <Plus size={16} />
              </button>
            </div>
          )}
          {showStrip && <LayoutStrip {...layoutControls}/>}
          <aside
            ref={inspector} data-map-panel="spaces" data-compact={compactInspector && !discard}
            className={"space-map-inspector" + (site ? " selected" : "")}
            aria-label={site ? "Selected space" : "Analyzed spaces"}
          >
            <MapPanelGrip label="Spaces inspector" />
            <button type="button" className="text-link space-inspector-toggle" aria-controls="space-inspector-content"
              aria-expanded={!compactInspector || Boolean(discard)} disabled={Boolean(discard)} onClick={() => setCompactInspector(value => !value)}>
              {compactInspector && !discard ? "Show space details" : "Hide space details"}
              {compactInspector && !discard && current?.sketch && <span aria-hidden="true"> · {current.sketch.stalls.length} stalls</span>}
            </button>
            {compactInspector && !discard && showStrip && current && <div className={styles.phone}>
              <LayoutComparison {...layoutControls}/>
              <small>{current.title} · {current.item?.route?.status==="conflict" ? "Blocked" : current.label}</small>
            </div>}
            <div id="space-inspector-content">
            {loadError && (
              <p role="alert">
                {loadError}{" "}
                <button type="button" className="text-link" onClick={() => retry((v) => v + 1)}>
                  Retry
                </button>
              </p>
            )}
            {!catalog && !loadError && <p role="status">Loading analyzed spaces…</p>}
            {catalog && !catalog.reviewsAvailable && (
              <p role="status">Showing analysis outlines. Team edits are temporarily unavailable.</p>
            )}
            {site && whole && !assessment && !inSource && (imageError ?
              <p role="alert">{imageError} <button className="text-link" type="button" onClick={()=>retry(n=>n+1)}>Retry</button></p> :
              <p role="status">Loading drawings for {site.name}…</p>)}
            {invalidView && <p role="alert">The requested drawing is unavailable or has changed. Choose a current layout to continue.</p>}
            {invalidView && !site?.studyOnly && !hasPreview && namedCase && namedIndex<0 && areaPicker}
            {site && whole && !assessment && imageError && !previewing && !hold && !namedCase && !exclusions.length &&
              !params.has("spaceRevision") && !working && !charging?.fitReview && charging?.utility && screenBasis(charging)==="utility" &&
              siteCost.amount!=null && <p className="layer-meta">
                <b>Site utility estimate · Drawing unavailable</b> · {siteCost.value}/charge · {amounts(charging.utility.central)} central utility budget.{" "}
                <ChargingLink site={site.id} basis="utility" returnTo={"/?"+query}>Compare assumptions</ChargingLink>
              </p>}
            {whole && charging?.parcelGap && <p role="status">Parcel match required before pricing.</p>}
            {whole && working && !savedRevision && <p role="status">Saved drawing revision needs review. Costs withheld.</p>}
            {whole && uncertain && <p role="status">Confirm the parcel match before comparing alternatives.</p>}
            {whole && site?.inspectionPaused && <p role="status">Seller availability on hold. Keep this drawing for reference.</p>}
            {site && whole && showStrip && <>
              <div className={styles.decision}>
              <small>{markets[site.market] || site.market} · {inSource ? "Source image" : "Map aligned"} · {layouts.filter(l=>l.sketch).length} layouts</small>
              <h3 data-testid="map-space-title">{site.name}</h3>
              {site.studyOnly && <p role="status">Field study only · Read-only drawings. {allBlocked ?
                "Every approach is blocked. 0 conditional stalls. Costs withheld." : "No editable area inventory."}</p>}
              <LayoutPicker {...layoutControls}/>
              <LayoutComparison {...layoutControls}/>
              </div>
              {current && <LayoutFacts choice={current} pin={focused?.pin} onPin={onPin} visible={overlays} expanded={checksOpen} onChecks={onChecks}
                saved={compact && sharedPrice && working ? {base:workingCost,high:working.higherCost,estimated:working.higherEstimated,link:assumptions} : undefined}/>}
              {current?.trial && <TrialDetails reference={trials[0]} current={current.trial}/>}
              {!!site.fieldStudy && !!site.assessed?.combinations && <small>Inventory up to {site.assessed.drawnMaximum ?? site.assessed.maximum} · Field study {site.fieldStudy.maximum==null ? "on hold" : "up to "+site.fieldStudy.maximum} · Separate drawings</small>}
              {review?.warnings.map(w=><p key={w} role="status">{w}</p>)}
              {review && !invalidView && !omitted.length && !current?.trial && <MapEvidence key={focusKey+":"+focused?.area}
                data={review} image={image} item={evidence} mode={mode} area={focused?.area}/>}
              {previewing && native && !invalidView && <small>Preview only · Combine areas on the site layout.</small>}
              {previewing && native && !invalidView && <button type="button" className="text-link" style={{minHeight:44}}
                onClick={()=>chooseLayout(native.key)}>Back to {showingWorking ? "shared" : "site"} layout · {native.sketch?.stalls.length} {native.sketch?.stalls.length===1?"stall":"stalls"}</button>}
            </>}
            {site && (!whole || assessment) && !combining && !active && !previewing && inspectable.length > 0 && (filter === "all" || area) && <>
              {!showStrip && <>
                <small>{site.name} · {markets[site.market] || site.market}</small>
                <h3 data-testid="map-space-title">Areas on this parcel</h3>
              </>}
              {areaPicker}
              {builderEntry}
            </>}
            {site && combining && !draft && <CombinationBuilder
              site={site.id} zones={site.zones} choices={offers} stalls={personal?.stalls ?? 0} selected={builder.ids?.length ?? 0}
              valid={personal?.valid ?? false} reason={missingStart ? "The starting drawing has changed or is unavailable. Open the current site drawing to start a new combination." : personal?.reason ?? (!combinationCatalog ?
                (imageError || (catalog?.reviewsAvailable === false ? "The latest outline edits are unavailable." : "Loading current area drawings…")) : undefined)}
              activeArea={inspected?.label} startingName={contextCase?.name} atStart={JSON.stringify(builder.ids) === JSON.stringify(startIds())}
              hasUndo={builder.canUndo} cost={comboCost} onChange={builder.change} onClear={() => builder.change([])}
              onUndo={builder.undo} onRestore={() => builder.change(startIds())} onClose={builder.end}
              onReset={missingStart ? () => { builder.end(); const url = new URL(window.location.href); url.searchParams.delete("mix"); url.searchParams.delete("omit");
                window.history.replaceState(null, "", url); rememberSearch(url.pathname + url.search); } : undefined}
              onInspect={label => { const zone = site.zones.find(z => z.label === label); if (zone) pick(site.id, outlineId(zone)); }}
            />}
            {site && inspected && !draft && <AreaLayoutDetails
              zone={inspected} unique={site.zones.filter(z => z.label === inspected.label).length === 1}
              current={drawnLayout && (sketch || !drawnLayout.rows.length) ? drawnLayout : undefined} parent={combining ? personal?.matchedCase : contextCase}
              personal={combining} custom={omitted.length > 0 || combining} excluded={!combining && omitted.includes(inspected.label)}
              cases={cases} ready={Boolean(assessment?.status === "reviewed" && assessment.image?.id === site.frame.id
                && (site.frame.bounds || site.frame.metersPerPixel) && catalog?.reviewsAvailable)} loading={!assessment && !imageError}
              inTrial={Boolean(rowTrial)} checks={site.photoChecks}
              sharedCondition={!combining && savedRevision && !omitted.length && working?.drawingAvailable && working.mixId === contextCase?.mixId && sketch?.stalls.length === working.stalls ? working.condition : undefined}
              evidence={assessment ? currentAreaEvidence(assessment, inspected, site.zones) : []}
              onLayout={candidate => { if (combining) builder.end(); writeMix(candidate.mixId ?? candidate.name, []); setStudy("default"); setOverlays(true); }}
              onOverview={() => leave(() => navigateSpaces(true, site.id))}
            >{areaPicker}{builderEntry}</AreaLayoutDetails>}
            {site && area && !inspected && <p role="status">The requested outline is unavailable in this view.{" "}
              <button type="button" className="text-link" onClick={()=>navigateSpaces(true,site.id)}>
                {site.studyOnly ? "View field study" : "Review all areas"}
              </button></p>}
            {catalog && !site && (
              <>
                <h3>Analyzed spaces</h3>
                {id && <MissingSpaceSite id={id} gap={catalog.gaps?.[id]} retry={()=>retry(n=>n+1)}/>}
                {selectedSite && (!id || selectedSite===id) && onDraw && canWrite(status.actionRole) && (
                  <button
                    type="button"
                    className="paper-btn"
                    data-testid="mark-space"
                    onClick={() => {
                      navigateSpaces(false);
                      onDraw();
                    }}
                  >
                    Draw a lot at the selected site
                  </button>
                )}
                {fromMap && <p>Showing sites from your filtered map. <button type="button" className="text-link" onClick={() => {
                  const url = new URL(window.location.href);
                  url.searchParams.delete("spaceScope");
                  url.searchParams.delete("spaceSite");
                  setRegion(""); setCohort("active"); setSearch(""); setFitCheck("");
                  window.history.pushState(null, "", url);
                  rememberSearch(url.pathname + url.search);
                }}>Browse all analyzed sites</button></p>}
                {!fromMap && <div className="space-map-filters">
                  <label>
                    Pipeline
                    <select
                      className="secondary"
                      value={cohort}
                      onChange={(e) => setCohort(e.target.value as typeof cohort)}
                    >
                      {Object.entries(cohorts).map(([v, label]) => (
                        <option key={v} value={v}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Market
                    <select
                      className="secondary"
                      value={region}
                      onChange={(e) => setRegion(e.target.value)}
                    >
                      <option value="">All markets</option>
                      {Object.entries(markets).map(([v, label]) => (
                        <option key={v} value={v}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>}
                <label>Physical fit
                  <select className="secondary" aria-label="Physical fit filter" value={fitCheck} onChange={e=>setFitCheck(e.target.value as FitCheck|"")}>
                    <option value="">All fit checks</option>{Object.entries(fitChecks).map(([key,label])=><option value={key} key={key}>{label}</option>)}
                  </select>
                </label>
                <input
                  className="field"
                  aria-label="Find a site or space"
                  placeholder="Find a site or space"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                <p>
                  {list.some(s=>s.studyOnly) ?
                    <>{list.length} {list.length===1 ? "site" : "sites"} · {list.filter(s=>s.studyOnly).length} with field studies only</> :
                    <>{footprintCount} {footprintCount===1 ? "space" : "spaces"} across {list.length} {list.length===1 ? "site" : "sites"}</>}
                </p>
                {list.length === 0 && <p>No analyzed spaces match this view.</p>}
                <div className="space-map-list">
                  {list.map((s) => (
                    <button className="menu-item" type="button" key={s.id} onClick={() => pick(s.id)}>
                      <strong>{s.name}</strong>
                      <small>
                        {s.studyOnly ? "Field study only" : s.assessed?.combinations ? `Up to ${s.assessed.drawnMaximum ?? s.assessed.maximum} drawn stalls in inventory` : "No system combination"}
                        {s.fieldStudy && (s.fieldStudy.maximum==null ? " · Field fit on hold" : " · Up to "+s.fieldStudy.maximum+" in field studies")}
                        {!s.studyOnly && " · "+candidates(s).length+(candidates(s).length===1 ? " space" : " spaces")} ·{" "}
                        {s.frame.bounds ? "Map aligned" : "Source image"}
                      </small>
                    </button>
                  ))}
                </div>
              </>
            )}
            {!previewing && (!whole || assessment) && <>
            {site && !working && estimate && "reason" in estimate && estimate.disputedPrice &&
              <p role="status">{estimate.reason}</p>}
            {site && !combining && filter==="all" && !area && !draft && assessment && !cases.length && <p className="layer-meta">{catalog?.reviewsAvailable ? "No system combination fits the currently usable, scaled outlines." : "Latest outline edits are unavailable."}</p>}
            {site && !combining && !area && !draft && !working && headline && !compact && siteCost.amount != null && <p className="layer-meta">
              <b>{headline.ledger.validation ? "Conditional site estimate" : "Site estimate"}</b> · {counted(headline.stalls,"stall","stalls")} · <ChargingLink site={site.id} returnTo={"/?"+params.toString()}>{siteCost.value+"/charge"}</ChargingLink>.
              {charging?.utility && <> {amounts(charging.utility.central)} central utility budget.</>} {headline.ledger.validation}{" "}
              <ChargingLink site={site.id} basis={screenBasis(charging)} returnTo={"/?"+params.toString()}>Compare assumptions</ChargingLink>
            </p>}
            {site && !combining && working && !area && !draft && !showingWorking && <details className="disclosure">
              <summary className="disclosure">Shared acquisition case</summary>
              <WorkingAcquisitionLayout site={site.id} working={working} returnTo={back || undefined}/>
            </details>}
            {whole && review && layouts.length<=1 && <MapEvidence data={review} image={image} mode={mode}/>}
            {site && !combining && !draft && (filter==="all" && !area && cases?.length || rowTrial || canTestRow) ? <div className="parcel-sketch">
              {!showStrip && <label>Charging layout<select aria-label="Charging layout" className="secondary" value={contextCase ? String(caseIndex) : rowTrial ? "row" : "none"} onChange={event=>{
                const value=event.target.value;
                if(value==="row" && active) {
                  const best=bestRow(active,site.frame,site.zones.filter(z=>z.kind==="clear").map(z=>z.points));
                  setEdge(best?.edge ?? 0);setAngle(best?.angle ?? 90);
                }
                if (cases[Number(value)]) {writeMix(cases[Number(value)].mixId ?? cases[Number(value)].name,[]);setStudy("default");}
                else setStudy(value);
              }}>
                <option value="none">Area outlines</option>
                {(filter==="all" || inspected) && cases?.map((c,i)=><option value={i} key={c.name}>{c.system ? "System · " : "Filed · "}{c.name} ({c.rows.reduce((n,r)=>n+r.count,0)})</option>)}
                {canTestRow && <option value="row">Test a row in this area</option>}
              </select></label>}
              {rowTrial && active && <div className="space-map-filters"><label>Curb edge<select aria-label="Curb edge" className="secondary" value={edge} onChange={e=>setEdge(Number(e.target.value))}>
                {active.points.map((_,i)=><option key={i} value={i}>Corners {i+1}–{(i+1)%active.points.length+1}</option>)}</select></label>
                <label>Stall angle<select aria-label="Stall angle" className="secondary" value={angle} onChange={e=>setAngle(Number(e.target.value) as Angle)}>{[90,60,45].map(a=><option key={a} value={a}>{a}°</option>)}</select></label></div>}
              {selectedCase && <div className="assessed-mix">
                <strong>{omitted.length ? "Your combination" : showingWorking ? "Shared acquisition layout" : selectedCase.system ? "System drawing" : "Filed alternative"}</strong>
                {(parts.length>2 || (compact && parts.length>1)) && !omitted.length ?
                  <details className="disclosure"><summary className="disclosure">Edit included areas · {parts.length}</summary>{includedAreas}</details>
                  : includedAreas}
                {omitted.length>0 && <button type="button" className="text-link" onClick={()=>writeMix(selectedCase.mixId ?? selectedCase.name,[])}>Restore full combination</button>}

              </div>}
              {(selectedCase || rowTrial) && <p aria-live="polite"><strong>{sketch ? sketch.stalls.length+" stalls sketched" : selectedCase && !filtered?.rows.length ? "0 stalls selected" : "Layout needs measurement"}</strong>
                {!current && sketch && (filedApproach(sketch).length
                  ? "The dashed line marks a proposed approach. Check every turn and confirm the exit."
                  : "No approach is drawn for this layout. Verify entry, turns and exit.")} {(!compact && selectedCase?.condition) || (rowTrial && (angle===90 ? "Verify the two-way approach and peak availability." : "Verify one-way entry, exit and peak availability."))} {rowTrial && active?.kind === "ground" && "Development scenario. Verify buildable limits, drainage and paving cost."}</p>}
              {sketch && rights && <div className="space-gate"><strong>Right to use</strong><p>{rightsSummary(rights)}</p>
                {(rights.checks.length>0 || compact) && <details className="disclosure"><summary className="disclosure">Conditions & use rights</summary>
                  {compact && <p>{showingWorking ? working?.condition : selectedCase?.condition}</p>}
                  {rights.checks.map(check=><p key={check}>{check}</p>)}
                  <small>Every included stall uses the same utilization rate.</small>
                </details>}</div>}
              {!(compact && sharedPrice) && !hold && !conflict && showingWorking && working && <div className="mix-price">
                {working.status === "priced" ? <>
                  <p><b><ChargingLink site={site.id} basis="working" workingMix={working.mixId} workingRevision={working.layoutRevision} returnTo={"/?" + query}>{amounts(working.baseCost, 2)}</ChargingLink></b> per charge at {amounts(working.baseUtility)} base utility</p>
                  <p>{working.higherCost == null ? "Higher utility unpriced" : amounts(working.higherCost, 2) + " per charge at " + (working.higherEstimated ? amounts(working.baseUtility * 1.5) + " higher utility (+50% estimate)" : amounts(working.higherUtility) + " higher utility")}</p>
                </> : <p role="status">{working.reason}</p>}
                <small>Modeled purchase price {amounts(working.price)} · {working.condition}</small>
              </div>}
              {!hold && !conflict && !showingWorking && selectedCase && sketch && price && range && <p className="mix-price"><b>{range}</b> per completed charge
                <small>{utilityPrice ? "Central to higher site utility estimate" : "Workbook utility allowance trial"} · excludes electricity{price.operatingConversion && !price.ledger.conversionRecorded ? " and unquoted conversion works" : ""}.</small></p>}
              {selectedCase && sketch && omitted.length>0 && !range && <p>Price the retained areas in the ledger.</p>}
              {sketch && sketch.stalls.length>20 && <p>Verify construction and utility costs for this larger layout.</p>}
              {!(compact && sharedPrice) && assumptions}
              {charging?.selected && <details className="disclosure"><summary className="disclosure">Saved operating case</summary><p>{charging.name} · {charging.selectedStalls??"Unknown"} stalls · {charging.stale?"Needs recalculation":amounts(charging.result.siteCost,2)+"/charge"} <a className="text-link" href={"/charging?"+new URLSearchParams({site:site.id,case:charging.selected,view:"explain",basis:"detail"})}>Open saved case</a></p></details>}
              {!hold && !conflict && !showingWorking && selectedCase && sketch && <a className="text-link" href={"/charging?"+new URLSearchParams([
                ["site",site.id],["view","explain"],["basis",fullLayout ? "utility" : "screen"],["layout",fullLayout ? (fullLayout.mix || fullLayout.condition) : costCase?.mixId ?? selectedCase.name],
                ...(matchingCase ? [] : omitted).map(p=>["omit",p]),["returnTo","/?"+params.toString()]])}>See cost per charge</a>}
            </div> : null}
            {site && !combining && !area && !draft && (site.photoChecks?.length || site.browserReview) ? <details className="disclosure">
              <summary className="disclosure">Photos & Street View</summary>
              <PhotoFitChecks checks={site.photoChecks}/>
              <BrowserReviewLink site={site.id} review={site.browserReview}/>
            </details> : null}
            {site && whole && <ParcelInventory inventory={assessment?.inventory} zones={site.zones}/>}
            </>}
            {site && guide && overlays && !draft && <DrawingLabels zones={displayedZones ?? plotted} sketch={displayedSketch}/>}
            {site && !previewing && !combining && !active && !area && (filter !== "all" || !inspectable.length) && (
              <>
                <small>
                  {markets[site.market] || site.market} · {site.name}
                </small>
                <h3>{options[layout]}</h3>
                <p>
                  {layout === "bays"
                    ? "No bay footprint established. An interior plan or site measurement can establish whether a bay can be released."
                    : layout === "outdoor"
                      ? "No outdoor conversion footprint was identified in this assessment."
                      : "No spare footprint was identified while retaining current operations."}
                </p>
              </>
            )}
            {site && !combining && active && active.kind !== "clear" && (
              <>
                <small>
                  {site.name} · {markets[site.market] || site.market} · {site.id}
                </small>
                {(!inspected || draft) && <h3 data-testid="map-space-title">{selectedCase ? "Areas on this parcel" : active.label}</h3>}
                {(!inspected || draft) && areaPicker}
                {!inspected && builderEntry}
                {!selectedCase && <div className="space-map-status">
                  <span>{active.edited ? "Team-edited outline" : "Analysis proposal"}</span>
                  {prior?.review && <span>{prior.review.disposition==="Dismiss option" ? "Dismissed" : "Kept for diligence"}</span>}
                  <span>{site.frame.bounds ? "Map aligned" : "Source image · alignment needed"}</span>
                </div>}
                {!draft && !selectedCase && !rowTrial && (inspected
                  ? <details className="disclosure"><summary className="disclosure">Standalone footprint estimate</summary><MapSpaceFit zone={active} image={image} review={prior?.review}/></details>
                  : <MapSpaceFit zone={active} image={image} review={prior?.review}/>) }
                {!draft && !selectedCase && <a className="text-link"
                  href={reviewLink("/space-review", {site: site.id, panel: "space-options", outline: outlineId(active), ground: "1"}, "/?" + query)}>
                  Ground evidence for {active.label}
                </a>}
                <div className="space-actions">
                  {!draft && !selectedCase && assessment && (
                    <button
                      type="button"
                      className="primary"
                      aria-expanded={reviewOpen}
                      onClick={() => {
                        setReviewOpen((v) => !v);
                        setThread(false);
                      }}
                    >
                      {reviewOpen ? "Close review" : "Review area"}
                    </button>
                  )}
                  {!draft && !selectedCase && canWrite(status.actionRole) && status.enabled && catalog?.reviewsAvailable && (
                    <button
                      type="button"
                      className="paper-btn"
                      onClick={() => {
                        setOverlays(true);
                        setReviewOpen(false);
                        startPoints.current = active.points;
                        setDraft(active.points);
                        setThread(false);
                        setMessage("");
                      }}
                    >
                      <Pencil size={14} /> Edit outline
                    </button>
                  )}
                  {!draft && !selectedCase && (
                    <button
                      type="button"
                      className="paper-btn"
                      aria-expanded={thread}
                      onClick={() => {
                        setThread((v) => !v);
                        setReviewOpen(false);
                      }}
                    >
                      <MessageSquare size={14} /> Comment
                    </button>
                  )}
                  {draft && (
                    <>
                      <button
                        type="button"
                        className="primary"
                        disabled={!dirty || saving}
                        onClick={() => void commit()}
                      >
                        {saving ? "Saving…" : "Save outline"}
                      </button>
                      <button
                        type="button"
                        className="text-link"
                        disabled={saving}
                        onClick={() => {
                          setDraft(null);
                          setMessage("");
                        }}
                      >
                        Cancel edit
                      </button>
                    </>
                  )}
                </div>
                {draft && <p>Drag a corner to adjust this space.</p>}
                {reviewOpen && assessment && (
                  <OptionReview
                    key={site.id + outlineId(active)}
                    site={site.id}
                    option={layout}
                    area={active.label}
                    row={assessment}
                    dimensions={dims}
                    predicted={predicted}
                    prior={prior}
                    points={active.edited ? active.points : undefined}
                    ready={history.state === "ready"}
                    refresh={history.retry}
                    stopEdit={() => {}}
                    clearPoints={() => {}}
                  />
                )}
                {draft && <OutlineTools points={draft} corner={corner} frame={image} disabled={saving} onChange={(next,index)=>{setDraft(next);setCorner(index);}}/>}
                {activePoint && (
                  <details className="disclosure">
                    <summary className="disclosure">Corner coordinates</summary>
                    <label>
                      Corner
                      <select
                        className="secondary"
                        value={corner}
                        onChange={(e) => setCorner(Number(e.target.value))}
                      >
                        {draft!.map((_, i) => (
                          <option key={i} value={i}>
                            {i + 1}
                          </option>
                        ))}
                      </select>
                    </label>
                    {["Horizontal %", "Vertical %"].map((name, i) => (
                      <label key={name}>
                        {name}
                        <input
                          type="number"
                          className="field"
                          min="0"
                          max="100"
                          step=".1"
                          disabled={saving}
                          value={activePoint[i]}
                          onChange={(e) => {
                            const n = e.target.valueAsNumber;
                            if (Number.isFinite(n) && n >= 0 && n <= 100)
                              move(i === 0 ? [n, activePoint[1]] : [activePoint[0], n]);
                          }}
                        />
                      </label>
                    ))}
                  </details>
                )}
                {message && <p role="status">{message}</p>}
                {thread && (
                  <CommentThread
                    key={site.id + outlineId(active)}
                    siteId={site.id}
                    anchor={{
                      type: "space",
                      siteId: site.id,
                      line: "",
                      period: "",
                      spaceId: outlineId(active),
                      label: active.label,
                    }}
                    source="Spaces map"
                    variant="inline"
                  />
                )}
                <details className="disclosure">
                  <summary className="disclosure">Source and site checks</summary>
                  <p>
                    {site.frame.source} · {site.frame.date || "Date unknown"}
                  </p>
                  <p>{active.check || kinds[active.kind].check}</p>
                  {site.frame.bounds && !failed && map && (
                    <button type="button" className="text-link" onClick={() => setSourceView((v) => !v)}>
                      {sourceView ? "Show geographic map" : "Inspect source image"}
                    </button>
                  )}
                </details>
              </>
            )}
            {!previewing && !draft && !site?.studyOnly && site?.center && onDrawAt && canWrite(status.actionRole) && (
              <button
                type="button"
                className="text-link"
                data-testid="mark-space"
                onClick={() => {
                  navigateSpaces(false);
                  onDrawAt(site.id, site.center!);
                }}
              >
                Draw an additional lot
              </button>
            )}

            {discard && (
              <div role="alert">
                <p>Discard your unsaved corners?</p>
                <button
                  type="button"
                  className="paper-btn"
                  onClick={() => {
                    setDiscard(null);
                  }}
                >
                  Keep editing
                </button>{" "}
                <button
                  type="button"
                  className="text-link"
                  onClick={() => {
                    const next = discard;
                    setDiscard(null);
                    setDraft(null);
                    next();
                  }}
                >
                  Discard edit
                </button>
              </div>
            )}
            </div>
          </aside>
        </div>
      )}
    </>
  );
}
