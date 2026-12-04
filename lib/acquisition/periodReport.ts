import type { AcquisitionSite, AcquisitionDecision } from "./serverTypes";

export type PeriodDecision = AcquisitionDecision & { siteId: string; siteName: string; market: string };

// Select the recorded event, including subsequent reversals, from the inclusive UTC date window.
export function periodDecisions(sites: AcquisitionSite[], start: string, end: string, market: string): PeriodDecision[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end) || start > end) return [];
  return sites.filter(site => site.recordKind === "lead" && (!market || site.market === market))
    .flatMap(site => site.history.map(event => ({ ...event, siteId: site.id, siteName: site.name, market: site.market })))
    .filter(event => {
      const recorded = Date.parse(event.at);
      if (!Number.isFinite(recorded)) return false;
      const day = new Date(recorded).toISOString().slice(0,10);
      return day >= start && day <= end;
    }).sort((a,b) => Date.parse(b.at) - Date.parse(a.at) || b.version - a.version || a.siteId.localeCompare(b.siteId));
}

export function csvCell(value: string | number | null) {
  const raw = String(value ?? "");
  const text = typeof value === "string" && (/^[\s]*[=+@\-]/.test(raw) || /^[\n\r\t]/.test(raw)) ? "'" + raw : raw;
  return '"' + text.replaceAll('"', '""') + '"';
}

export function decisionReportCsv(events: PeriodDecision[]) {
  const columns = ["Site ID","Site name at export","Market at export","Recorded time","Revision","Reviewer","Decision","Reason","Owner","Next action","Due date"];
  return [columns, ...events.map(e => [e.siteId,e.siteName,e.market,e.at,e.version,e.actor,e.decision,e.reason,e.owner,e.nextStep,e.dueDate])]
    .map(row => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
