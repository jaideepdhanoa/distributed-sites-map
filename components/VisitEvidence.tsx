import { useState } from "react";
import { amounts } from "@/lib/charging/model";
import type { NativeVisit } from "@/lib/selection/nativeVisit";
import { visitEvidenceSchema } from "@/lib/selection/visitEvidence";
import type { VisitAlternative, VisitRecommendation } from "@/lib/selection/visitRecommendations";

const prompts = {
  access: ["Access and hours", "Verify rights to the gate and aisles, peak turns, on-site queues and overnight entry and exit."],
  staffing: ["Staffing", "Check the number of staffed posts for this layout, including overnight coverage."],
  power: ["Power delivery", "Use the written utility commitment. Deduct power used by operations that will remain on site."],
  rights: ["Conversion and tenant rights", "Check possession, operator consent, equipment removal and income lost after conversion."],
  condition: ["Property and neighbors", "Check environmental and structural risks, drainage, nearby homes, noise and lighting limits."],
} as const;
const criteria = Object.keys(prompts) as (keyof typeof prompts)[];
const labels = {open:"Open", verified:"Verified", blocked:"Blocked"};
type Evidence = NonNullable<NativeVisit["evidence"]>;

export function readVisitEvidence(data:FormData) {
  const values:Record<string,unknown> = Object.fromEntries(data);
  // An empty numeric field is unknown. Only an explicit zero represents no work or lost income.
  for (const key of ["posts","availableKw","utilityQuote","conversion","displaced"]) {
    if (values[key] === "") delete values[key];
    else if (values[key] != null) values[key] = Number(values[key]);
  }
  for (const key of ["availableOn","neededOn"]) if (!values[key]) delete values[key];
  return visitEvidenceSchema.safeParse(values);
}

function layoutDescription(option:VisitAlternative) {
  const terms = option.price != null ? amounts(option.price)+(option.terms==="lease" ? " per month" : "") : "Price unknown";
  return [option.stalls+(option.stalls===1?" stall":" stalls"),terms,option.condition].filter(Boolean).join(" · ");
}

export function SavedVisitEvidence({evidence,recommendation}:{evidence:Evidence;recommendation?:VisitRecommendation|null}) {
  const option=recommendation?.alternatives.find(a=>a.screen?.scopeKey===evidence.scopeKey);
  return <details className="disclosure visit-saved">
    <summary className="disclosure">Reviewer evidence · {evidence.asOf}</summary>
    <p><b>{option ? layoutDescription(option) : "Previous layout or cost revision"}</b></p>
    <p>{evidence.note}</p>
    <p>Source · {/^https:\/\/[^\s]+$/.test(evidence.source) ?
      <a className="text-link" href={evidence.source} rel="noreferrer" target="_blank">Open source ↗</a> : evidence.source}</p>
    <dl className="visit-metrics">
      {criteria.map(key=><div key={key}><dt>{prompts[key][0]}</dt><dd>{labels[evidence[key]]}</dd></div>)}
      {evidence.posts!=null && <div><dt>Staffed posts</dt><dd>{evidence.posts}</dd></div>}
      {evidence.availableKw!=null && <div><dt>Power available for charging</dt><dd>{evidence.availableKw.toLocaleString("en-US")} kW</dd></div>}
      {evidence.availableOn && <div><dt>Utility delivery</dt><dd>{evidence.availableOn}</dd></div>}
      {evidence.neededOn && <div><dt>Required by</dt><dd>{evidence.neededOn}</dd></div>}
      {evidence.utilityQuote!=null && <div><dt>Utility quote</dt><dd>{amounts(evidence.utilityQuote)}</dd></div>}
      {evidence.conversion!=null && <div><dt>Conversion work</dt><dd>{amounts(evidence.conversion)}</dd></div>}
      {evidence.displaced!=null && <div><dt>Lost annual income</dt><dd>{amounts(evidence.displaced)}</dd></div>}
    </dl>
    <small>Recorded by {evidence.actor} on {evidence.updatedAt.slice(0,10)}</small>
  </details>;
}

function Finding({criterion,previous}:{criterion:keyof typeof prompts; previous?:Evidence}) {
  const [value,setValue]=useState(previous?.[criterion] ?? "open");
  const verified=value==="verified";
  const [title,help]=prompts[criterion];
  return <div className="visit-finding">
    <label>{title}
      <select className="secondary" name={criterion} value={value} onChange={e=>setValue(e.target.value as typeof value)}>
        {Object.entries(labels).map(([k,label])=><option key={k} value={k}>{label}</option>)}
      </select>
    </label>
    <small>{help}</small>
    {criterion==="staffing" && <label>Staffed posts<input className="field" type="number" name="posts"
      min="1" max="200" step="1" required={verified} defaultValue={previous?.posts}/></label>}
    {criterion==="power" && <div className="visit-inputs">
      <label>Available charging power (kW)<input className="field" type="number" name="availableKw" min="0" step="any" required={verified} defaultValue={previous?.availableKw}/></label>
      <label>Utility quote ($)<input className="field" type="number" name="utilityQuote" min="0" step="any" required={verified} defaultValue={previous?.utilityQuote}/></label>
      <label>Delivery date<input className="field" type="date" name="availableOn" required={verified} defaultValue={previous?.availableOn}/></label>
      <label>Required by<input className="field" type="date" name="neededOn" required={verified} defaultValue={previous?.neededOn}/></label>
    </div>}
    {criterion==="rights" && <div className="visit-inputs">
      <label>Conversion work ($)<input className="field" type="number" name="conversion" min="0" step="any" required={verified} defaultValue={previous?.conversion}/></label>
      <label>Lost income ($/year)<input className="field" type="number" name="displaced" min="0" step="any" required={verified} defaultValue={previous?.displaced}/></label>
    </div>}
  </div>;
}

export function VisitEvidenceFields({recommendation,previous}:{recommendation:VisitRecommendation;previous?:Evidence}) {
  const cases=recommendation.alternatives.filter(a=>a.screen?.scopeKey);
  const initial=cases.find(a=>a.screen!.scopeKey===previous?.scopeKey) ??
    cases.find(a=>a.screen!.scopeKey===recommendation.screen?.scopeKey) ?? cases[0];
  const [scope,setScope]=useState(initial?.screen?.scopeKey);
  const option=cases.find(a=>a.screen!.scopeKey===scope);
  const existing=previous?.scopeKey===scope ? previous : undefined;
  const trial=option?.screen?.trials[0];
  return <>
    <p>One assessment applies at a time. Changing layouts resets this form. Saving replaces the current assessment and keeps the booking history.</p>
    <label>Layout and terms<select name="scopeKey" className="secondary" value={scope} required onChange={e=>setScope(e.target.value)}>
      {cases.map((a,i)=><option value={a.screen!.scopeKey} key={a.key}>{i+1}. {layoutDescription(a)}</option>)}
    </select></label>
    {option && <p><b>{layoutDescription(option)}</b>{trial && <> · {trial.loadKw.toLocaleString("en-US")} kW · {trial.posts} staffed {trial.posts===1?"post":"posts"}</>}
      {option.cashBasis && <><br/>{option.cashBasis}</>}</p>}
    <small>Enter total costs, including existing allowances. Leave unknown amounts blank. Enter zero only when confirmed.</small>
    <div className="visit-findings" key={scope}>
      {criteria.map(id=><Finding key={id} criterion={id} previous={existing}/>)}
      <label>Evidence source<input className="field" type="text" name="source" placeholder="Document, link or visit record" maxLength={400} required defaultValue={existing?.source}/></label>
      <label>Evidence as of<input className="field" type="date" name="asOf" required max={new Date().toISOString().slice(0,10)} defaultValue={existing?.asOf}/></label>
      <label>Findings and open questions<textarea className="field" name="note" rows={3} maxLength={800} required defaultValue={existing?.note}/></label>
    </div>
  </>;
}
