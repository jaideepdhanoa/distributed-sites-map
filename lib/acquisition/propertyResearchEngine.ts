import type { Sql } from "../actions/db";
import { measureOperatingAreaAtPin, type VisitGeometryLayer } from "../selection/visitServiceArea";
import { currentSnapshotMeta, readGeneratedOptional } from "../snapshot/read";
import { locationInputs, type LocationDossier } from "./location";
import { screenCachedParcels } from "./localParcelCheck";
import { nearbyGrid } from "./locationGrid";
import { readLocations } from "./locationStore";
import { addResearchFinding, emptyPropertyResearch, researchSourceUrl, type PropertyResearchResult, type PropertyResearchFinding, type ResearchBasis, type ResearchCategory } from "./propertyResearch";
import type { PropertyLinkCatalog } from "./propertyLinkCatalog";
import { screeningUseLabels, type ScreeningUse } from "./screening";
import type { AcquisitionSource } from "./serverTypes";
import { configuredReviewProject, projectKey, projectUrlPrefix } from "./serverProjectReview";
import type { VerificationFinding } from "./verification";
import { currentVerificationSql } from "./verificationStore";
import { currentSurveyPhotoBinding } from "./nativeResearchPreview";
import { physicalPremisesQualifiers } from "./sourceStreetAddresses";

export type { PropertyResearchResult } from "./propertyResearch";
type NativeSource = AcquisitionSource & { siteId: string; effectiveId: string };
const systems = { asana: "Asana referral", sheets: "Regional tracker", gmail: "Accepted forward", manual: "Submitted evidence" };
const verificationCategory: Record<string, ResearchCategory> = { location:"parcel", entitlement:"parcel", environment:"parcel", access:"access", "vehicle-path":"access", "parking-hours":"access", "lot-control":"access", power:"power" };
const fields: [ResearchCategory, RegExp][] = [
  ["parcel", /^(?:parcel(?: number| id| size| area)?|apn|assessor parcel(?: number)?|folio(?: number)?|lot size|land area|site area|property area|total site area|total area|offered area|site size|land size|zoning(?: status)?|land use|flood (?:risk|zone|exposure)|100.year flood zone)(?:\s*\([^)]*\))?$/i],
  ["access", /^(?:site access|ingress\s*[/&]\s*egress|entrance|access(?: rights| hours| agreement)?|hours of access|site control|lot control|control of the lot|security|public access|fencing|parking allowed\??|shared access|site security|gate(?: hours)?|shared aisle|turning radius|circulation|truck access)$/i],
  ["power", /^(?:power(?: available| availability| capacity| status| supply| upgrade| requirement| estimate| needed| at site)?|available power|existing (?:power|service)|phase [12] power|interconnection date|utility (?:capacity(?: letter)?|timeline|service|upgrade|headroom)|electrical (?:capacity|service|supply)|on.site power|service (?:voltage|amperage)|grid (?:connection|capacity)|\d+\s*(?:kw|mw)\s*(?:available|power)\??)(?:\s*\([^)]*\))?$/i],
  ["imagery", /^(?:site photos?|property photos?|photo(?: link| url)|aerial(?: image| imagery)?|street view(?: link)?|imagery)$/i],
];

// An address may cover many independently offered suites, buildings or lots.
function sourcePremises(source: AcquisitionSource) {
  const base = source.address || source.siteName || "Submitted premises";
  const key = (label:string,value:string) => [label,value.trim().replace(/\s+/g," ")].join("|").toLowerCase();
  const seen = new Set(physicalPremisesQualifiers(base).map(([label,value])=>key(label,value)));
  const fields = Object.entries(source.facts || {}).flatMap(([label,value]):[string,string][]=>{
    const field = label.trim().toLowerCase().replace(/[_-]+/g," ").replace(/\s+(?:number|no\.?|identifier|id)$/,"");
    return /^(?:suite|unit|building|offered portion|offered premises|lot|parcel|apn|folio)$/.test(field) && value.trim() && !/^(?:n\/?a|tbc|tbd|unknown|-+)$/i.test(value.trim()) ? [[field,value.trim()]] : [];
  });
  const qualifiers = [...fields,...physicalPremisesQualifiers([source.siteName,source.sourceText].join("\n"))];
  const labels = [base];
  for (const [field,value] of qualifiers) {
    if (field==="address" || seen.has(key(field,value))) continue;
    seen.add(key(field,value));
    labels.push(field[0].toUpperCase()+field.slice(1)+" "+value);
  }
  return labels.join(" · ");
}

function referralPremises(rows: AcquisitionSource[]) {
  const offered = [...new Set(rows.map(sourcePremises))];
  if (offered.length<=1) return offered[0] || "Submitted premises";
  return "Applicable premises need confirmation among "+offered.join(" / ");
}

function addElectricalUnits(report:PropertyResearchResult, label:string, value:string, finding:PropertyResearchFinding) {
  if (!/\(\s*mw\s*\)|\bmegawatts?\b/i.test(label)) return false;
  const units: [RegExp, string][] = [
    [/\d\s*[-‐]?\s*(?:m?a|amperes?|amps?)\b/i,"amperage"],
    [/\d\s*[-‐]?\s*(?:kv|v|kilovolts?|volts?)\b/i,"voltage"],
    [/\d\s*[-‐]?\s*(?:mva|kva|va)\b/i,"apparent power"],
    [/\d\s*[-‐]?\s*(?:kw|kilowatts?)\b/i,"kW"],
  ];
  const unitLabels=units.filter(([pattern])=>pattern.test(value)).map(([,name])=>name);
  if (!unitLabels.length) return false;
  if (/\d\s*(?:mw|megawatts?)\b/i.test(value)) unitLabels.push("MW");
  const column=label.replace(/\s*\(\s*mw\s*\)|\bmegawatts?\b/ig,"").trim();
  const attribution={...finding,source:finding.source+" · "+label};
  addResearchFinding(report,"power",{...attribution,label:column+" · source-reported "+unitLabels.join(" and ")});
  if (unitLabels.some(unit=>["amperage","voltage","apparent power"].includes(unit)) && !unitLabels.includes("MW") && !unitLabels.includes("kW")) {
    addResearchFinding(report,"power",{...attribution,label:"Confirm usable power for the offered premises",basis:"open",
      value:"Obtain service voltage, phase, demand and utility-confirmed available kW or MW for the offered premises."});
  }
  return true;
}

export function addSourceResearch(report: PropertyResearchResult, source: AcquisitionSource) {
  if (!source.isCurrent || source.recordKind === "example") return;
  const premises = sourcePremises(source);
  const context = { source: systems[source.sourceSystem], date: source.sourceUpdatedAt || source.observedAt,
    href: researchSourceUrl(source.sourceUrl), revision:source.revision, premises };
  if (source.address) addResearchFinding(report, "parcel", { ...context, label:"Offered address", value:source.address, basis:"reported" });
  for (const [label, raw] of Object.entries(source.facts || {})) {
    const normalized = label.trim().replace(/[_-]+/g," ").replace(/\s+/g," ");
    const value = raw.trim();
    if (!value || /^(?:[-–—]|n\/?a|null)$/i.test(value)) continue;
    if (/^flyers?\s*(?:[/&]\s*|and\s+)links?$/i.test(normalized)) {
      const document = {field:label,text:raw,documentHref:/^https:\/\/[^\s<>]+$/i.test(value) ? researchSourceUrl(value) : null,
        source:context.source,sourceHref:context.href,date:context.date,revision:context.revision,premises};
      (report.sourceDocuments ??= []).push(document);
      continue;
    }
    const key = fields.find(([, pattern]) => pattern.test(normalized))?.[0];
    if (!key) continue;
    const basis: ResearchBasis = /\?|\b(?:tbd|tbc|unknown|possible|proposed|potential|to be confirmed|checking|pending|unconfirmed|to verify|may be|could)\b/i.test(value) ? "open" : "reported";
    const finding = { ...context, label, value, basis };
    if (key==="power" && addElectricalUnits(report,label,value,finding)) continue;
    addResearchFinding(report, key, finding);
  }
}

export function addLocationResearch(report: PropertyResearchResult, dossier: LocationDossier, premises: string, full: boolean) {
  if (dossier.conflictingSources) addResearchFinding(report,"parcel",{label:"Location conflict",value:dossier.message,basis:"disputed",source:"Current referral sources",date:null,href:null,premises});
  if (!dossier.point || !dossier.source || dossier.conflictingSources) return;
  const { latitude, longitude } = dossier.point;
  const stamp = currentSnapshotMeta()?.createdAt || null;
  const pin = dossier.status === "geocoded" ? "Approximate address-range pin" : "Source-provided pin";
  addResearchFinding(report,"parcel",{label:pin,value:[latitude,longitude].map(n=>n.toFixed(5)).join(", "),basis:dossier.status==="geocoded"?"mapped":"reported",
    source:dossier.source.label,date:dossier.source.observedAt,href:researchSourceUrl(dossier.source.url),premises});
  if (full) {
    const parcel = screenCachedParcels(dossier.point,dossier.operatingMarket,readGeneratedOptional("parcels.geojson"),stamp);
    if (parcel.status==="candidate" && parcel.parcel) addResearchFinding(report,"parcel",{kind:"county-parcel-candidate",parcelRef:parcel.parcel,label:"Candidate county parcel",value:parcel.parcel.apn+" · "+parcel.parcel.county+" · "+pin.toLowerCase()+" inside mapped boundary; confirm offered premises and rights.",basis:"mapped",source:"Cached county parcel layer",date:parcel.snapshotAt,href:null,premises});
    if (parcel.status==="ambiguous") addResearchFinding(report,"parcel",{label:"County parcel needs review",value:"Multiple parcels or a shared edge at this "+pin.toLowerCase()+". Verify the parcel number.",basis:"open",source:"Cached county parcel layer",date:parcel.snapshotAt,href:null,premises});
  }
  const grid = nearbyGrid(dossier.point,readGeneratedOptional("grid.geojson"),stamp);
  for (const feature of grid.features) addResearchFinding(report,"power",{label:"Mapped "+feature.kind,value:feature.metres.toLocaleString("en-US")+" m straight-line from "+pin.toLowerCase(),
    basis:"mapped",source:"OpenStreetMap electrical layer",date:stamp,href:grid.sourceUrl,premises});
  if (!dossier.operatingMarket) return;
  const areas = readGeneratedOptional("areas.geojson") as VisitGeometryLayer | undefined;
  const check = measureOperatingAreaAtPin(areas,dossier.operatingMarket,[longitude,latitude]);
  if (check) addResearchFinding(report,"access",{label:"Fleet operating area",value:(check.serviceArea==="inside"?"Pin inside boundary":
    check.serviceAreaDistanceMi.toLocaleString("en-US",{maximumFractionDigits:2})+" mi outside boundary")+" · "+pin.toLowerCase(),basis:"mapped",source:check.serviceAreaPolygon,date:stamp,href:null,premises});
}

// Keep competing source measurements intact. Compare exact fields, offered premises and units only.
export function markResearchConflicts(report:PropertyResearchResult) {
  for (const group of report.categories) {
    const readings = new Map<string,{value:string;source:string;finding:PropertyResearchFinding}>();
    const warned = new Set<string>();
    for (const row of [...group.findings]) {
      if (row.basis!=="reported") continue;
      const match = /^(\d[\d,]*(?:\.\d+)?)\s*(mw|kw|a|amps?|m²|sq\.?\s*ft|sf|acres?)$/i.exec(row.value.trim());
      if (!match) continue;
      const premises = row.premises.toLowerCase().replace(/[,·]/g," ").replace(/\s+/g," ").trim();
      const unit = match[2].toLowerCase().replace(/^amps?$/,"a");
      const key = [premises,row.label.toLowerCase().trim(),unit].join("|");
      const value = String(Number(match[1].replaceAll(",","")));
      const source = [row.source,row.href,row.revision].join("|");
      const prior = readings.get(key);
      if (prior && prior.source!==source && prior.value!==value && !warned.has(key)) {
        group.findings.push({label:row.label+" · conflicting source values",value:prior.finding.value+" / "+row.value+" · verify the reading for these premises.",
          basis:"disputed",source:"Current referral sources",date:null,href:null,premises:row.premises});
        warned.add(key);
      } else if (!prior) readings.set(key,{value,source,finding:row});
    }
  }
}

// Build the private property report plus strictly separate native project packets.
// Live API reads authorize the input grant and project only that packet's categories.
type ProjectPacket = PropertyResearchResult & {scopeKey:string};
type StoredResearch = PropertyResearchResult & {projectPackets:Record<string,ProjectPacket>};
export async function buildPropertyResearch(sql: Sql, memberIds: string[], _catalog: PropertyLinkCatalog | null, _distributedSiteId: string | null): Promise<PropertyResearchResult> {
  const report: StoredResearch = { ...emptyPropertyResearch(), projectPackets:{} };
  const scope = configuredReviewProject();
  if (!memberIds.length) return report;
  const sources = await sql.query<{siteId:string; effectiveId:string; payload:AcquisitionSource}>(`
    SELECT s.site_id AS "siteId",coalesce(replacement.incoming_id,s.site_id) AS "effectiveId",
      coalesce(replacement.payload,o.payload) || jsonb_build_object('isCurrent',true,'sourceSystem',s.source_system,'sourceKey',s.source_key,'revision',coalesce(replacement.incoming_revision,s.current_revision)) AS payload
    FROM acq_sources s JOIN acq_observations o ON (o.source_system,o.source_key,o.revision)=(s.source_system,s.source_key,s.current_revision)
    LEFT JOIN LATERAL (SELECT l.incoming_id,l.incoming_revision, n.payload FROM acq_survey_safe_links l JOIN acq_observations n ON
      (n.source_system,n.source_key,n.revision)=('gmail',l.incoming_key,l.incoming_revision)
      WHERE s.source_system='gmail' AND l.primary_id=s.site_id AND l.primary_key=s.source_key ORDER BY l.id DESC LIMIT 1) replacement ON true
    WHERE s.site_id=ANY($1::uuid[]) ORDER BY s.site_id,s.source_system,s.source_key`,[memberIds]);
  const bySite = new Map<string,NativeSource[]>();
  for (const row of sources.rows) {
    const src = { ...row.payload, siteId:row.siteId,effectiveId:row.effectiveId };
    bySite.set(src.siteId,[...(bySite.get(src.siteId) || []),src]);

  }
  // A packet is structurally limited to one Asana referral. GET additionally checks
  // the complete live lineage including older revisions, published summary and decisions.
  for (const [id,group] of bySite) {
    if (scope && group.every(s=>s.sourceSystem==="asana" && s.recordKind==="lead" &&
      /^\d{1,32}$/.test(s.sourceKey) && [projectUrlPrefix(scope)+s.sourceKey,projectUrlPrefix(scope)+s.sourceKey+"/"].includes(s.sourceUrl)))
      report.projectPackets[id] = {scopeKey:projectKey(scope),...emptyPropertyResearch()};
    const single = emptyPropertyResearch();
    for (const source of group) addSourceResearch(single,source);
    if (single.sourceDocuments?.length) {
      (report.sourceDocuments ??= []).push(...single.sourceDocuments);
      if (report.projectPackets[id]) report.projectPackets[id].sourceDocuments=single.sourceDocuments;
    }
    for (const category of single.categories) for (const finding of category.findings) {
      addResearchFinding(report,category.key,finding);
      if (report.projectPackets[id]) addResearchFinding(report.projectPackets[id],category.key,finding);
    }
  }
  const dossiers = await readLocations(sql,memberIds,null);
  for (const {id,dossier} of dossiers) {
    const group = bySite.get(id) || [];
    if (!group.length || group.every(s=>s.recordKind==="example")) continue;
    const corrected = group.some(s=>s.effectiveId!==id);
    const single = emptyPropertyResearch();
    const current = corrected ? locationInputs(group).dossier : dossier;
    const pinSources = group.filter(row=>current.source?.url && row.sourceUrl===current.source.url);
    addLocationResearch(single,current,referralPremises(pinSources.length ? pinSources : group),true);
    for (const category of single.categories) for (const finding of category.findings) {
      addResearchFinding(report,category.key,finding);
      if (report.projectPackets[id] && finding.source!=="Cached county parcel layer")
        addResearchFinding(report.projectPackets[id],category.key,finding);
    }
  }
  function scopedFinding(id:string, audience:string|null, key:ResearchCategory, finding:PropertyResearchFinding) {
    addResearchFinding(report,key,finding);
    const packet = report.projectPackets[id];
    if (packet && packet.scopeKey===audience) addResearchFinding(packet,key,finding);
  }
  const realSites = memberIds.filter(id=>bySite.get(id)?.every(s=>s.recordKind!=="example"));
  const current = await currentVerificationSql(sql,"p","v");
  const checks = await sql.query<{siteId:string;audience:string;intended_use:ScreeningUse;criterion:string;finding:VerificationFinding}>(`
    SELECT DISTINCT ON (v.site_id,v.audience,v.intended_use,v.criterion) v.site_id AS "siteId",v.audience,v.intended_use,v.criterion,v.payload AS finding
    FROM acq_property_verifications v JOIN acq_sites p ON p.id=v.site_id
    WHERE v.site_id=ANY($1::uuid[]) AND v.criterion=ANY($2::text[]) AND ${current}
    ORDER BY v.site_id,v.audience,v.intended_use,v.criterion,v.revision DESC`,[realSites,Object.keys(verificationCategory)]);
  for(const row of checks.rows) {
    const finding = row.finding;
    scopedFinding(row.siteId,row.audience,verificationCategory[row.criterion],{label:screeningUseLabels[row.intended_use]+" · "+row.criterion,value:finding.note,
      basis:finding.state,source:[finding.source,finding.method].filter(Boolean).join(" · "),date:finding.asOf,href:researchSourceUrl(finding.sourceUrl),premises:referralPremises(bySite.get(row.siteId) || [])});
  }
  // Photos carry a native source revision. Never rebind an old photo to a corrected email.
  const photos = await sql.query<{id:string;siteId:string;system:string;key:string;scope_key:string|null;category:string;caption:string;attribution:string;observed:string|null}>(`
    SELECT p.id,p.site_id AS "siteId",p.source_system AS system,p.source_key AS key,p.scope_key,p.category,p.caption,p.attribution,p.observed_on::text AS observed FROM acq_property_photos p
    JOIN acq_sources s ON (s.site_id,s.source_system,s.source_key,s.current_revision)=(p.site_id,p.source_system,p.source_key,p.source_revision)
    WHERE p.site_id=ANY($1::uuid[]) AND ${currentSurveyPhotoBinding} AND p.site_version >= (SELECT max(o.site_version)
      FROM acq_sources a JOIN acq_observations o ON (o.source_system,o.source_key,o.revision)=(a.source_system,a.source_key,a.current_revision) WHERE a.site_id=p.site_id)
    ORDER BY p.site_id,p.recorded_at,p.id`,[realSites]);
  for (const photo of photos.rows) scopedFinding(photo.siteId,photo.scope_key,"imagery",{label:photo.category+" photo",value:photo.caption,basis:"reported",source:photo.attribution,
    date:photo.observed,href:"/api/acquisition/photos?"+new URLSearchParams({siteId:photo.siteId,photoId:photo.id}),premises:referralPremises((bySite.get(photo.siteId) || []).filter(row=>row.sourceSystem===photo.system && row.sourceKey===photo.key))});
  markResearchConflicts(report);
  for (const packet of Object.values(report.projectPackets)) markResearchConflicts(packet);
  return report;
}
