import type { Sql } from "../actions/db";
import { InputError } from "../actions/text";
import { readConfirmedLink } from "./propertyLink";
import type { PropertyLinkCatalog } from "./propertyLinkCatalog";
import { readingChoices,type ProjectReadingView,type ReadingCommand } from "./projectReadings";
import { authorizeProjectDecision,projectKey,projectSiteVersion,type ProjectReview } from "./serverProjectReview";
import { withAcquisitionReceipt } from "./serverStore";

const missing=()=>new InputError("Project referral was not found.",404);
type Publication={revision:number;linkRevision:number;selections:ReadingCommand["selections"];at:string};

async function latest(sql:Sql,siteId:string,scope:ProjectReview){
  return (await sql.query<Publication>(`SELECT revision,link_revision AS "linkRevision",selections,recorded_at AS at
    FROM acq_project_readings WHERE site_id=$1 AND project_key=$2 ORDER BY revision DESC LIMIT 1`,[siteId,projectKey(scope)])).rows[0];
}

export async function canReadProjectReadings(sql:Sql,siteId:string,scope:ProjectReview,editor:boolean) {
  if(await projectSiteVersion(sql,siteId,scope)===undefined) throw missing();
  if(editor) return true;
  return Boolean((await latest(sql,siteId,scope))?.selections.length);
}

async function current(sql:Sql,siteId:string,catalog:PropertyLinkCatalog) {
  const link=await readConfirmedLink(sql,siteId,catalog);
  if(!link) return null;
  const deal=catalog.deals.find(r=>r.properties.deal_id===link.target.siteId)?.properties;
  const site=catalog.sites.find(r=>r.properties.site_id===link.target.universeId)?.properties;
  return {revision:link.revision,choices:readingChoices(deal ?? null,site ?? null)};
}

export async function readProjectReadings(sql:Sql,siteId:string,scope:ProjectReview,editor:boolean,catalog:PropertyLinkCatalog):Promise<ProjectReadingView> {
  // Grant, active link revision and publication must refer to the same database snapshot.
  await sql.exec("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  try {
    const siteVersion=await projectSiteVersion(sql,siteId,scope);
    if(siteVersion===undefined) throw missing();
    const release=await latest(sql,siteId,scope);
    const linked=await current(sql,siteId,catalog);
    const selected=linked?.revision===release?.linkRevision && release ? release.selections : [];
    const choices=linked?.choices ?? [];
    const shown=choices.filter(c=>selected.some(s=>s.category===c.category && s.digest===c.digest));
    const published=shown.map(({category,label,observations})=>({category,label,observations}));
    await sql.exec("COMMIT");
    return {published,sharedAt:published.length ? release.at : null,...(editor && linked && (choices.length || release) && {
      editor:{revision:release?.revision ?? 0,siteVersion,linkRevision:linked.revision,choices,selected:shown.map(r=>r.category),hasRelease:selected.length>0}
    })};
  } catch(e){await sql.exec("ROLLBACK");throw e;}
}

export function saveProjectReadings(sql:Sql,actor:string,key:string|null,cmd:ReadingCommand,scope:ProjectReview,catalog:PropertyLinkCatalog) {
  return withAcquisitionReceipt(sql,actor,"project-readings",key,{...cmd,project:projectKey(scope)},async tx=>{
    const last=await latest(tx,cmd.siteId,scope);
    if((last?.revision ?? 0)!==cmd.expectedRevision) throw new InputError("The shared readings changed. Reload before sharing.",409);
    const revision=cmd.expectedRevision+1;
    await tx.query(`INSERT INTO acq_project_readings(site_id,project_key,revision,link_revision,selections,actor)
      VALUES ($1,$2,$3,$4,$5::jsonb,$6)`,[cmd.siteId,projectKey(scope),revision,cmd.linkRevision,JSON.stringify(cmd.selections),actor]);
    return {revision};
  },async tx=>{
    await authorizeProjectDecision(tx,cmd.siteId,scope);
    const linked=await current(tx,cmd.siteId,catalog);
    if(await projectSiteVersion(tx,cmd.siteId,scope)!==cmd.siteVersion || linked?.revision!==cmd.linkRevision ||
       cmd.selections.some(s=>!linked.choices.some(c=>s.category===c.category && s.digest===c.digest))) {
      throw new InputError("The property, link or reading changed. Reload before sharing.",409);
    }
  });
}
