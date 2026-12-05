import type { Sql } from "../actions/db";
import type { PropertyLinkCatalog } from "./propertyLinkCatalog";
import { readLinkedProperty, reversePropertyLinks } from "./propertyLink";

export type PropertyReferral = {siteId:string;name:string;market:string};

// A restricted reader resolves only native referrals that have a current publication.
// Reading a shared property identity requires the same dual grant as confirming one.
export async function nativeProperty(sql:Sql, id:string, full:boolean) {
  const {rows}=await sql.query(`SELECT 1 FROM acq_sites p WHERE p.id=$1
    AND ($2::boolean OR EXISTS (SELECT 1 FROM acq_source_summaries s WHERE s.site_id=p.id))`,[id,full]);
  return rows.length>0;
}

export async function currentPlaceForReferral(sql:Sql, id:string, catalog:PropertyLinkCatalog) {
  const link=await readLinkedProperty(sql,id,catalog);
  return link ? currentPlaceForDistributed(sql,link.siteId,catalog) : null;
}

export async function currentPlaceForDistributed(sql:Sql, id:string, catalog:PropertyLinkCatalog) {
  const target=catalog.targets.get(id);
  if (!target) return null;
  const {acquisitions}=await reversePropertyLinks(sql,id,catalog);
  if (!acquisitions.length) return null;
  const {rows}=await sql.query<{id:string}>("SELECT id FROM acq_property_places WHERE distributed_anchor=$1",[target.anchor]);
  return rows[0] ? {id:rows[0].id,referrals:acquisitions} : null;
}

export async function currentSharedPlace(sql:Sql, id:string, catalog:PropertyLinkCatalog) {
  const {rows}=await sql.query<{target:string}>(`SELECT DISTINCT distributed_site_id AS target FROM acq_property_links
    WHERE place_id=$1 AND action='link' ORDER BY target`,[id]);
  for (const row of rows) {
    const active=await currentPlaceForDistributed(sql,row.target,catalog);
    if (active?.id===id) return active;
  }
  return null;
}
