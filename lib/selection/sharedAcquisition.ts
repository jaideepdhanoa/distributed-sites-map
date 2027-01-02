import { csvCell } from "../acquisition/periodReport";
import { publishedCost } from "../charging/costPerCharge";
import { workingForExport } from "../charging/workingLayout";
import { workingDrawingHref } from "../spaces/reviewLink";
import type { SelectionRow } from "./screen";
import { siteDeepLink } from "./visitRecordLink";
import { higherCostBasis, higherCostBasisCell } from "./higherCostBasis";
import { isActiveChargingVisit } from "./visitShortlist";

/** The review order and commercial assumptions are filed against a specific drawing.
 * The current charging summary is the only source of published costs for that drawing. */
export function sharedAcquisitionRows(rows: readonly SelectionRow[], params: URLSearchParams) {
  const market = params.get("market");
  const search = params.get("q")?.trim().toLowerCase();
  const scope = params.has("scope") ? new Set(params.get("scope")?.split("|")) : null;
  return rows.flatMap(row => {
    const working = workingForExport(row);
    const filed = working ?? row.review?.workingLayout;
    if (!filed || !isActiveChargingVisit(row) || (scope && !scope.has(row.id)) || (market && row.city !== market)) return [];
    if (search && ![row.id, row.name, row.review?.name, row.city].join(" ").toLowerCase().includes(search)) return [];
    const name = row.review?.name ?? row.name;
    const status = working?.status ?? "needs-review";
    const reason = working?.reason ?? "The filed acquisition layout needs a current charging assessment.";
    const siteUrl = row.hasRecord || row.mapped
      ? "/?" + new URLSearchParams({funnel:"pipeline", site:row.id, city:row.city, sheet:"full"})
      : "/site-review/" + encodeURIComponent(row.id);
    return [{row, filed, working, name, status, reason, siteUrl}];
  }).sort((a,b) => a.filed.order - b.filed.order || a.row.id.localeCompare(b.row.id));
}

const cents = (value: number | null | undefined) => value == null || !Number.isFinite(value) ? null : Number(publishedCost(value));
export function sharedAcquisitionTable(rows: readonly SelectionRow[], url: URL) {
  const header = ["Review order","Site ID","Market","Site","Site URL","Drawing URL","Footprint ID","Filed stalls","Drawn stalls","Fit status","Status",
    "Modeled purchase price","Base utility allowance","Higher utility allowance","Base cost per charge","Higher cost per charge","Higher cost basis","Depot benchmark",
    "Annual retained cash","Conversion works","Annual displaced income","Layout condition","Review note","Reviewed on","Drawing revision",
    "Drawing areas","Source URL","Visit hold","Supported stalls"];
  const data = sharedAcquisitionRows(rows,url.searchParams).map(({row,filed,working,name,status,reason}) => {
    const priced = working?.status === "priced" ? working : undefined;
    return [filed.order,row.id,row.city,name,siteDeepLink(row.id),
      working?.drawingAvailable ? new URL(workingDrawingHref(row.id,filed.mixId,undefined,working.layoutRevision),url.origin).href : null,
      filed.mixId,filed.stalls,working?.drawingAvailable ? filed.stalls : null,working?.support,status,filed.price,filed.baseUtility,filed.higherUtility,
      cents(priced?.baseCost),cents(priced?.higherCost),higherCostBasis(priced),cents(priced?.benchmark),filed.retainedCash,filed.conversionCost,filed.annualDisplaced,
      filed.condition,reason,filed.asOf,working?.layoutRevision,working?.parts.map(p => p.area+" ("+p.stalls+")").join(" · "),
      filed.source,row.visitHold,working?.supportedStalls];
  });
  return {header, rows:data.map(line => line.map(value => value ?? null))};
}

export function sharedAcquisitionCsv(rows: readonly SelectionRow[], url: URL) {
  const table = sharedAcquisitionTable(rows,url);
  const basisColumn = table.header.indexOf("Higher cost basis");
  return "\uFEFF"+[table.header,...table.rows].map(line => line.map((cell,i) => i === basisColumn ? higherCostBasisCell(cell, csvCell) : csvCell(cell)).join(",")).join("\r\n")+"\r\n";
}
