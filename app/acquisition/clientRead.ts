import type { AcquisitionSite } from "@/lib/acquisition/serverTypes";

interface QueuePage {
  canReadPrivateSources: boolean;
  canDecide: boolean;
  canManageSources: boolean;
  canAddEvidence: boolean;
  sites: AcquisitionSite[];
  nextCursor: string | null;
}

async function getPage<T>(url:string, signal:AbortSignal):Promise<T> {
  const response = await fetch(url,{cache:"no-store",signal});
  if (response.status === 401 || response.status === 403) {
    const error = new Error(response.status === 401 ? "Sign in again to open acquisition." : "Your account cannot access these acquisition records.");
    error.name = "AccessError";
    throw error;
  }
  if (!response.ok) throw Error("The acquisition records could not be loaded.");
  return response.json() as Promise<T>;
}

export function loadAcquisitionPage(cursor:string|null,signal:AbortSignal,siteId?:string) {
  const query = new URLSearchParams({pageSize:"25"});
  if (cursor) query.set("cursor",cursor);
  if (siteId) query.set("siteId",siteId);
  return getPage<QueuePage>("/api/acquisition?"+query,signal);
}

type SiteHistory = Pick<AcquisitionSite,"sources"|"history">;
interface HistoryPage extends SiteHistory {
  siteId:string;
  version:number;
  nextCursor:number|null;
}

export async function loadSourceHistory(siteId:string,version:number,signal:AbortSignal):Promise<SiteHistory> {
  const sources:AcquisitionSite["sources"] = [];
  const history:AcquisitionSite["history"] = [];
  const cursors = new Set<number>();
  let cursor:number|null = null;
  do {
    const query = new URLSearchParams({siteId,pageSize:"10"});
    if (cursor !== null) query.set("cursor",String(cursor));
    const page = await getPage<HistoryPage>("/api/acquisition/detail?"+query,signal);
    if (page.siteId !== siteId || page.version !== version) {
      const error = Error("The property changed. Loading the latest record.");
      error.name="VersionError";
      throw error;
    }
    sources.push(...page.sources);
    history.push(...page.history);
    cursor = page.nextCursor ?? null;
    if (cursor !== null && cursors.has(cursor)) throw Error("The next history page could not be verified.");
    if (cursor !== null) cursors.add(cursor);
  } while (cursor !== null);
  return {sources,history};
}
