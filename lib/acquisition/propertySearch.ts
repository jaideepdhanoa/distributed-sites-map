import type { Sql } from "../actions/db";

export type PropertySearchHit = {id:string;name:string;market:string;address:string|null;closed:boolean};

// Search only the current workspace publication. A withdrawn grant disappears
// immediately and a later private observation never becomes a search term.
export async function searchPublishedProperties(sql:Sql,query:string):Promise<PropertySearchHit[]> {
  const term=query.trim().toLowerCase();
  const words=term.split(/\s+/);
  if(term.length<2 || term.length>160 || words.length>20) return [];
  const rows=await sql.query<PropertySearchHit>(
    `WITH summary AS (
       SELECT DISTINCT ON (site_id) site_id AS id, payload->>'name' AS name, payload->>'market' AS market,
         payload->>'address' AS address, payload->>'recordKind' AS kind, payload->>'sourceStatus' AS status
       FROM acq_source_summaries ORDER BY site_id,published_at DESC,public_id
     ) SELECT id,name,market,address,coalesce(lower(btrim(status)) IN ('dropped','eliminated','rejected','withdrawn','dead'),false) AS closed FROM summary
       WHERE kind='lead' AND NOT EXISTS (SELECT FROM unnest($1::text[]) AS words(word)
         WHERE strpos(lower(concat_ws(' ',name,address,market)),words.word)=0)
       ORDER BY closed, (lower(name)=$2 OR lower(coalesce(address,''))=$2) DESC,
         (starts_with(lower(name),$2) OR starts_with(lower(coalesce(address,'')),$2)) DESC,lower(name),id LIMIT 8`,
    [words,term]);
  return rows.rows;
}
