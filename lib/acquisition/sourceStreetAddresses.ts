// Recover only the address a source actually names. Never follow a link, look
// up a short code, infer a municipality from a ZIP, or reverse-geocode a pin.
const states = new Set("AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY PR".split(" "));
const regionNames = "alabama|alaska|arizona|arkansas|california|colorado|connecticut|delaware|district-of-columbia|florida|georgia|hawaii|idaho|illinois|indiana|iowa|kansas|kentucky|louisiana|maine|maryland|massachusetts|michigan|minnesota|mississippi|missouri|montana|nebraska|nevada|new-hampshire|new-jersey|new-mexico|new-york|north-carolina|north-dakota|ohio|oklahoma|oregon|pennsylvania|rhode-island|south-carolina|south-dakota|tennessee|texas|utah|vermont|virginia|washington|west-virginia|wisconsin|wyoming|puerto-rico".split("|");
const regionSlugs = new Map([...states].map((state,i)=>[regionNames[i],state]));
const streetSuffix = "(?:street|st|road|rd|avenue|ave|boulevard|blvd|drive|dr|lane|ln|way|court|ct|terrace|ter|parkway|pkwy|place|pl|circle|cir|highway|hwy|trail|trl)";
const street = new RegExp("^\\d{1,7}[a-z]? (?:[a-z0-9.'-]+ ){1,8}" + streetSuffix + "\\.?(?: (?:ne|nw|se|sw|n|s|e|w))?(?:,? (?:unit|suite|ste|#) *[a-z0-9-]{1,8})?$","i");
const city = /^[a-z][a-z.'-]*(?: [a-z][a-z.'-]*){0,5}$/i;
const stateAndZip = /^([a-z]{2})(?: (\d{5}(?:-\d{4})?))?$/i;

function compose(streetName: string, municipality: string, region: string) {
  if (!street.test(streetName) || municipality.length > 43 || !city.test(municipality)) return null;
  const parts = stateAndZip.exec(region);
  if (!parts || !states.has(parts[1].toUpperCase())) return null;
  return `${streetName}, ${municipality}, ${parts[1].toUpperCase()}${parts[2] ? " "+parts[2] : ""}`;
}

function writtenAddress(text: string) {
  if (text.length > 180 || /[\r\n\t]/.test(text)) return null;
  const value = text.trim().replace(/\s*,\s*/g,", ").replace(/ +/g," ").replace(/, (?:US|USA|United States)$/i,"");
  const match = /^(.+?),\s*([a-z][a-z.' -]*?),?\s+([a-z]{2}(?: \d{5}(?:-\d{4})?)?)$/i.exec(value);
  return match ? compose(match[1].trim(),match[2].trim(),match[3]) : null;
}

function slugAddress(slug: string) {
  const parts = /^(\d[a-z0-9.'-]*)-([a-z]{2})(?:-(\d{5}(?:-\d{4})?))?$/i.exec(slug);
  if (!parts) return null;
  const words = parts[1].split("-");
  if (words.length > 22 || words.some(w=>!w)) return null;
  const candidates = new Set<string>();
  // A slug omits punctuation. Two valid street/city boundaries are ambiguous.
  for (let split=3; split<words.length; split++) {
    const municipality = words.slice(split).join(" ");
    if (/\b(?:for sale|for lease|commercial|warehouse|investment|acres|suite|unit|property|industrial)\b/i.test(municipality)) continue;
    const address = compose(words.slice(0,split).join(" "),municipality,parts[2]+(parts[3] ? " "+parts[3] : ""));
    if (address) candidates.add(address);
  }
  return candidates.size === 1 ? [...candidates][0] : null;
}

export function listingStreetAddress(value: string): string | null {
  if (!/^https:\/\//i.test(value) || value.length>3000 || /[\s\\]/.test(value)) return null;
  try {
    const url = new URL(value);
    if (url.username || url.password || url.port || url.hash || /%(?:2f|5c|0[ad])/i.test(url.pathname)) return null;
    const host = url.hostname.replace(/^www\./,"");
    const path = url.pathname.split("/").slice(1).map(p=>decodeURIComponent(p.replace(/\+/g," ")));
    if (path.at(-1)==="") path.pop();
    const keys = [...url.searchParams.keys()];
    if (host === "google.com" || host === "maps.google.com") {
      if (keys.some(k=>!["api","q","query","entry","g_ep","hl","authuser","g_st"].includes(k))) return null;
      if (path[0]==="maps" && path[1]==="place") return writtenAddress(path[2] || "");
      if ((path.join("/")==="maps/search" || path.join("/")==="maps" || (host==="maps.google.com" && !path.length)) &&
          url.searchParams.getAll("query").length+url.searchParams.getAll("q").length===1) {
        return writtenAddress(url.searchParams.get("query") || url.searchParams.get("q") || "");
      }
      return null;
    }
    if (keys.some(k=>!/^utm_(?:source|medium|campaign|term|content)$/.test(k))) return null;
    const [area, slug, id] = path;
    if (host==="loopnet.com" && area?.toLowerCase()==="listing" && path.length===3 && /^\d+$/.test(id)) return slugAddress(slug);
    if (host==="zillow.com" && area==="homedetails" && path.length===3 && /^\d+_zpid$/.test(id)) return slugAddress(slug);
    if (host==="crexi.com" && area==="properties" && path.length===3 && /^\d+$/.test(slug)) {
      // Crexi may prefix the marketed street with the name of a state. Both
      // municipality and state must still be written after the street.
      const prefixed = /^([a-z-]+?)-(\d.*)$/i.exec(id);
      if (!prefixed) return slugAddress(id);
      const address = slugAddress(prefixed[2]);
      const state = regionSlugs.get(prefixed[1].toLowerCase());
      return address && state && address.split(", ").at(-1)?.split(" ")[0]===state ? address : null;
    }
    if (host==="redfin.com" && path.length===5 && path[3]==="home" && /^\d+$/.test(path[4])) {
      const match = /^(.+)-(\d{5})$/.exec(id);
      return match ? compose(match[1].replaceAll("-"," "),slug.replaceAll("-"," "),area+" "+match[2]) : null;
    }
    if (host==="realtor.com" && area==="realestateandhomes-detail" && path.length===2) {
      const match = /^([^_]+)_([^_]+)_([a-z]{2})_(\d{5})(?:_M[\d-]+)?$/i.exec(slug);
      return match ? compose(match[1].replaceAll("-"," "),match[2].replaceAll("-"," "),match[3]+" "+match[4]) : null;
    }
  } catch { /* Malformed encoding or URL. Leave the original with the reviewer. */ }
  return null;
}

const keyName = (s:string) => s.toLowerCase().replace(/[_-]/g," ").replace(/\s+/g," ").trim();
const addressKeys = new Set(["address","street address","site address","property address","offered address","location address","address / site name","site name / address","property reference"]);
const listingKeys = new Set(["listing","listing url","listing link","property listing","property url","property link","property listing url","property listing link","map link","google map link","google maps link","google maps","google maps url","maps url"]);

export function sourceStreetAddresses(row: {
  sourceUrl?:string|null; sourceText?:string|null; siteName?:string|null; facts:Record<string,string>;
}):string[] {
  const candidates = new Map<string,string>();
  function add(address: string | null) {
    if (address) candidates.set(address.toLowerCase().replaceAll(".",""),address);
  }
  const facts = new Map(Object.entries(row.facts).map(([k,v])=>[keyName(k),v.trim()]));
  const region = facts.get("state") || facts.get("site state") || facts.get("property state");
  const municipality = facts.get("city") || facts.get("site city") || facts.get("municipality") || facts.get("property city");
  const zip = facts.get("zip") || facts.get("zip code") || facts.get("postal code");
  function readField(value:string) {
    add(writtenAddress(value) || listingStreetAddress(value));
    if (region && municipality && street.test(value)) add(compose(value,municipality,region+(zip?" "+zip:"")));
  }
  add(listingStreetAddress(row.sourceUrl || ""));
  if (row.siteName) readField(row.siteName.trim());
  for (const [key,value] of facts) {
    if (addressKeys.has(key)) readField(value);
    else if (listingKeys.has(key)) add(listingStreetAddress(value));
  }
  const lines = (row.sourceText || "").slice(0,8000).split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
  if (lines.length===1) readField(lines[0]);
  for (let i=0; i<lines.length; i++) {
    const label = /^([a-z /_-]{3,40}):\s*(.*)$/i.exec(lines[i]);
    if (!label) continue;
    const key = keyName(label[1]);
    const value = label[2] || lines[i+1] || "";
    if (addressKeys.has(key)) readField(value);
    else if (listingKeys.has(key)) add(listingStreetAddress(value));
  }
  return [...candidates.values()];
}

// Match only physical premises identifiers. Commercial text and the rest of a
// forwarded email may change without moving the property or the offered unit.
export function physicalPremisesQualifiers(sourceText:string): Array<[string,string]> {
  const entries:Array<[string,string]>=[];
  const text=sourceText.slice(0,8000);
  for (const match of text.matchAll(/\b(suite|ste\.?|unit|building|bldg\.?)(?:\s*[:#]\s*|[ \t]+)([\p{L}\d]+(?:[-/][\p{L}\d]+)*)/giu)) {
    const value=match[2];
    if (!/\d/u.test(value) && !/^(?:[A-Z]{1,4})(?:[-/][A-Z]{1,4})*$/.test(value) && !/^[a-z]$/i.test(value) && !/^(?:north|south|east|west|upper|lower|rear|front|main)$/i.test(value)) continue;
    const field=match[1].toLowerCase().replace(/^ste\.?$/,"suite").replace(/^bldg\.?$/,"building");
    entries.push([field,value]);
  }
  for (const line of text.split(/\r?\n/)) {
    const parcel=/^\s*(parcel(?: id| number)?|apn|folio(?: number)?|assessor parcel number|property reference)\s*[:#]\s*(\S.*?)\s*$/i.exec(line);
    if (parcel) entries.push([parcel[1].toLowerCase(),parcel[2]]);
    const pin=/^\s*(?:site coordinates|coordinates|map pin|gps coordinates)\s*:\s*([+-]?\d{1,2}(?:\.\d+)?)\s*,\s*([+-]?\d{1,3}(?:\.\d+)?)\s*$/i.exec(line);
    if (pin && Math.abs(Number(pin[1]))<=90 && Math.abs(Number(pin[2]))<=180)
      entries.push(["coordinates",Number(pin[1])+","+Number(pin[2])]);
    // An explicitly named site address can be embedded in the offer sentence.
    const offered=/\b(?:offered|listed|subject) (?:address|property|premises|site)(?: address)?(?:\s*:\s*|\s+(?:is (?:at |located at )?|at |located at ))(.+?)\s*[.;]?\s*$/i.exec(line);
    const address=offered && writtenAddress(offered[1]);
    if (address) entries.push(["address",address]);
  }
  return entries;
}
