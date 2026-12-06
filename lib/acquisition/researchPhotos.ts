import type { PropertyResearchFinding } from "./propertyResearch";

const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const attachment = new RegExp("^/api/acquisition/photos\\?siteId=("+uuid+")&photoId=("+uuid+")$","i");

export function researchPhoto(finding:PropertyResearchFinding) {
  const match=finding.href?.match(attachment);
  if (match) return {href:match[0],siteId:match[1],id:match[2]};
  if (finding.thumbnail && /^\/api\/data\/photos\/[a-z0-9_-][a-z0-9._-]*$/i.test(finding.thumbnail)) return {href:finding.thumbnail,siteId:null,id:null};
  return null;
}
