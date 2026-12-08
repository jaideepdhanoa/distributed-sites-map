import type { ActionRole } from "@/lib/actions/roles";
import { canReadFinancials } from "@/lib/agent/access";
import { isProtectedId } from "@/lib/protectedSite";
import { expansionUnavailable, reviewPipelineExpansion } from "@/lib/spaces/pipelineExpansion";
import { expansionPage, type ExpansionQuery } from "@/lib/spaces/expansionSource";
import { spaceIdentity } from "@/lib/spaces/spaceIdentity";
import type { DealProps } from "@/lib/types";
import { unmappedCurrentChargingSite } from "../actions/charging";
import { loadMapDeals } from "./deals";

export async function readExpansionPage(params: URLSearchParams, role: ActionRole) {
  const id = params.get("site"), after = params.get("after") ?? "";
  if ((id !== null && (spaceIdentity(id)?.kind !== "pipeline" || isProtectedId(id))) ||
      (after && spaceIdentity(after)?.kind !== "pipeline"))
    return {status:400, body:{error:"Choose an active charging Pipeline site."}};
  const query:ExpansionQuery={id,after,sources:new Map()};
  const financial = canReadFinancials(role);
  const deals = await loadMapDeals(role, financial, undefined, query);
  const byId = new Map(deals.features.map(f => [f.properties?.deal_id, f.properties as DealProps | undefined]));
  const page=expansionPage(query);
  if (id && !page.total) return {status:404,body:{error:"This site is outside the active charging Pipeline."}};
  const rows = await Promise.all(page.rows.map(async source => {
    const deal = byId.get(source.id);
    const currentReason = !source.current ? "Current outline edits or field observations are unavailable." :
      !source.mapped || !source.assessment ? "A reviewed, scaled parcel drawing is needed to compare charging areas." : "";
    const charging = !currentReason && financial ? deal?.charging ?? (!deal ? (await unmappedCurrentChargingSite(source.id))?.charging : undefined) : undefined;
    const review = currentReason ? expansionUnavailable(source.id, currentReason) : reviewPipelineExpansion(source.mapped!,source.assessment!,charging);
    return {name:source.name, market:source.market, ...review};
  }));
  return {status:200,body:{rows,total:page.total, next:page.next}};
}
