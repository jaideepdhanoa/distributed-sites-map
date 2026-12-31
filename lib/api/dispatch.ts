import * as acquisition from "./handlers/acquisition/workspace";
import * as acquisitionMap from "./handlers/acquisition/map";
import * as propertySearch from "./handlers/acquisition/property-search";
import * as propertyVerification from "./handlers/acquisition/verification";
import * as propertyLink from "./handlers/acquisition/property-link";
import * as projectReadings from "./handlers/acquisition/project-readings";
import * as depotDesk from "./handlers/acquisition/depot-desk";
import * as depotEnrollment from "./handlers/acquisition/depot-enrollment";
import * as depotDocuments from "./handlers/acquisition/depot-documents";
import * as propertyResearch from "./handlers/acquisition/property-research";
import * as propertyEvidence from "./handlers/acquisition/property-evidence";
import * as acquisitionLocation from "./handlers/acquisition/location";
import * as acquisitionPhotos from "./handlers/acquisition/photos";
import * as propertyPhotos from "./handlers/property-photos";
import * as tracker from "./handlers/acquisition/tracker";
import * as acquisitionCapacity from "./handlers/acquisition/capacity";
import * as acquisitionCases from "./handlers/acquisition/cases";
import * as acquisitionSurvey from "./handlers/acquisition/survey-revisions";
import * as acquisitionIdentity from "./handlers/acquisition/identity";
import * as acquisitionRagHistory from "./handlers/acquisition/rag-history";
import * as acquisitionHistory from "./handlers/acquisition/history";
import * as acquisitionPublication from "./handlers/acquisition/publication";
import * as acquisitionReport from "./handlers/acquisition/report";
import * as charging from "./handlers/actions/charging";
import * as loi from "./handlers/actions/loi";
import * as fieldVisits from "./handlers/actions/field-visits";
import * as decision from "@/lib/api/handlers/actions/comparison-decision";
import * as evidence from "@/lib/api/handlers/actions/comparison-evidence";
import * as work from "@/lib/api/handlers/actions/work";
import { notFound } from "next/navigation";
import type { NextRequest } from "next/server";
import * as accounts from "@/lib/api/handlers/actions/accounts";
import * as audit from "@/lib/api/handlers/actions/audit";
import * as exportsRoute from "@/lib/api/handlers/actions/exports";
import * as notes from "@/lib/api/handlers/actions/notes";
import * as notesId from "@/lib/api/handlers/actions/notes-id";
import * as notesReopen from "@/lib/api/handlers/actions/notes-reopen";
import * as notesResolve from "@/lib/api/handlers/actions/notes-resolve";
import * as status from "@/lib/api/handlers/actions/status";
import * as suggestions from "@/lib/api/handlers/actions/suggestions";
import * as suggestionsExport from "@/lib/api/handlers/actions/suggestions-export";
import * as suggestionsId from "@/lib/api/handlers/actions/suggestions-id";
import * as suggestionsDone from "@/lib/api/handlers/actions/suggestions-done";
import * as recommendations from "@/lib/api/handlers/actions/recommendations";
import * as recommendationsDismiss from "@/lib/api/handlers/actions/recommendations-dismiss";
import * as agentInbox from "@/lib/api/handlers/agent/inbox";
import * as agentSearch from "@/lib/api/handlers/agent/search";
import * as agentSite from "@/lib/api/handlers/agent/sites-id";
import * as cronSpaceReview from "@/lib/api/handlers/cron/space-review";
import * as cronPropertyResearch from "@/lib/api/handlers/cron/property-research";
import * as cronSearch from "@/lib/api/handlers/cron/search";
import * as cronAgentFeed from "@/lib/api/handlers/cron/agent-feed";
import * as cronStale from "@/lib/api/handlers/cron/stale";
import * as search from "@/lib/api/handlers/search";
import * as agentInboxAck from "@/lib/api/handlers/agent/inbox-ack";
import * as agentInboxRecommendation from "@/lib/api/handlers/agent/inbox-recommendation";
import * as ask from "@/lib/api/handlers/ask";
import * as askStatus from "@/lib/api/handlers/ask-status";
import * as changes from "@/lib/api/handlers/changes";
import * as views from "@/lib/api/handlers/actions/views";
import * as viewsId from "@/lib/api/handlers/actions/views-id";
import * as digest from "@/lib/api/handlers/alerts/digest";
import * as flush from "@/lib/api/handlers/alerts/flush";
import * as alertFlushCron from "@/lib/api/handlers/cron/alert-flush";
import * as parcelReconciliation from "@/lib/api/handlers/cron/verify-parcel-points";
import * as workbookSyncCron from "@/lib/api/handlers/cron/workbook-sync";
import * as preferences from "@/lib/api/handlers/alerts/preferences";
import * as alertTest from "@/lib/api/handlers/alerts/test";
import { previewDatabaseWriteResponse } from "@/lib/preview/block";
import { previewPointsAtProduction } from "@/lib/preview/safety";
import { primeSnapshot, SnapshotUnavailable } from "@/lib/snapshot/read";
import * as areas from "@/lib/api/handlers/data/areas";
import * as deals from "@/lib/api/handlers/data/deals";
import * as depots from "@/lib/api/handlers/data/depots";
import * as financialsId from "@/lib/api/handlers/data/financials-id";
import * as comms from "@/lib/api/handlers/data/comms";
import * as nda from "@/lib/api/handlers/data/nda";
import * as openLoops from "@/lib/api/handlers/data/open-loops";
import * as funnel from "@/lib/api/handlers/data/funnel";
import * as grid from "@/lib/api/handlers/data/grid";
import * as parcels from "@/lib/api/handlers/data/parcels";
import * as revalidate from "@/lib/api/handlers/data/revalidate";
import * as sites from "@/lib/api/handlers/data/sites";
import * as sitesId from "@/lib/api/handlers/data/sites-id";
import * as selectionReview from "@/lib/api/handlers/data/selection-review";
import * as spaceOptions from "@/lib/api/handlers/data/space-options";
import * as spaces from "@/lib/api/handlers/data/spaces";
import * as timeline from "@/lib/api/handlers/data/timeline";
import * as timelineSummary from "@/lib/api/handlers/data/timeline-summary";
import * as unscreened from "@/lib/api/handlers/data/unscreened";
import * as login from "@/lib/api/handlers/login";
import * as logout from "@/lib/api/handlers/logout";
import * as listLayout from "@/lib/api/handlers/list/layout";
import * as me from "@/lib/api/handlers/me";
import * as queue from "@/lib/api/handlers/queue";
import * as queueFlag from "@/lib/api/handlers/queue/flag";
import * as queueFollow from "@/lib/api/handlers/queue/follow";
import * as queueMentions from "@/lib/api/handlers/queue/mentions";
import * as queueSnooze from "@/lib/api/handlers/queue/snooze";

type Handler = (
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) => Promise<Response> | Response;

type Segment = string | ":id";

export type ApiRoute = {
  path: string;
  parts: Segment[];
  methods: Record<string, Handler>;
};

function route(path: string, methods: Record<string, Handler>): ApiRoute {
  // The catch-all lives at app/api/[...route], so params omit the leading "api".
  return {
    path,
    parts: path.split("/").filter(Boolean).slice(1).map((part) => (part === ":id" ? ":id" : part)),
    methods,
  };
}

// Static siblings of a :id segment are listed first so they are not captured as ids.
export const apiRoutes: ApiRoute[] = [
  route("/api/acquisition", { GET: acquisition.GET }),
  route("/api/acquisition/map", { GET: acquisitionMap.GET }),
  route("/api/acquisition/property-search", { GET: propertySearch.GET }),
  route("/api/acquisition/verification", { GET: propertyVerification.GET, POST: propertyVerification.POST }),
  route("/api/acquisition/property-link", { GET: propertyLink.GET, POST: propertyLink.POST }),
  route("/api/acquisition/project-readings", { GET: projectReadings.GET, POST: projectReadings.POST }),
  route("/api/acquisition/depot-desk-research", { POST: depotDesk.POST }),
  route("/api/acquisition/depot-document-enrollment", { GET: depotEnrollment.GET, POST: depotEnrollment.POST }),
  route("/api/acquisition/depot-documents", { GET: depotDocuments.GET }),
  route("/api/acquisition/depot-document-page", { GET: depotDocuments.page }),
  route("/api/acquisition/depot-document-jobs", { GET: depotDocuments.status, POST: depotDocuments.jobs }),
  route("/api/acquisition/property-research", { GET: propertyResearch.GET }),
  route("/api/acquisition/property-evidence", { GET: propertyEvidence.GET }),
  route("/api/acquisition/location", { GET: acquisitionLocation.GET, POST: acquisitionLocation.POST }),
  route("/api/property-photos", { GET: propertyPhotos.GET, POST: propertyPhotos.POST }),
  route("/api/acquisition/photos", { GET: acquisitionPhotos.GET, POST: acquisitionPhotos.POST }),
  route("/api/cron/property-research", { GET: cronPropertyResearch.GET }),
  route("/api/cron/acquisition-location", { GET: acquisitionLocation.cron }),
  route("/api/acquisition/detail", { GET: acquisition.detail }),
  route("/api/acquisition/import", { GET: acquisition.importStatus, POST: acquisition.importRecords }),
  route("/api/acquisition/evidence", { POST: acquisition.evidence }),
  route("/api/acquisition/decision", { POST: acquisition.review }),
  route("/api/acquisition/tracker", { GET: tracker.GET, POST: tracker.POST }),
  route("/api/acquisition/capacity", { GET: acquisitionCapacity.GET, POST: acquisitionCapacity.POST }),
  route("/api/acquisition/cases", { GET: acquisitionCases.GET, POST: acquisitionCases.POST }),
  route("/api/acquisition/survey-revisions", { GET: acquisitionSurvey.GET, POST: acquisitionSurvey.POST }),
  route("/api/acquisition/identity", { GET: acquisitionIdentity.GET, POST: acquisitionIdentity.POST }),
  route("/api/acquisition/rag-history", { GET: acquisitionRagHistory.GET }),
  route("/api/acquisition/history", { GET: acquisitionHistory.GET }),
  route("/api/acquisition/publication", { GET: acquisitionPublication.GET, POST: acquisitionPublication.POST }),
  route("/api/acquisition/report", { GET: acquisitionReport.GET }),
  route("/api/actions/accounts", { GET: accounts.GET as Handler }),
  route("/api/actions/audit", { GET: audit.GET as Handler }),
  route("/api/actions/exports", { POST: exportsRoute.POST as Handler }),
  route("/api/actions/notes/:id/reopen", { POST: notesReopen.POST as Handler }),
  route("/api/actions/notes/:id/resolve", { POST: notesResolve.POST as Handler }),
  route("/api/actions/notes/:id", { PATCH: notesId.PATCH as Handler, DELETE: notesId.DELETE as Handler }),
  route("/api/actions/field-visits", { GET: fieldVisits.GET, POST: fieldVisits.POST }),
  route("/api/actions/charging", { GET: charging.GET as Handler, POST: charging.POST as Handler }),
  route("/api/loi", { GET: loi.GET, POST: loi.POST }),
  route("/api/actions/comparison-decision", { GET: decision.GET as Handler, POST: decision.POST as Handler }),
  route("/api/actions/comparison-evidence", { GET: evidence.GET as Handler, POST: evidence.POST as Handler }),
  route("/api/actions/work", { GET: work.GET as Handler }),
  route("/api/actions/notes", { GET: notes.GET as Handler, POST: notes.POST as Handler }),
  route("/api/actions/status", { GET: status.GET as Handler }),
  route("/api/actions/suggestions/export", { GET: suggestionsExport.GET as Handler }),
  route("/api/actions/suggestions/:id/done", { POST: suggestionsDone.POST as Handler }),
  route("/api/actions/suggestions/:id", { POST: suggestionsId.POST as Handler, PATCH: suggestionsId.PATCH as Handler }),
  route("/api/actions/suggestions", { GET: suggestions.GET as Handler, POST: suggestions.POST as Handler }),
  route("/api/actions/recommendations/:id/dismiss", { POST: recommendationsDismiss.POST as Handler }),
  route("/api/actions/recommendations", { GET: recommendations.GET as Handler }),
  route("/api/actions/views/:id", { DELETE: viewsId.DELETE as Handler }),
  route("/api/actions/views", { GET: views.GET as Handler, POST: views.POST as Handler }),
  route("/api/agent/inbox/ack", { POST: agentInboxAck.POST as Handler }),
  route("/api/agent/search", { GET: agentSearch.GET as Handler }),
  route("/api/agent/sites/:id", { GET: agentSite.GET as Handler }),
  route("/api/agent/inbox/:id/recommendation", { POST: agentInboxRecommendation.POST as Handler }),
  route("/api/agent/inbox", { GET: agentInbox.GET as Handler }),
  route("/api/alerts/digest", { GET: digest.GET as Handler }),
  route("/api/alerts/flush", { GET: flush.GET as Handler, POST: flush.POST as Handler }),
  route("/api/cron/alert-flush", { GET: alertFlushCron.GET as Handler }),
  route("/api/cron/workbook-sync", { GET: workbookSyncCron.GET as Handler, POST: parcelReconciliation.POST as Handler }),
  route("/api/alerts/preferences", { GET: preferences.GET as Handler, PUT: preferences.PUT as Handler }),
  route("/api/alerts/test", { POST: alertTest.POST as Handler }),
  route("/api/data/areas", { GET: areas.GET as Handler }),
  route("/api/data/deals", { GET: deals.GET as Handler }),
  route("/api/data/depots", { GET: depots.GET as Handler }),
  route("/api/data/financials/:id", { GET: financialsId.GET as Handler }),
  route("/api/data/comms", { GET: comms.GET as Handler }),
  route("/api/data/nda", { GET: nda.GET as Handler }),
  route("/api/data/open-loops", { GET: openLoops.GET as Handler }),
  route("/api/data/funnel", { GET: funnel.GET as Handler }),
  route("/api/data/grid", { GET: grid.GET as Handler }),
  route("/api/data/parcels", { GET: parcels.GET as Handler }),
  route("/api/data/revalidate", { POST: revalidate.POST as Handler }),
  route("/api/data/sites/:id", { GET: sitesId.GET as Handler }),
  route("/api/data/sites", { GET: sites.GET as Handler }),
  route("/api/data/selection-review", { GET: selectionReview.GET as Handler }),
  route("/api/data/space-options", { GET: spaceOptions.GET as Handler, POST: spaceOptions.POST as Handler }),
  route("/api/data/spaces", { GET: spaces.GET as Handler }),
  route("/api/data/timeline/summary", { GET: timelineSummary.GET as Handler }),
  route("/api/data/timeline", { GET: timeline.GET as Handler }),
  route("/api/data/unscreened", { GET: unscreened.GET as Handler }),
  route("/api/cron/space-review", { GET: cronSpaceReview.GET as Handler }),
  route("/api/cron/search", { GET: cronSearch.GET as Handler }),
  route("/api/cron/agent-feed", { GET: cronAgentFeed.GET as Handler }),
  route("/api/cron/stale", { GET: cronStale.GET as Handler }),
  route("/api/search", { GET: search.GET as Handler }),
  route("/api/ask/status", { GET: askStatus.GET as Handler }),
  route("/api/ask", { POST: ask.POST as Handler }),
  route("/api/changes", { POST: changes.POST as Handler }),
  route("/api/list/layout", { GET: listLayout.GET as Handler, PUT: listLayout.PUT as Handler }),
  route("/api/login", { POST: login.POST as Handler }),
  route("/api/logout", { POST: logout.POST as Handler }),
  route("/api/me", { GET: me.GET as Handler }),
  route("/api/queue/flag", { POST: queueFlag.POST as Handler }),
  route("/api/queue/follow", { GET: queueFollow.GET as Handler, POST: queueFollow.POST as Handler }),
  route("/api/queue/mentions", { POST: queueMentions.POST as Handler }),
  route("/api/queue/snooze", { POST: queueSnooze.POST as Handler }),
  route("/api/queue", { GET: queue.GET as Handler, POST: queue.POST as Handler }),
];

function findRoute(parts: string[]): { route: ApiRoute; id: string } | null {
  for (const candidate of apiRoutes) {
    if (candidate.parts.length !== parts.length) continue;
    let id = "";
    let matched = true;
    for (let index = 0; index < candidate.parts.length; index += 1) {
      const want = candidate.parts[index];
      if (want === ":id") id = parts[index];
      else if (want !== parts[index]) {
        matched = false;
        break;
      }
    }
    if (matched) return { route: candidate, id };
  }
  return null;
}

// Same Allow list Next generates when a route file exports only these methods.
export function allowHeader(methods: string[]): string {
  const allow = new Set<string>(["OPTIONS", ...methods]);
  if (methods.includes("GET")) allow.add("HEAD");
  return [...allow].sort().join(", ");
}

function methodNotAllowed(): Response {
  return new Response(null, { status: 405 });
}

export function blocksPreviewWrite(method: string, parts: string[]): boolean {
  if (!previewPointsAtProduction()) return false;
  // The list layout handler answers 200 and keeps the browser layout.
  if (parts[0] === "list" && parts[1] === "layout") return false;
  if (method === "POST" || method === "PUT" || method === "PATCH" || method === "DELETE") return true;
  if (method !== "GET") return false;
  if (parts[0] === "cron") return true;
  return parts[0] === "alerts" && (parts[1] === "digest" || parts[1] === "flush");
}

export async function dispatch(method: string, request: NextRequest, parts: string[]): Promise<Response> {
  const found = findRoute(parts);
  if (!found) notFound();
  if (blocksPreviewWrite(method, parts)) {
    const blocked = previewDatabaseWriteResponse();
    if (blocked) return blocked;
  }
  // Refreshing the cache must not read the snapshot it is about to drop.
  // Cron dispatch only talks to GitHub. A snapshot read must not block it.
  const skipPrime = (parts[0] === "data" && parts[1] === "revalidate") ||
    ["cron", "acquisition", "property-photos", "me", "login", "logout"].includes(parts[0]);
  if (method !== "OPTIONS" && !skipPrime) await primeSnapshot();
  if (method === "OPTIONS") {
    return new Response(null, { status: 204, headers: { Allow: allowHeader(Object.keys(found.route.methods)) } });
  }
  const handler = found.route.methods[method];
  if (!handler) return methodNotAllowed();
  try {
    return await handler(request, { params: Promise.resolve({ id: found.id }) });
  } catch (err) {
    if (err instanceof SnapshotUnavailable) {
      return Response.json({ error: err.message }, { status: 503, headers: { "Cache-Control": "private, no-store", "Retry-After": "60" } });
    }
    throw err;
  }
}
