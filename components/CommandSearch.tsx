"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import type { PropertySearchHit } from "@/lib/acquisition/propertySearch";
import { withoutGmail } from "@/lib/displayText";
import { acquisitionShortlist } from "@/lib/reviewNavigation";
import { rememberSearch } from "@/lib/navSearch";
import { filledSections, type PaletteGroups, type PaletteHit } from "@/lib/search/palette";
import { commandSheetBox } from "@/lib/search/sheet";

type Groups = PaletteGroups;

const shortlistHit: PaletteHit = { id: "acquisition-shortlist", title: "Acquisition shortlist", detail: "Ranked acquisition sites across all markets", path: acquisitionShortlist, url: acquisitionShortlist };

const EMPTY: Groups = { sites: [], brokers: [], conversations: [] };

function count(groups: Groups) {
  return groups.sites.length + groups.brokers.length + groups.conversations.length;
}

function mergeHits(remote: PaletteHit[], local: PaletteHit[]): PaletteHit[] {
  if (!remote.length) return local;
  const localById = new Map(local.map((item) => [item.id, item]));
  const seen = new Set<string>();
  const merged: PaletteHit[] = [];
  for (const item of [...remote, ...local]) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    const extra = localById.get(item.id);
    merged.push({ ...extra, ...item, detail: item.detail || extra?.detail });
  }
  return merged;
}

function filled(remote: Groups, local: Groups): Groups {
  return {
    sites: mergeHits(remote.sites, local.sites).filter((item, index, rows) => rows.findIndex((other) => other.title.trim().toLowerCase() === item.title.trim().toLowerCase()) === index),
    brokers: remote.brokers.length ? remote.brokers : local.brokers,
    conversations: remote.conversations.length ? remote.conversations : local.conversations,
  };
}

function shown(value: string | undefined): string {
  return withoutGmail(value || "");
}

function openPath(hit: PaletteHit): string {
  const url = new URL(hit.path || hit.url || "/", "https://distributedsites.com");
  const next = new URLSearchParams();
  const site = url.searchParams.get("site");
  if (site) next.set("site", site);
  for (const key of ["panel", "msg", "pl", "sheet"] as const) {
    const value = url.searchParams.get(key);
    if (value) next.set(key, value);
  }
  const query = next.toString();
  return query ? `/?${query}` : "/";
}

export default function CommandSearch({
  open,
  onClose,
  fallback,
  signedIn,
  acquisition = false,
  distributed = true,
}: {
  acquisition?: boolean;
  distributed?: boolean;
  signedIn?: boolean;
  open: boolean;
  onClose: () => void;
  fallback?: (query: string) => Groups;
}) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [properties, setProperties] = useState<PaletteHit[]>([]);
  const [groups, setGroups] = useState<Groups>(EMPTY);
  const [status, setStatus] = useState<"loading" | "ready" | "partial">("ready");
  const [attempt, setAttempt] = useState(0);
  const [active, setActive] = useState(0);
  const queryKey = useRef("");
  const input = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const opened = useRef(false);
  const fallbackRef = useRef(fallback);
  fallbackRef.current = fallback;
  if (queryKey.current !== query) {
    queryKey.current = query;
    if (active !== 0) setActive(0);
  }
  if (open && !opened.current) {
    opened.current = true;
    if (query) setQuery("");
  }
  if (!open) opened.current = false;

  function choose(hit: PaletteHit) {
    const property = acquisition && properties.includes(hit);
    const href = property ? hit.path : hit === shortlistHit ? acquisitionShortlist : openPath(hit);
    if (!property) rememberSearch(href);
    onClose();
    router.push(href);
  }

  useEffect(() => {
    if (!open) return;
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const frame = window.requestAnimationFrame(() => input.current?.focus());
    return () => {
      window.cancelAnimationFrame(frame);
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const node = panel.current;
    const view = window.visualViewport;
    if (!node || !view) return;
    const place = () => {
      const box = commandSheetBox(window.innerHeight, { height: view.height, offsetTop: view.offsetTop });
      if (!box) {
        node.style.removeProperty("--command-bottom");
        node.style.removeProperty("--command-max");
        return;
      }
      node.style.setProperty("--command-bottom", `${box.bottom}px`);
      node.style.setProperty("--command-max", `${box.maxHeight}px`);
    };
    place();
    view.addEventListener("resize", place);
    view.addEventListener("scroll", place);
    return () => {
      view.removeEventListener("resize", place);
      view.removeEventListener("scroll", place);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const needle = query.trim();
    setProperties([]);
    if (needle.length < 2) {
      setGroups(EMPTY);
      return;
    }
    const local = fallbackRef.current?.(needle) || EMPTY;
    setGroups(local);
    setStatus("loading");
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => {
      const q = encodeURIComponent(needle);
      const controllerOptions = { signal:ctrl.signal, cache:"no-store" as const };
      const search = async (url:string) => {
        const response=await fetch(url,controllerOptions);
        if (!response.ok) throw new Error();
        return response.json();
      };
      const distributedResults=distributed ? search(`/api/search?q=${q}${acquisition ? "&scope=property" : ""}`) : Promise.resolve(null);
      const acquisitionResults=acquisition ? search(`/api/acquisition/property-search?q=${q}`) : Promise.resolve(null);
      Promise.allSettled([distributedResults,acquisitionResults]).then(([ds,acq])=>{
        if (ctrl.signal.aborted) return;
        const localGroups=fallbackRef.current?.(needle)||EMPTY;
        const remote=ds.status==="fulfilled" ? ds.value as {mode?:string;groups?:Groups}|null : null;
        const available={...EMPTY,...remote?.groups};
        const useRemote=(remote?.mode==="index" || remote?.mode==="records") && count(available)>0;
        setGroups(useRemote ? filled(available,localGroups) : localGroups);
        const hits:PropertySearchHit[]=acq.status==="fulfilled" ? acq.value?.properties??[] : [];
        setProperties(hits.map(row=>{
          const path="/properties/"+encodeURIComponent(row.id);
          return {id:row.id,title:row.name,detail:[row.address!==row.name && row.address,row.market,row.closed && "Dropped"].filter(Boolean).join(" · "),path,url:path};
        }));
        setStatus(ds.status==="rejected" || acq.status==="rejected" ? "partial" : "ready");
      });
    }, 160);
    return () => {
      ctrl.abort();
      window.clearTimeout(timer);
    };
  }, [open, query, attempt, acquisition, distributed]);

  useEffect(() => {
    if (!open) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Tab" && panel.current) {
        const items = [...panel.current.querySelectorAll<HTMLElement>("button:enabled, input:enabled")];
        const first = items[0];
        const last = items.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
        return;
      }
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const sections = filledSections(groups);
  if (acquisition && properties.length) sections.splice(groups.sites.length ? 1 : 0,0,{label:"Acquisition properties",hits:properties});
  const term = query.trim().toLowerCase();
  if (signedIn && distributed && term.length >= 2 && ["acquisition shortlist", "short list", "selection review"].some(label => label.includes(term))) {
    sections.unshift({ label: "Workspace", hits: [shortlistHit] });
  }
  const flat = sections.flatMap((section) => section.hits);
  const index = flat.length ? Math.min(active, flat.length - 1) : 0;
  const current = flat[index];

  useEffect(() => {
    if (!open) return;
    panel.current?.querySelector<HTMLElement>("[data-active=true]")?.scrollIntoView({ block: "nearest" });
  }, [open, index, groups, properties]);

  if (!open || typeof document === "undefined") return null;
  const any = flat.length;
  return createPortal(
    <>
    <button type="button" className="backdrop command-backdrop" aria-label="Close search" onClick={onClose} />
    <div ref={panel} className="command-search" role="dialog" aria-modal="true" aria-label="Search everything" data-testid="command-search">
      <header className="command-head">
        <p className="eyebrow">Search</p>
        <button type="button" className="close" aria-label="Close search" onClick={onClose}><span aria-hidden="true">×</span></button>
      </header>
      <input
        ref={input}
        className="search"
        aria-label="Search everything"
        maxLength={acquisition ? 160 : undefined}
        placeholder={distributed ? "Sites, brokers, conversations and workspaces" : "Property name, address or market"}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            if (!flat.length) return;
            const delta = event.key === "ArrowDown" ? 1 : -1;
            setActive((index + delta + flat.length) % flat.length);
            return;
          }
          if (event.key !== "Enter" || !current) return;
          event.preventDefault();
          choose(current);
        }}
      />
      <div className="command-results">
      <div className="layer-meta" role="status">
        {query.trim().length < 2 ? "Enter at least 2 characters." : status === "loading" ? "Searching all sources…" : status === "partial" && acquisition ? "Some search results are unavailable." : status === "partial" ? (any ? "Showing local results. Full search is unavailable." : "Full search is unavailable. No local matches.") : any ? `${any} results. ${current?.title || ""}` : ""}
      </div>
      {query.trim().length >= 2 && status === "partial" && <button type="button" className="text-link" onClick={() => setAttempt(value => value + 1)}>Retry search</button>}
      {query.trim().length >= 2 && status === "ready" && any === 0 ? <p className="layer-meta" data-testid="command-empty">No matches.</p> : null}
      {sections.map((section) => (
        <section key={section.label} data-testid={`command-group-${section.label.toLowerCase()}`}>
          <p className="eyebrow">{section.label}</p>
          {section.hits.map((item) => {
            const title = shown(item.title) || item.id;
            const meta = shown(item.detail) || [shown(item.site), shown(item.when)].filter(Boolean).join(" · ");
            const selected = item === current;
            return (
            <button
              key={`${section.label}-${item.id}`}
              type="button"
              className={selected ? "menu-item is-active" : "menu-item"}
              data-testid="command-hit"
              data-active={selected ? "true" : undefined}
              aria-current={selected ? "true" : undefined}
              onMouseMove={() => {
                const at = flat.indexOf(item);
                if (at >= 0) setActive(at);
              }}
              onClick={() => choose(item)}
            >
              <span className="hit-title">{title}</span>
              {meta ? <span className="hit-meta">{meta}</span> : null}
            </button>
            );
          })}
        </section>
      ))}
      </div>
    </div>
    </>,
    document.body,
  );
}
