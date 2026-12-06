import type { Sql } from "../actions/db";
import { researchReferralIdentities } from "./propertyLink";
import type { PropertyLinkCatalog } from "./propertyLinkCatalog";

type Link = {kind:"link"; leftId:string;rightId:string;leftDigest:string;rightDigest:string;target:string};
type Pair = {kind:"same_place"|"distinct";leftId:string;rightId:string;leftDigest:string|null;rightDigest:string|null;target:null};

export type ResearchPropertyIdentity = {
  placeId:string; memberIds:string[]; distributedSiteId:string|null; needsReview:boolean;
};

// Start with the historical candidates reachable from this referral. The SQL
// graph establishes which evidence needs checking, never authority to share it.
const identityEdges = `WITH RECURSIVE
  pairs AS (
    SELECT DISTINCT ON(left_site,right_site) r.* FROM acq_identity_reviews r
    ORDER BY left_site,right_site,revision DESC
  ), links AS (
    SELECT DISTINCT ON(acquisition_site_id) l.* FROM acq_property_links l
    ORDER BY acquisition_site_id,revision DESC
  ), edges(a,b) AS (
    SELECT left_site,right_site FROM pairs WHERE relation='same_place'
    UNION ALL SELECT acquisition_site_id,place_id FROM links WHERE action='link'
  ), connected(id) AS (
    SELECT $1::uuid UNION
    SELECT CASE WHEN e.a=c.id THEN e.b ELSE e.a END FROM connected c JOIN edges e ON c.id IN(e.a,e.b)
  )
  SELECT relation AS kind,left_site AS "leftId",right_site AS "rightId",
    to_jsonb(p)->>'left_identity_digest' AS "leftDigest",to_jsonb(p)->>'right_identity_digest' AS "rightDigest",NULL::text AS target
  FROM pairs p WHERE relation IN ('same_place','distinct') AND left_site IN(SELECT id FROM connected) AND right_site IN(SELECT id FROM connected)
  UNION ALL SELECT 'link',acquisition_site_id,place_id,referral_digest,identity_digest,distributed_site_id
  FROM links WHERE action='link' AND acquisition_site_id IN(SELECT id FROM connected)`;

function connect(neighbours:Map<string,Set<string>>,a:string,b:string) {
  for (const [id,other] of [[a,b],[b,a]]) {
    if (!neighbours.has(id)) neighbours.set(id,new Set());
    neighbours.get(id)!.add(other);
  }
}

/** Internal, private identity. Never send membership to a summary or scoped source reader. */
export async function resolveResearchProperty(sql:Sql,siteId:string,catalog:PropertyLinkCatalog|null):Promise<ResearchPropertyIdentity> {
  const {rows:edges}=await sql.query<Link|Pair>(identityEdges,[siteId]);
  const native = (needsReview=false):ResearchPropertyIdentity=>({placeId:siteId,memberIds:[siteId],distributedSiteId:null,needsReview});
  if (!edges.length) return native();
  if (!catalog && edges.some(edge=>edge.kind==="link")) return native(true);
  const ids=new Set([siteId]);
  for (const edge of edges) {
    ids.add(edge.leftId);
    if (edge.kind!=="link") ids.add(edge.rightId);
  }
  const referrals=await researchReferralIdentities(sql,[...ids]);
  const active=new Map(referrals.filter(row=>row.eligible).map(row=>[row.id,row.digest]));
  if (!active.has(siteId)) return native();
  const neighbours=new Map<string,Set<string>>();
  const validLinks:Link[]=[];
  const stale=new Set<string>();
  for (const edge of edges) {
    if (edge.kind==="distinct") continue;
    const right=edge.kind==="link" ? catalog?.targets.get(edge.target)?.identityDigest : active.get(edge.rightId);
    if (edge.leftDigest && active.get(edge.leftId)===edge.leftDigest && right && right===edge.rightDigest) {
      connect(neighbours,edge.leftId,edge.rightId);
      if (edge.kind==="link") validLinks.push(edge);
    } else {
      stale.add(edge.leftId);
      if (edge.kind==="same_place") stale.add(edge.rightId);
    }
  }
  const members=new Set([siteId]);
  for (const id of members) for (const other of neighbours.get(id) ?? []) members.add(other);
  const links=validLinks.filter(link=>members.has(link.leftId));
  const places=new Set(links.map(link=>link.rightId));
  // Contradictory reviewer decisions or two distinct confirmed physical anchors
  // require human reconciliation before this group can reuse any evidence.
  if (places.size>1 || edges.some(edge=>edge.kind==="distinct" && members.has(edge.leftId) && members.has(edge.rightId))) return native(true);
  const memberIds=referrals.filter(row=>members.has(row.id)).map(row=>row.id);
  const targets=[...new Set(links.map(link=>link.target))].sort();
  const deals=targets.filter(target=>catalog?.targets.get(target)?.target.universeId!==target);
  const anchor=targets.map(target=>catalog?.targets.get(target)?.anchor).find(id=>id && targets.includes(id));
  const distributedSiteId=deals.length===1 ? deals[0] : anchor ?? (targets.length===1 ? targets[0] : null);
  return {placeId:links[0]?.rightId ?? memberIds[0],memberIds,distributedSiteId,needsReview:memberIds.some(id=>stale.has(id))};
}
