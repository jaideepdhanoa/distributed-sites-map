import { samePlaceAddress } from "../universeMatch";

const aliases:Record<string,string>={
  street:"st",avenue:"ave",boulevard:"blvd",road:"rd",drive:"dr",lane:"ln",court:"ct",
  terrace:"ter",parkway:"pkwy",place:"pl",circle:"cir",highway:"hwy",trail:"trl",
  north:"n",south:"s",east:"e",west:"w",northeast:"ne",northwest:"nw",southeast:"se",southwest:"sw",
};

function postalAddress(value:string) {
  // Some workbook address labels append the same state after the ZIP, ZIP+4 or state alone.
  return value.trim().replace(/\b([A-Z]{2})(\s+\d{5}(?:-\d{4})?)?\s*,\s*\1$/i,"$1$2");
}

function addressParts(value:string) {
  const fields=value.toLowerCase().replaceAll(".","").split(",").map(v=>v.trim()).filter(Boolean);
  // Some canonical card labels put the business name before the numbered civic address.
  const prefix=fields[0] || "";
  if (/\b(?:auto|wash|fuel|grocery|repair|tire|lube|collision)\b/.test(prefix) &&
      !/^\d|\b(?:building|bldg|unit|suite|ste|floor|lot|parcel|tract|bay|space|pad)\b|#/.test(prefix) &&
      /^\d+[a-z]?\s/.test(fields[1] || "")) fields.shift();
  let street=fields.shift() || "";
  if (!/^\d+[a-z]?\s+[a-z\d]/.test(street)) return null;
  const unitField=/^(?:unit|suite|ste|#)\s*([a-z0-9-]+)$/;
  const unitInStreet=/\s+(?:unit\s+|suite\s+|ste\s+|#\s*)([a-z0-9-]+)$/;
  const inline=street.match(unitInStreet);
  let unit=inline?.[1] || "";
  if (inline) street=street.slice(0,inline.index);
  const separate=fields[0]?.match(unitField);
  if (separate) {
    if (unit) return null;
    unit=separate[1];fields.shift();
  }
  if (!/^[a-z0-9][a-z0-9' -]+$/.test(street)) return null;
  const words=street.split(/\s+/).map((word,i)=>{
    if (!i) return word;
    const ordinal=word.match(/^(\d+)(?:st|nd|rd|th)$/);
    return ordinal?.[1] || aliases[word] || word;
  });
  let region="",zip="",extension="";
  const postal=fields.at(-1)?.match(/^([a-z]{2})(?:\s+(\d{5})(?:-(\d{4}))?)?$/);
  if (postal) {
    [,region,zip="",extension=""]=postal;
    fields.pop();
  }
  if (fields.length>1) return null;
  const city=(fields[0] || "").replace(/\s+/g," ");
  if (city && !/^[a-z][a-z .'()-]*$/.test(city)) return null;
  return {street:words.join(" "),unit,city,region,zip,extension};
}

/** Only unfold a partial street label when postal evidence or the verified site location also agrees. */
export function browserAddressMatches(observed:string,current:string,nearSite:boolean) {
  const first=postalAddress(observed),second=postalAddress(current);
  if (samePlaceAddress(first,second)) return true;
  const a=addressParts(first),b=addressParts(second);
  if (!a || !b || a.street!==b.street || a.unit!==b.unit) return false;
  for (const field of ["city","region","zip","extension"] as const) {
    if (a[field] && b[field] && a[field]!==b[field]) return false;
  }
  return nearSite || Boolean(a.zip && a.zip===b.zip) ||
    Boolean(a.city && a.city===b.city && a.region && a.region===b.region);
}
