// Retrieval hints only. A street match cannot establish the offered footprint,
// lease, use or parcel. Nothing from this matcher is persisted.
const markets = new Map([["phx","phoenix"],["las","las vegas"],["mia","miami"]]);
const short = new Map(Object.entries({
  north:"n",south:"s",east:"e",west:"w",northwest:"nw",northeast:"ne",southwest:"sw",southeast:"se",
  avenue:"ave",street:"st",road:"rd",drive:"dr",circle:"cir",lane:"ln",boulevard:"blvd",way:"way",
  court:"ct",terrace:"ter",parkway:"pkwy",place:"pl",highway:"hwy",trail:"trl",suite:"unit",ste:"unit",bldg:"building"
}));
const direction = /^(?:[ns][we]?|[we])$/;
const suffix = /^(?:ave|st|rd|dr|cir|ln|blvd|way|ct|ter|pkwy|pl|hwy|trl)$/;
const clean = (s:string)=>s.normalize("NFKC").trim().toLowerCase().replace(/\s+/g," ");
const metro = (s:string)=>markets.get(clean(s)) ?? clean(s);
const terms = (s:string)=>s.replace(/(\d+)(?:st|rd|nd|th)\b/g,"$1").split(/[^\p{L}\p{N}]+/u)
  .filter(Boolean).map(w=>short.get(w)??w);

function location(text:string) {
  const address=clean(text).replace(/#/g," unit ");
  const qualifier=/\b(unit|ste|suite|bldg|building)\.?\s+([a-z0-9-]+)\b/;
  const unit=qualifier.exec(address);
  const base=address.replace(qualifier," ");
  const civic=/\b(\d{1,7}[a-z]?)(?:\s*[-–]\s*(\d{1,7}))?\s+(.+)$/u.exec(base);
  const words=terms((civic?.[3]??base).split(/[,(&]|\baka\b/)[0]);
  const dir=direction.test(words[0]) ? words.shift() : undefined;
  const end=words.findIndex((word,i)=>i>0&&suffix.test(word));
  const name=words.slice(0,end<0?undefined:end).join(" ");
  return {number:civic?.[1],last:civic?.[2],dir,name,kind:end<0?null:words[end],
    unit:unit ? (short.get(unit[1])??unit[1])+" "+unit[2] : null};
}
type Street = ReturnType<typeof location>;
function overlaps(a:Street,b:Street) {
  if(a.number===b.number)return true;
  if(!a.last||!a.number||!b.number||!/^\d+$/.test(b.number))return false;
  return Number(a.number)<=Number(b.number)&&Number(b.number)<=Number(a.last);
}

export function connectionHint(site:{address:string;market:string},offer:{market:string;address:string|null;name:string}):string|null {
  const market=metro(site.market);
  if(!market||["other","unknown","unassigned"].includes(market)||market!==metro(offer.market))return null;
  const a=location(site.address), b=location(offer.address||offer.name);
  if(!a.name||!b.name||a.unit&&b.unit&&a.unit!==b.unit)return null;
  if(!a.number||!b.number){
    // Distinctive names and junctions help reviewers find aliases. A number
    // embedded in a unit label is never a substitute for a civic number.
    if(!b.number||a.number||!b.kind||a.unit&&!b.unit||b.name.length<5||/\b(tbd|unknown|pending|unassigned)\b/.test(a.name))return null;
    const words=terms(clean(site.address).split(",")[0]);
    if(!(" "+words.join(" ")+" ").includes(" "+b.name+" "))return null;
    return "Street name only · verify the address and unit";
  }
  if(!overlaps(a,b)&&!overlaps(b,a))return null;
  if(a.dir&&b.dir&&a.dir!==b.dir)return null;
  if(a.name!==b.name){
    // A misspelled or missing street type is weak evidence, never a link.
    const extra=(x:Street,y:Street)=>!x.kind&&x.name.startsWith(y.name+" ")&&/^(?:rod|str|drv|av)$/.test(x.name.slice(y.name.length+1));
    if(!extra(a,b)&&!extra(b,a))return null;
  }
  if(a.last||b.last)return "Address range · verify the offered footprint";
  if(a.unit!==b.unit)return "Check the building or unit";
  if(a.dir!==b.dir)return "Check the street direction";
  if(a.kind!==b.kind||a.name!==b.name)return "Check the street type";
  return "Same numbered street · check city and parcel";
}
