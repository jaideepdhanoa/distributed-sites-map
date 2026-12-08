import type { ActionRole } from "@/lib/actions/roles";
import { canReadFinancials } from "@/lib/agent/access";
import { isProtectedId } from "@/lib/protectedSite";
import { expansionUnavailable, reviewPipelineExpansion } from "@/lib/spaces/pipelineExpansion";
import type { ExpansionSource } from "@/lib/spaces/expansionSource";
import { spaceIdentity } from "@/lib/spaces/spaceIdentity";
import type { DealProps } from "@/lib/types";
import { unmappedCurrentChargingSite } from "../actions/charging";
import { loadMapDeals } from "./deals";

export async function readExpansionPage(params: URLSearchParams, role: ActionRole) {
  const id = params.get("site"), after = params.get("after") ?? "";
  if ((id !== null && (spaceIdentity(id)?.kind !== "pipeline" || isProtectedId(id))) ||
      (after && spaceIdentity(after)?.kind !== "pipeline"))
    return {status:400, body:{error:"Choose an active charging Pipeline site."}};
  const sources = new Map<string,ExpansionSource>();
  const financial = canReadFinancials(role);
  const deals = await loadMapDeals(role, financial, undefined, sources);
  const byId = new Map(deals.features.map(f => [f.properties?.deal_id, f.properties as DealProps | undefined]));
  const all = [...sources.values()].filter(s => !isProtectedId(s.id)).sort((a,b) => a.id.localeCompare(b.id));
  const remaining = id ? all.filter(s => s.id === id) : all.filter(s => s.id > after);
  if (id && !remaining.length) return {status:404,body:{error:"This site is outside the active charging Pipeline."}};
  const page = remaining.slice(0, 3);
  const rows = await Promise.all(page.map(async source => {
    const deal = byId.get(source.id);
    const currentReason = !source.current ? "Current outline edits or field observations are unavailable." :
      !source.mapped || !source.assessment ? "A reviewed, scaled parcel drawing is needed to compare charging areas." : "";
    const charging = !currentReason && financial ? deal?.charging ?? (!deal ? (await unmappedCurrentChargingSite(source.id))?.charging : undefined) : undefined;
    const review = currentReason ? expansionUnavailable(source.id, currentReason) : reviewPipelineExpansion(source.mapped!,source.assessment!,charging);
    return {name:source.name, market:source.market, ...review};
  }));
  return {status:200,body:{rows,total:id ? rows.length : all.length, next:!id && remaining.length > page.length ? page.at(-1)!.id : null}};
}
