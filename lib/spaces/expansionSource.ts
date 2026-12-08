import type { MapSpaceSite } from "./mapCatalog";
import type { Assessment } from "./options";

export type ExpansionSource = {
  id: string; name: string; market: string; mapped?: MapSpaceSite; assessment?: Assessment; current: boolean;
};

export type ExpansionQuery = {sources:Map<string,ExpansionSource>; id:string|null; after:string};
export function expansionPage({sources,id,after}:ExpansionQuery) {
  const sorted=[...sources.values()].filter(s=>id ? s.id===id : s.id>after).sort((a,b)=>a.id.localeCompare(b.id));
  const rows=sorted.slice(0,3);
  return {rows, total:id ? rows.length : sources.size, next:sorted.length>rows.length ? rows.at(-1)!.id : null};
}
