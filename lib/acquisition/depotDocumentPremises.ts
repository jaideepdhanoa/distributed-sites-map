import { physicalPremisesQualifiers } from "./sourceStreetAddresses";

// An address may cover many independently offered suites, buildings or lots.
export function offeredDocumentPremises(source: {address?:string|null;siteName?:string|null;facts?:Record<string,string>;sourceText?:string|null}) {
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
