"use client";

import { useEffect, useRef, useState } from "react";
import { isProtectedId, omitProtectedSites } from "@/lib/protectedSite";
import { patchLiveStage, preservePendingStage, STAGE_REFRESH_EVENT, type StageRefresh } from "@/lib/stageOverlay";
import type { AppData, DealProps, SiteFeature, SiteProps, UnscreenedFeature } from "@/lib/types";
import type { MarketId } from "@/lib/marketView";
import { detailSiteId } from "@/lib/explorerDeals";
import { presentSite } from "@/lib/filter";
import type { ActivitySummary } from "./SiteTable";

function guardFeatures<T extends { features?: { properties?: Record<string, unknown> | null }[] }>(body: T): T {
  if (!body.features) return body;
  const features = body.features.filter((feature) => {
    const props = feature.properties || {};
    const linked = props.linked_deal_ids;
    const ids = [props.deal_id, props.site_id, props.linked_deal_id];
    if (ids.some((id) => typeof id === "string" && isProtectedId(id))) return false;
    return !(Array.isArray(linked) && linked.some((id) => typeof id === "string" && isProtectedId(id)));
  });
  return { ...body, features };
}

/** Market reads and stage refreshes share a generation. Optional layers can finish independently. */
export function useExplorerData(city: MarketId, needCatalog: boolean) {
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [unavailable, setUnavailable] = useState<string[]>([]);
  const [listingsReady, setListingsReady] = useState(false);
  const [data, setData] = useState<AppData | null>(null);
  const [activity, setActivity] = useState<ActivitySummary>({});
  const [unscreened, setUnscreened] = useState<UnscreenedFeature[]>([]);
  const [me, setMe] = useState<{ u: string; role: string; actionRole?: string; actionsEnabled?: boolean; canViewAcquisition?: boolean; canReadLinkedProperties?: boolean } | null>(null);
  const [error, setError] = useState("");
  const [changesNote, setChangesNote] = useState("");
  const [catalog, setCatalog] = useState<SiteFeature[] | null>(null);

  const dataGen = useRef(0);
  useEffect(() => {
    let cancel = false;
    const token = ++dataGen.current;
    const controller = new AbortController();
    const read = async (path: string, cache: RequestCache = "default", retry = false) => {
      let response = await fetch(path, { signal: controller.signal, cache });
      if (retry) {
        for (let attempt = 0; response.status === 503 && attempt < 4; attempt += 1) {
          const wait = Math.min(1000 * (2 ** attempt), 8000);
          await new Promise((resolve) => window.setTimeout(resolve, wait));
          if (controller.signal.aborted) throw new Error("Unavailable");
          response = await fetch(path, { signal: controller.signal, cache: "no-store" });
        }
      }
      if (response.status === 401) window.location.assign("/login");
      if (!response.ok) throw new Error("Unavailable");
      return response.json();
    };
    const empty = { type: "FeatureCollection" as const, features: [] };
    setError("");
    setUnavailable([]);
    setListingsReady(false);
    const noteFailure = (name: string) => {
      if (!cancel) setUnavailable(current => current.includes(name) ? current : [...current, name]);
    };
    async function load() {
      try {
        const [sitesBody, dealsBody, funnelPayload, user] = await Promise.all([
          read(`/api/data/sites?city=${city}`, "no-store", true),
          read("/api/data/deals", "no-store", true),
          read("/api/data/funnel", "default", true),
          read("/api/me", "default", true),
        ]);
        if (cancel || token !== dataGen.current) return;
        setMe(user);
        setData(current => ({
          sites: current ? preservePendingStage(current.sites, guardFeatures(sitesBody)) : guardFeatures(sitesBody),
          deals: current ? preservePendingStage(current.deals, guardFeatures(dealsBody)) : guardFeatures(dealsBody),
          funnel: funnelPayload.funnel, areas: empty, depots: empty, parcels: empty,
        }));
        const changes = funnelPayload.meta?.changes;
        if (changes && typeof changes.new_sites === "number") {
          setChangesNote(`Since the previous published build: ${changes.new_sites} new sites, ${changes.verdict_changes} verdict changes, ${changes.stage_moves} stage moves.`);
        }
        for (const layer of ["areas", "depots", "parcels"] as const) {
          const path = layer === "parcels" ? `/api/data/parcels?city=${city}` : `/api/data/${layer}`;
          void read(path).then(payload => {
            if (!cancel) setData(current => current ? { ...current, [layer]: payload } : current);
          }).catch(() => noteFailure(layer));
        }
        void read("/api/data/unscreened").then(payload => {
          if (cancel) return;
          setUnscreened(Array.isArray(payload.features) ? payload.features : []);
          setListingsReady(true);
        }).catch(() => noteFailure("unscreened listings"));
        void read("/api/data/timeline/summary").then(payload => {
          if (!cancel) setActivity(payload.records || {});
        }).catch(() => noteFailure("activity summary"));
      } catch {
        if (!cancel) setError("Your workspace could not be loaded.");
      }
    }
    const timer = window.setTimeout(() => {
      if (!cancel) setError("The site list is taking longer than usual.");
    }, 15000);
    void load().finally(() => window.clearTimeout(timer));
    return () => { cancel = true; controller.abort(); window.clearTimeout(timer); };
  }, [city, loadAttempt]);

  const catalogOn = useRef(false);
  catalogOn.current = Boolean(catalog);
  useEffect(() => {
    let cancel = false;
    async function refresh(token: number) {
      const requests = [
        fetch("/api/data/deals", { cache: "no-store" }),
        fetch(`/api/data/sites?city=${city}`, { cache: "no-store" }),
      ];
      if (catalogOn.current) requests.push(fetch("/api/data/sites", { cache: "no-store" }));
      const [dealsRes, sitesRes, allSitesRes] = await Promise.all(requests);
      if (cancel || token !== dataGen.current || !dealsRes?.ok || !sitesRes?.ok) return;
      const deals = await dealsRes.json();
      const sites = await sitesRes.json();
      if (cancel || token !== dataGen.current) return;
      setData(current => current ? {
        ...current,
        deals: preservePendingStage(current.deals, guardFeatures(deals)),
        sites: preservePendingStage(current.sites, guardFeatures(sites)),
      } : current);
      if (allSitesRes?.ok) {
        const payload = (await allSitesRes.json()) as { features?: SiteFeature[] };
        if (!cancel && token === dataGen.current) {
          const incoming = omitProtectedSites(Array.isArray(payload.features) ? payload.features : []);
          setCatalog((current) => (current ? preservePendingStage({ features: current }, { features: incoming }).features || incoming : incoming));
        }
      }
    }
    function onStage(event: Event) {
      const detail = (event as CustomEvent<StageRefresh>).detail;
      if (!detail?.targetId || !detail.stageGroup) return;
      const token = ++dataGen.current;
      setData((current) => (current ? { ...current, ...patchLiveStage(current, detail) } : current));
      setCatalog((current) => {
        if (!current) return current;
        return patchLiveStage({ deals: { features: [] }, sites: { features: current } }, detail).sites.features;
      });
      void refresh(token).catch(() => undefined);
    }
    const onCaseSaved = () => {
      void refresh(++dataGen.current).catch(() => undefined);
    };
    window.addEventListener("charging-case-saved", onCaseSaved);
    window.addEventListener(STAGE_REFRESH_EVENT, onStage);
    return () => {
      cancel = true;
      window.removeEventListener("charging-case-saved", onCaseSaved);
      window.removeEventListener(STAGE_REFRESH_EVENT, onStage);
    };
  }, [city]);

  useEffect(() => {
    if (!needCatalog || catalog) return;
    let cancel = false;
    fetch("/api/data/sites", { cache: "no-store" }).then(async (response) => {
      if (!response.ok || cancel) return;
      const payload = await response.json() as { features?: SiteFeature[] };
      if (!cancel) {
        const incoming = Array.isArray(payload.features) ? payload.features : [];
        setCatalog((current) => (current ? preservePendingStage({ features: current }, { features: incoming }).features || incoming : incoming));
      }
    }).catch(() => undefined);
    return () => {
      cancel = true;
    };
  }, [needCatalog, catalog]);

  function retryWorkspace() {
    setLoadAttempt(previous => previous + 1);
  }

  return { data, catalog, me, activity, unscreened, listingsReady, changesNote, unavailable, error, retryWorkspace };
}

/** Show the listing immediately, then fill in the linked site’s full figures. */
export function useSelectedSiteDetail(
  selected: string | null,
  selectedDeal: DealProps | null,
  data: AppData | null,
  findListedSite: (id: string) => SiteProps | null,
) {
  const [detail, setDetail] = useState<SiteProps | null>(null);
  const [figuresReady, setFiguresReady] = useState(!selected);
  const [detailFailed, setDetailFailed] = useState(false);
  const [detailAttempt, setDetailAttempt] = useState(0);
  const selectedSite = detail && detail.site_id === selected ? detail : selected ? findListedSite(selected) : null;
  const selectedSiteId = detailSiteId(selected || "", selectedDeal, Boolean(selectedSite));
  // Loading an optional map layer does not change the selected record.
  const siteCollection = data?.sites;
  useEffect(() => {
    if (!selected || !siteCollection) return;
    if (!selectedSiteId) {
      setFiguresReady(true);
      return;
    }
    let cancel = false;
    setFiguresReady(false);
    setDetailFailed(false);
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 12000);
    fetch(`/api/data/sites/${encodeURIComponent(selectedSiteId)}`, { cache: "no-store", signal: controller.signal }).then(async (response) => {
      if (cancel) return;
      if (response.ok) {
        const site = (await response.json()) as SiteProps;
        if (cancel) return;
        setDetail(presentSite(site));
      } else if (!cancel) {
        setDetailFailed(true);
      }
      setFiguresReady(true);
    }).catch(() => {
      if (!cancel) {
        setDetailFailed(true);
        setFiguresReady(true);
      }
    }).finally(() => window.clearTimeout(timer));
    return () => {
      cancel = true;
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [selected, selectedSiteId, siteCollection, detailAttempt]);

  return { detail, selectedSite, figuresReady, setFiguresReady, detailFailed, retryDetail: () => setDetailAttempt(value => value + 1) };
}
