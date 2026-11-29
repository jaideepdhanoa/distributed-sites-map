"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { NdaChip } from "./NdaChip";
import { PhoneCards } from "./PhoneCards";
import { useNarrowList } from "./useNarrowList";
import { RowLinks } from "./RowLinks";
import SheetGrid from "./SheetGrid";
import { useListLayout } from "./useListLayout";
import { inMapArea, type MapArea } from "@/lib/geoFilter";
import { listScoreText } from "@/lib/keyNumbers";
import type { StoredScoreInput } from "@/lib/scoreDisplay";
import { CountyChip, LandPausedChip, ScoreCell, StageTypeCell, TypeChip } from "./ListLook";
import { ColumnPicker, EmptyShortlist, RowCheck, ShortlistSummary, SortControl, sharedStage } from "./ListChrome";
import { UNIVERSE_STAGE_LABEL } from "@/lib/listLook";
import { stageChipLabel } from "@/lib/chips";
import {
  allowedIds,
  defaultLayout,
  displayIds,
  phoneColumns,
  prepareRows,
  sortFromParam,
  type ListLayout,
  type SheetColumn,
} from "@/lib/listLayout";

export type ListRow = {
  id: string;
  site: string;
  type: string;
  city: string;
  stage: string;
  score: string;
  county?: string;
  countyNote?: string;
  stageGroup?: string;
  stageDetail?: string;
  universeOnly?: boolean;
  landPaused?: boolean;
  scoreInput?: StoredScoreInput | null;
  tier: string;
  spare: string;
  parcel?: string;
  drawnStalls?: number | null;
  grade: string;
  zoning: string;
  traffic: string;
  listed: string;
  lead: string;
  nda?: string;
  ndaId?: string;
  near?: string;
  nearShort?: string;
  address?: string;
  listingUrl?: string;
  folderUrl?: string;
  packageUrl?: string;
  lng?: number;
  lat?: number;
};

export const LIST_COLUMNS: { id: keyof Omit<ListRow, "id" | "lng" | "lat" | "nda" | "ndaId" | "near" | "nearShort" | "address" | "listingUrl" | "folderUrl" | "packageUrl" | "lead" | "tier" | "zoning" | "city">; label: string }[] = [
  { id: "site", label: "Site" },
  { id: "stage", label: "Stage / type" },
  { id: "county", label: "County check" },
  { id: "score", label: "Score" },
  { id: "spare", label: "Open land" },
  { id: "parcel", label: "Parcel area" },
  { id: "drawnStalls", label: "Drawn stalls (largest layout)" },
  { id: "grade", label: "Power" },
  { id: "traffic", label: "Traffic" },
  { id: "listed", label: "Listing" },
];

type ListColumnId = (typeof LIST_COLUMNS)[number]["id"];

export function listCsv(rows: ListRow[]) {
  const header = LIST_COLUMNS.map((column) => column.label);
  const lines = [
    header.join(","),
    ...rows.map((row) => LIST_COLUMNS.map((column) => `"${String(row[column.id] ?? "").replace(/"/g, "\"\"")}"`).join(",")),
  ];
  return lines.join("\n");
}

export default function ListView({
  title,
  rows,
  selectedId, initialSelection, onSelection, onScope,
  sort,
  onSort,
  onOpen,
  onShowMap,
  onExport,
  onCompare,
  note,
  signedIn = false,
  userId = "",
  sortQuery = null,
  mapArea = null,
  onClearArea,
  onDismiss,
}: {
  title: string;
  rows: ListRow[];
  initialSelection?: string[];
  onSelection?: (ids: string[]) => void;
  onScope?: (ids: string[], layout: ListLayout) => void;
  selectedId: string | null;
  sort: { id: string; desc: boolean };
  onSort: (id: ListColumnId | "", desc?: boolean) => void;
  onOpen: (id: string) => void;
  onShowMap: (id: string) => void;
  onExport: () => void;
  onCompare: (ids: string[]) => void;
  note?: string;
  signedIn?: boolean;
  userId?: string;
  sortQuery?: string | null;
  mapArea?: MapArea | null;
  onSearchArea?: () => void;
  onClearArea?: () => void;
  onDismiss?: () => void;
}) {
  const ids = LIST_COLUMNS.map((column) => column.id);
  const allowed = useMemo(() => allowedIds(ids, signedIn), [ids, signedIn]);
  const fallback = useMemo(() => defaultLayout(allowed), [allowed]);
  const { layout, update } = useListLayout({ surface: "universe", signedIn, userId, allowed, seed: null, fallback });
  const paneRef = useRef<HTMLDivElement>(null);
  const phone = useNarrowList(paneRef);
  const [moreOpen, setMoreOpen] = useState(false);
  const [picked, setPicked] = useState<string[]>(initialSelection || []);
  useEffect(() => { onSelection?.(picked); }, [picked, onSelection]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const sortOverride = sortFromParam(sortQuery === undefined ? `${sort.id}:${sort.desc ? "desc" : "asc"}` : sortQuery, allowed);
  const activeLayout: ListLayout = sortOverride === undefined ? layout : { ...layout, sort: sortOverride };
  const visible = displayIds(activeLayout, allowed, phone, phoneColumns("universe"));
  const columns: SheetColumn<ListRow>[] = visible.map((id) => ({
    id,
    label: LIST_COLUMNS.find((column) => column.id === id)?.label || id,
    text: (row) => shownText(row, id as ListColumnId, signedIn),
    customTip: id === "stage" || id === "score" || id === "county",
  }));
  const ordered = useMemo(() => {
    const scoped = mapArea ? rows.filter((row) => Number.isFinite(row.lng) && Number.isFinite(row.lat) && inMapArea(row.lng as number, row.lat as number, mapArea)) : rows;
    return prepareRows(scoped, columns, activeLayout, visible);
  }, [activeLayout, columns, mapArea, rows, visible]);

  const commonStage = sharedStage(ordered.map(row => row.universeOnly ? UNIVERSE_STAGE_LABEL : stageChipLabel(row.stage, row.stageGroup || "")));
  const visibleIds = ordered.map((row) => row.id);
  useEffect(() => { onScope?.(visibleIds, activeLayout); }, [visibleIds, activeLayout, onScope]);
  const pickedSet = new Set(picked.filter((id) => visibleIds.includes(id)));
  const allOn = visibleIds.length > 0 && visibleIds.every((id) => pickedSet.has(id));
  function toggleRow(id: string) {
    setPicked((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  }
  function toggleAll() {
    setPicked(allOn ? [] : visibleIds);
  }
  function toggleColumn(id: string) {
    if (id === "site") return;
    const hidden = activeLayout.hidden.includes(id)
      ? activeLayout.hidden.filter((item) => item !== id)
      : [...activeLayout.hidden, id];
    commit({ ...activeLayout, hidden, touched: true });
  }

  function commit(next: ListLayout) {
    update(next);
    const sortChanged = (next.sort?.id || "") !== (activeLayout.sort?.id || "") || Boolean(next.sort?.desc) !== Boolean(activeLayout.sort?.desc);
    if (sortChanged) onSort((next.sort?.id || "site") as ListColumnId, next.sort ? next.sort.desc : undefined);
  }

  return (
    <div ref={paneRef} className="list-pane pipeline-list" data-list-count={rows.length}>
      <ShortlistSummary title={title} count={ordered.length} commonStage={commonStage}>
        <div><span className="only-desktop">Listed</span><span className="only-mobile">Listed</span><strong>{ordered.filter((row) => /^yes/i.test(row.listed)).length.toLocaleString()}</strong></div>
        <div><span className="only-desktop">Land OK</span><span className="only-mobile">Land OK</span><strong>{ordered.filter((row) => row.county === "Land OK").length.toLocaleString()}</strong></div>
        <div><span className="only-desktop">Not reviewed</span><span className="only-mobile">Unchecked</span><strong>{ordered.filter((row) => row.county === "Unchecked").length.toLocaleString()}</strong></div>
        {signedIn && <div><span>Largest drawn layout</span><strong>{ordered.filter(row => (row.drawnStalls ?? 0) >= 4).length} of {ordered.length} with 4+ stalls</strong><small>{ordered.filter(row => row.drawnStalls == null).length} without a measured layout</small></div>}
      </ShortlistSummary>
      {note ? <p className="list-note" role="status">{note}</p> : null}
      <div className="list-bar">
        {mapArea ? <button type="button" className="chip removable only-desktop" onClick={onClearArea}>Map area</button> : null}
        <SortControl
          columns={visible.flatMap((id) => {
            const column = LIST_COLUMNS.find((item) => item.id === id);
            return column ? [{ id: column.id, label: column.label }] : [];
          })}
          sort={{ id: activeLayout.sort?.id || "site", desc: Boolean(activeLayout.sort?.desc) }}
          onChange={(id, desc) => commit({ ...activeLayout, sort: { id, desc }, touched: true })}
        />
        <ColumnPicker
          resetLabel="Universe default"
          columns={LIST_COLUMNS.map((column) => ({ id: column.id, label: column.label }))}
          hidden={activeLayout.hidden}
          onToggle={toggleColumn}
          onReset={() => update(defaultLayout(allowed))}
        />
        <button type="button" className="paper-btn only-desktop" onClick={() => downloadVisible(columns, ordered)}>Export CSV</button>
        <div className="more-wrap only-mobile">
          <button type="button" className="paper-btn" aria-expanded={moreOpen} aria-haspopup="menu" aria-label="More list actions" onClick={() => setMoreOpen((value) => !value)}>More</button>
          {moreOpen ? (
            <div className="menu" role="menu" aria-label="List actions">
              {<button type="button" className="menu-item" role="menuitem" onClick={() => { toggleAll(); setMoreOpen(false); }}>{allOn ? "Clear selection" : "Select all shown"}</button>}
              <button type="button" className="menu-item" role="menuitem" onClick={() => { setMoreOpen(false); downloadVisible(columns, ordered); }}>Export CSV</button>
              {mapArea ? <button type="button" className="menu-item" role="menuitem" onClick={() => { setMoreOpen(false); onClearArea?.(); }}>Clear area</button> : null}
            </div>
          ) : null}
        </div>
      </div>
      {!ordered.length && <EmptyShortlist
        clearFilters={Object.values(activeLayout.filters).some(Boolean) ? ()=>commit({...activeLayout,filters:{},touched:true}) : undefined}
        clearArea={mapArea ? onClearArea : undefined} />}
      {phone ? (
        <div className="list-scroll">
          <PhoneCards commonStage={commonStage} rows={ordered.map((row) => ({
            id: row.id,
            name: row.site || "—",
            address: row.address && row.address !== row.site ? row.address : row.city,
            stage: row.universeOnly ? UNIVERSE_STAGE_LABEL : stageChipLabel(row.stage, row.stageGroup || ""),
            chips: row.landPaused ? <LandPausedChip /> : row.county ? <CountyChip label={row.county} note={row.countyNote || ""} /> : null,
            facts: universeCardFacts(row, signedIn),
            selected: row.id === selectedId,
            check: <RowCheck label={`Select ${row.site || row.id}, ${row.address || row.id}`} checked={pickedSet.has(row.id)} onChange={() => toggleRow(row.id)} />,
            onOpen: () => onOpen(row.id),
          }))} />
        </div>
      ) : null}
      {phone ? null : <SheetGrid
        rows={ordered}
        rowId={(row) => row.id}
        columns={columns}
        layout={activeLayout}
        onLayout={commit}
        selectedId={selectedId}
        onOpen={onOpen}
        onClose={() => onDismiss?.()}
        scrollRef={scrollRef}
        headerExtra={(id) => id === "site" ? (
          <RowCheck label="Select all shown" checked={allOn} onChange={toggleAll} />
        ) : null}
        renderCell={(row, column) => column === "site" ? (
          <span className="site-name">
            <RowCheck label={`Select ${row.site || row.id}, ${row.address || row.id}`} checked={pickedSet.has(row.id)} onChange={() => toggleRow(row.id)} />
            <span className="site-title">
              <span className="site-name-text" title={row.site || row.id}>{row.site || "—"}</span>
              <span className="site-meta">
                {row.address && row.address !== row.site ? <span className="site-address" title={row.address}>{row.address}{row.city && !row.address.toLowerCase().includes(row.city.toLowerCase()) ? `, ${row.city}` : ""}</span> : row.city ? <span className="site-address" title={row.city}>{row.city}</span> : <span className="site-address" />}
                {row.near ? <span className="badge quiet near-chip" data-testid="near-chip" data-short={row.nearShort || row.near} title="Near means outside the service area, within the miles shown. More than 10 miles is a knock-out.">{row.near}</span> : null}
              </span>
            </span>
            <RowLinks listing={row.listingUrl} folder={row.folderUrl} packageHref={row.packageUrl} />
          </span>
        ) : column === "stage" ? (
          <StageTypeCell
            hideStage={Boolean(commonStage)}
            stage={row.stage}
            group={row.stageGroup || ""}
            detail={row.stageDetail}
            type={row.type}
            quiet={row.universeOnly}
            land={row.landPaused}
            extra={row.nda ? <NdaChip text={row.nda} deal={{ nda_id: row.ndaId }} /> : null}
          />
        ) : column === "county" ? (
          row.county ? <CountyChip label={row.county} note={row.countyNote || ""} /> : "—"
        ) : column === "score" ? (
          row.scoreInput ? <ScoreCell input={row.scoreInput} /> : shownText(row, "score", signedIn) || "—"
        ) : (
          shownText(row, column as ListColumnId, signedIn) || "—"
        )}
        trailing={(row) => (
          <button type="button" className="text-link" onClick={(event) => { event.stopPropagation(); onShowMap(row.id); }}>Show on map</button>
        )}
      />}
      {pickedSet.size > 0 && <div className="selection-bar" data-testid="selection-bar">
        <p>{pickedSet.size} selected{pickedSet.size < 2 ? " · Select one more to compare" : pickedSet.size > 4 ? " · Choose up to 4 to compare" : ""}</p>
        <button type="button" className="paper-btn" disabled={pickedSet.size < 2 || pickedSet.size > 4} onClick={() => onCompare([...pickedSet])}>Compare</button>
        <button type="button" className="text-link" onClick={() => setPicked([])}>Clear selection</button>
      </div>}
    </div>
  );
}

function downloadVisible(columns: SheetColumn<ListRow>[], rows: ListRow[]) {
  const header = columns.map((column) => column.label);
  const lines = [
    header.join(","),
    ...rows.map((row) => columns.map((column) => `"${column.text(row).replaceAll('"', '""')}"`).join(",")),
  ];
  const blob = new Blob([lines.join("\n")], { type: "text/csv" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = "list.csv";
  link.click();
}

export function listCellText(row: ListRow, id: ListColumnId, signedIn: boolean) {
  if (id === "drawnStalls") return row.drawnStalls == null ? "Unmeasured" : String(row.drawnStalls);
  if (id === "score") return listScoreText(row.score);
  if (id === "county") return row.county || "—";
  if (id === "stage") return row.universeOnly ? UNIVERSE_STAGE_LABEL : String(row.stage || "—");
  if (id === "listed" && !signedIn) return /^yes/i.test(row.listed) ? "Yes" : row.listed === "No" ? "No" : "—";
  return String(row[id] ?? "");
}

export function universeCardFacts(row: ListRow, signedIn: boolean): string[] {
  const listing = listCellText(row, "listed", signedIn);
  const spare = listCellText(row, "spare", signedIn);
  return [
    listing === "No" ? "Not listed" : listing === "Yes" ? "Listed" : listing && listing !== "—" ? "Listing · " + listing : "Listing unknown",
    signedIn && row.drawnStalls != null ? `${row.drawnStalls} stalls in largest drawn layout` : "",
    spare && spare !== "—" && spare !== "Not on file" ? "Spare land " + spare : "",
  ].filter(Boolean);
}

function shownText(row: ListRow, id: ListColumnId, signedIn: boolean) {
  return listCellText(row, id, signedIn);
}
