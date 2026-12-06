import { createHash } from "node:crypto";
import { z } from "zod";
import type { Sql } from "../actions/db";
import { InputError } from "../actions/text";
import { matchHint } from "./identityCandidates";
import { mapPin } from "./location";
import { sourceStreetAddresses } from "./sourceStreetAddresses";
import { isDistributedTargetId, type PropertyLinkCatalog, type PropertyLinkTarget } from "./propertyLinkCatalog";
import { withAcquisitionReceipt } from "./serverStore";

const revision = z.number().int().min(0).max(2147483646);
const version = z.number().int().min(1).max(2147483647);
export const acquisitionPropertyId = z.uuid().transform(id => id.toLowerCase());
export const distributedPropertyId = z.string().max(80).refine(isDistributedTargetId);
const reviewFields = {
  siteId: acquisitionPropertyId, siteVersion: version, expectedRevision: revision,
  reason: z.string().trim().min(1).max(2000).refine(s => !s.includes("\0")),
};
export const propertyLinkCommand = z.discriminatedUnion("action",[
  z.strictObject({...reviewFields,action:z.literal("link"),distributedSiteId:distributedPropertyId,distributedVersion:version}),
  z.strictObject({...reviewFields,action:z.literal("unlink"),distributedSiteId:distributedPropertyId.optional(),distributedVersion:version.optional()}),
]).refine(cmd=>Boolean(cmd.distributedSiteId)===Boolean(cmd.distributedVersion));
type Command = z.infer<typeof propertyLinkCommand>;
type Referral = { id: string; version: number; recordKind: "lead"|"unresolved"|"example"; name: string; address: string | null; market: string; identities:{address:string|null;market:string;name:string;sourceUrl:string|null;sourceText?:string;facts:Record<string,string>|null}[] };
type Event = {
  distributedSiteId: string; distributedVersion: number; action: "link"|"unlink"; revision: number; placeId: string;
  identityDigest: string; referralDigest: string; reason: string; actor: string; at: string;
};
const eventColumns = `distributed_site_id AS "distributedSiteId", distributed_version AS "distributedVersion", action,revision,
  place_id AS "placeId",identity_digest AS "identityDigest",referral_digest AS "referralDigest",reason,actor,recorded_at AS at`;
const sourceIdentity = `JOIN LATERAL (
  SELECT jsonb_agg(o.payload ORDER BY (s.source_system<>'manual') DESC,s.current_source_at DESC,o.site_version DESC)->0 AS primary,
    jsonb_agg(jsonb_build_object('address',o.payload->>'address','market',o.payload->>'market','name',o.payload->>'siteName',
      'sourceUrl',o.payload->>'sourceUrl','sourceText',o.payload->>'sourceText','facts',o.payload->'facts')
      ORDER BY s.source_system,s.source_key) AS identities
  FROM acq_sources s JOIN acq_observations o USING(source_system,source_key)
  WHERE s.site_id=p.id AND o.revision=s.current_revision
) source ON source.primary IS NOT NULL`;
const referralColumns = `p.id,p.version,source.primary->>'recordKind' AS "recordKind",source.primary->>'siteName' AS name,
  source.primary->>'address' AS address,source.primary->>'market' AS market,source.identities`;

function referralDigest(site: Pick<Referral,"identities">) {
  // A changed parcel, address, suite, or map pin reopens verification. An
  // additional power reading or repeated copy of the same address does not.
  const normal = (s:string|null|undefined) => (s ?? "").normalize("NFKC").trim().replace(/\s+/g," ").toLowerCase();
  const locations = new Set<string>(), labels = new Set<string>();
  for (const row of site.identities) {
    const market = normal(row.market);
    labels.add(JSON.stringify([market,normal(row.name)]));
    if (row.address) locations.add(JSON.stringify([market,"address",normal(row.address)]));
    for (const address of sourceStreetAddresses({siteName:row.name,sourceUrl:row.sourceUrl,sourceText:row.sourceText,facts:row.facts ?? {}})) {
      locations.add(JSON.stringify([market,"address",normal(address)]));
    }
    const pin = row.sourceUrl && mapPin(row.sourceUrl);
    if (pin) locations.add(JSON.stringify([market,"map pin",pin.latitude,pin.longitude]));
    for (const [key,value] of Object.entries(row.facts ?? {})) {
      const field = normal(key).replace(/[_-]+/g," ");
      if (/parcel|assessor|folio|^apn|coordinate|^lat(?:itude|\/l[nog]+)?$|^lon(?:gitude)?$|^lng$|^(?:google )?maps?(?: link| url)?$|^suite(?: number)?$|^unit(?: number)?$|^building(?: number)?$|^(?:offered |listed )?premises$|^offered area$/.test(field) && value.trim()) {
        locations.add(JSON.stringify([market,field,normal(value)]));
      }
    }
  }
  return createHash("sha256").update(JSON.stringify([...(locations.size ? locations : labels)].sort())).digest("hex");
}
async function referral(sql: Sql, siteId: string, lock = false) {
  const row = (await sql.query<Referral>(`SELECT ${referralColumns} FROM acq_sites p ${sourceIdentity}
    WHERE p.id=$1 ${lock ? "FOR UPDATE OF p" : ""}`,[siteId])).rows[0];
  if (!row) throw new InputError("Acquisition property was not found.",404);
  return row;
}
/** Physical evidence only. Used when a reviewer binds two native referrals. */
export async function researchReferralIdentities(sql: Sql, ids:string[]) {
  if (!ids.length) return [];
  const {rows}=await sql.query<Referral>(`SELECT ${referralColumns} FROM acq_sites p ${sourceIdentity}
    WHERE p.id=ANY($1::uuid[]) ORDER BY p.created_at,p.id`,[ids]);
  return rows.map(row=>({id:row.id,name:row.name,market:row.market,address:row.address,
    eligible:row.recordKind==="lead",digest:referralDigest(row)}));
}
async function latest(sql: Sql, siteId: string) {
  return (await sql.query<Event>(`SELECT ${eventColumns} FROM acq_property_links WHERE acquisition_site_id=$1
    ORDER BY revision DESC LIMIT 1`,[siteId])).rows[0];
}
function confirmedTarget(event: Event | undefined, catalog: PropertyLinkCatalog, site:Referral) {
  if (site.recordKind !== "lead" || event?.action !== "link" || event.referralDigest !== referralDigest(site)) return null;
  const hit = catalog.targets.get(event.distributedSiteId);
  return hit?.identityDigest === event.identityDigest ? hit.target : null;
}

export async function readConfirmedLink(sql: Sql, siteId: string, catalog: PropertyLinkCatalog) {
  const site=await referral(sql,siteId);
  const event=await latest(sql,siteId);
  const target=confirmedTarget(event,catalog,site);
  return target && event ? {target,revision:event.revision} : null;
}

export async function readLinkedProperty(sql: Sql, siteId: string, catalog: PropertyLinkCatalog): Promise<PropertyLinkTarget | null> {
  return (await readConfirmedLink(sql,siteId,catalog))?.target ?? null;
}

/** For a caller with both source grants. Only the page's already-authorized referrals are read. */
export async function verifiedLinkedPins(sql:Sql, ids:string[], catalog:PropertyLinkCatalog) {
  const pins = new Map<string,{latitude:number;longitude:number}>();
  if (!ids.length) return pins;
  const {rows} = await sql.query<Referral & Event>(`SELECT ${referralColumns},current_review.* FROM acq_sites p
    JOIN LATERAL (SELECT ${eventColumns} FROM acq_property_links WHERE acquisition_site_id=p.id
      ORDER BY revision DESC LIMIT 1) current_review ON current_review.action='link'
    ${sourceIdentity} WHERE p.id=ANY($1::uuid[])`,[ids]);
  for (const row of rows) {
    const hit = confirmedTarget(row,catalog,row);
    if (hit && hit.latitude !== null && hit.longitude !== null) pins.set(row.id,{latitude:hit.latitude,longitude:hit.longitude});
  }
  return pins;
}

export async function readPropertyLinks(sql: Sql, siteId: string, catalog: PropertyLinkCatalog, query: string) {
  const site = await referral(sql,siteId);
  const events = (await sql.query<Event>(`SELECT ${eventColumns} FROM acq_property_links
    WHERE acquisition_site_id=$1 ORDER BY revision DESC LIMIT 50`,[siteId])).rows;
  const current = events[0];
  const linked = confirmedTarget(current,catalog,site);
  const q = query.trim().toLowerCase();
  const candidates: PropertyLinkTarget[] = [];
  for (const {target} of catalog.targets.values()) {
    if (target.siteId === linked?.siteId || site.recordKind !== "lead") continue;
    const searchable = [target.name, target.siteId, target.address, target.market].join(" ").toLowerCase();
    const candidate = { ...target, id:target.siteId, recordKind:"lead" as const };
    if (q ? searchable.includes(q) : matchHint(site,candidate) === "Matching address" && /\d/.test(target.address)) {
      candidates.push(target);
    }
  }
  candidates.sort((a,b) => Number(b.siteId.toLowerCase()===q) - Number(a.siteId.toLowerCase()===q) ||
    a.name.localeCompare(b.name) || a.siteId.localeCompare(b.siteId));
  return {siteId,siteVersion:site.version,revision:current?.revision ?? 0,linked,
    nativePlaceId:siteId,placeId:linked ? current.placeId : siteId,needsReview:current?.action==="link" && !linked,
    candidates:candidates.slice(0,20),history:events.filter(e=>catalog.targets.has(e.distributedSiteId)).map(e => ({
      revision:e.revision,action:e.action,distributedSiteId:e.distributedSiteId,reason:e.reason,actor:e.actor,at:e.at,
    }))};
}

export async function reversePropertyLinks(sql: Sql, distributedSiteId: string, catalog: PropertyLinkCatalog) {
  const current = catalog.targets.get(distributedSiteId);
  if (!current) throw new InputError("Distributed site was not found.",404);
  const { rows } = await sql.query<Referral & {distributedSiteId:string;digest:string;reviewedDigest:string}>(
    `WITH active AS (
       SELECT DISTINCT ON (acquisition_site_id) acquisition_site_id, distributed_site_id, identity_digest, referral_digest, action, place_id
       FROM acq_property_links ORDER BY acquisition_site_id,revision DESC
     )
     SELECT ${referralColumns},a.distributed_site_id AS "distributedSiteId",a.identity_digest AS digest,a.referral_digest AS "reviewedDigest"
     FROM active a JOIN acq_sites p ON p.id=a.acquisition_site_id JOIN acq_property_places place ON place.id=a.place_id
     ${sourceIdentity}
     WHERE a.action='link' AND place.distributed_anchor=$1 AND source.primary->>'recordKind'='lead'
     ORDER BY name,p.id`,[current.anchor]);
  return {acquisitions:rows.filter(row => catalog.targets.get(row.distributedSiteId)?.identityDigest === row.digest &&
    referralDigest(row) === row.reviewedDigest).map(row=>({siteId:row.id,name:row.name,market:row.market}))};
}

export async function savePropertyLink(sql: Sql, actor: string, key: string | null, cmd: Command, catalog: PropertyLinkCatalog) {
  const selected = cmd.distributedSiteId ? catalog.targets.get(cmd.distributedSiteId) : undefined;
  if (cmd.action === "link" && !selected) throw new InputError("Distributed site was not found.",404);
  return withAcquisitionReceipt(sql,actor,"physical-property-link",key,cmd,async tx => {
    const site = await referral(tx,cmd.siteId,true);
    if (cmd.action === "link" && site.recordKind !== "lead") throw new InputError("Only a property referral can share physical evidence.",409);
    const current = await latest(tx,cmd.siteId);
    if (cmd.siteVersion !== site.version || cmd.expectedRevision !== (current?.revision ?? 0) ||
        (cmd.distributedVersion !== undefined && cmd.distributedVersion !== selected?.target.version)) {
      throw new InputError("Property details or the reviewed link changed. Refresh before saving.",409);
    }
    let placeId: string, distributedId: string, reviewedVersion: number, identityDigest: string;
    if (cmd.action === "link") {
      if (confirmedTarget(current,catalog,site)) throw new InputError("Remove the existing confirmed link before choosing another property.",409);
      const match = selected!;
      await tx.query("INSERT INTO acq_property_places(distributed_anchor) VALUES ($1) ON CONFLICT DO NOTHING",[match.anchor]);
      placeId = (await tx.query<{id:string}>("SELECT id FROM acq_property_places WHERE distributed_anchor=$1",[match.anchor])).rows[0].id;
      distributedId = cmd.distributedSiteId;
      reviewedVersion = match.target.version;
      identityDigest = match.identityDigest;
    } else {
      // A reviewer can withdraw an obsolete link by revision even when its old
      // target is no longer available. Its identity stays private in the audit.
      if (current?.action !== "link" || (cmd.distributedSiteId && current.distributedSiteId !== cmd.distributedSiteId)) {
        throw new InputError("The selected property is not the current link.",409);
      }
      placeId = current.placeId;
      distributedId = current.distributedSiteId;
      reviewedVersion = current.distributedVersion;
      identityDigest = current.identityDigest;
    }
    const nextRevision = cmd.expectedRevision + 1;
    await tx.query(`INSERT INTO acq_property_links(acquisition_site_id,revision,action,place_id,distributed_site_id,
      distributed_version,identity_digest,referral_digest,acquisition_version,actor,reason) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [site.id,nextRevision,cmd.action,placeId,distributedId,reviewedVersion,identityDigest,referralDigest(site),site.version,actor,cmd.reason]);
    return {siteId:site.id,revision:nextRevision,placeId:cmd.action === "link" ? placeId : site.id};
  });
}
