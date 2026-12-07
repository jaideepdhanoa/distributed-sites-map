import type { ParcelOutline } from "./parcelOutline";
import { mapPower } from "@/lib/mapPower";
import { cardPhotos, imageCandidates, isPanoUrl, type PhotoCard } from "@/lib/photos";
import { cleanFactText } from "@/lib/keyNumbers";
import { withoutGmail } from "@/lib/displayText";
import type { DealProps, SiteProps } from "@/lib/types";

type Finding = { label:string; value:string; source:string; date:string; href:string };
export type PropertyEvidence = {
  distributedSiteId:string;
  photos:PhotoCard;
  photosChecked:string;
  parcel:Finding[];
  outline:ParcelOutline|null;
  power:Finding[];
  powerNext:string;
  powerConflict:boolean;
};

function https(value:unknown) {
  if (typeof value !== "string") return "";
  try {
    const url=new URL(value);
    return url.protocol==="https:" && !url.username && !url.password && !["mail.google.com","gmail.com"].includes(url.hostname) ? url.href : "";
  } catch { return ""; }
}

function finding(label:string,value:string,source?:string|null,date?:string|null,link?:string):Finding {
  return {label,value,source:withoutGmail(cleanFactText(source)) || "Source not recorded",date:date || "",href:https(link) || https(source)};
}

/** Share only the physical evidence used by the map. Inputs have already passed the identity and audience checks. */
export function propertyEvidence(distributedSiteId:string, deal:DealProps|null, site:SiteProps|null,outline:ParcelOutline|null=null):PropertyEvidence {
  const gallery=cardPhotos(deal,site);
  const photos=gallery.photos.flatMap(photo=>{
    const [view_url]=imageCandidates(photo,"full");
    if (!view_url) return [];
    return [{role:photo.role,view_url,source:photo.source,caption:photo.caption && withoutGmail(photo.caption),
      attribution:photo.attribution,as_of:photo.as_of}];
  });
  const pano=[gallery.frontageUrl,deal?.street_view_url,site?.street_view_url].find(url=>url && isPanoUrl(url)) || "";
  const readings=mapPower(deal,site);
  const power:Finding[]=[
    ...readings.service.map(row=>finding(row.status,row.facts,row.evidence.label,row.date,row.evidence.href)),
    ...readings.street.flatMap(row=>[
      row.frontage==null ? null : finding("Estimated frontage hosting",row.frontage.toLocaleString()+" MW"+(row.horizon ? " · "+row.horizon : ""),row.evidence.label,row.date,row.evidence.href),
      row.nearby==null ? null : finding("Estimated nearby hosting",row.nearby.toLocaleString()+" MW"+(row.horizon ? " · "+row.horizon : ""),row.evidence.label,row.date,row.evidence.href)
    ].filter((v):v is Finding=>v!==null)),
    ...readings.distances.map(row=>finding("Grid proximity",[row.sub!=null && row.sub.toLocaleString()+" mi to substation",row.line!=null && row.line.toLocaleString()+" ft to line"].filter(Boolean).join(" · "),row.source.label,row.date,row.source.href)),
    ...readings.load.map(row=>finding("Recorded load",[row.peak!=null && row.peak.toLocaleString()+" kW peak",row.annual!=null && row.annual.toLocaleString()+" kWh/year"].filter(Boolean).join(" · "),row.source.label,row.date,row.source.href))
  ];
  const parcel:Finding[]=[];
  if(site?.apn) parcel.push(finding("Parcel number",site.apn,site.assessor_source,undefined,site.county_url));
  else if(deal?.apn) parcel.push(finding("Parcel number",deal.apn,"Distributed Sites property record"));
  if(site?.parcel_acres!=null) parcel.push(finding("Parcel area",site.parcel_acres.toLocaleString()+" acres",site.lot_ac_source || site.assessor_source,undefined,site.county_url));
  if(site?.zoning) parcel.push(finding("Recorded zoning",site.zoning,site.zoning_source));
  if(site?.flood_zone) parcel.push(finding("Recorded flood zone",site.flood_zone,site.fields?.flood_zone?.source,site.fields?.flood_zone?.date));
  return {distributedSiteId,photos:{...gallery,photos,frontageUrl:gallery.status==="Deferred" ? "" : pano},photosChecked:deal?.photos_checked || site?.photos_checked || "",
    parcel,outline,power,powerNext:readings.next,powerConflict:readings.differing};
}
