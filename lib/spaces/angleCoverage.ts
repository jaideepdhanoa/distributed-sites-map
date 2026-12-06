// Recorded by the image reviewer for the part of the property in the frame.
// A roadway camera bearing is useful for selecting pictures but cannot establish this view.
export const photoAngles = ["frontage", "entrance", "exit", "parking", "side-rear", "turning", "wash-queue", "bays-vacuums", "tow-loading", "other"] as const;
export type PhotoAngle = typeof photoAngles[number];
export const groundFreshnessMonths = 24;
export type AngleFinding = {
  sourceUrl:string; date:string; view?:PhotoAngle; alignment?:string; visibility?:string;
  effect?:string; nextCheck?:string; imageDigest?:string;
};

const instructions: Record<Exclude<PhotoAngle,"other">, [string,string]> = {
  frontage:["Frontage","Photograph the frontage with landmarks that identify the property."],
  entrance:["Entrance and gate","Photograph the approach through the entrance, showing gates, curb cuts and access restrictions."],
  exit:["Exit","Photograph the exit and its connection to the public road."],
  parking:["Parking and spare paving","Photograph the parking rows and spare paving, including accessible spaces and their aisles."],
  "side-rear":["Side or rear lot","Photograph each candidate side or rear area and its connection to the vehicle aisle."],
  turning:["Vehicle turning path","Show the full turning path and any conflict with customer or service traffic."],
  "wash-queue":["Wash queue","Photograph the wash entrance and queue while the wash is operating."],
  "bays-vacuums":["Bay exits and vacuums","Show the working bay exits and vacuum or finishing areas during operation."],
  "tow-loading":["Tow and loading access","Show the approach through the gate, service doors and tow or loading path during operation."],
};

export function isHistoricalCapture(date:string | undefined, now = new Date()) {
  if(!date) return true;
  const cutoff = new Date(now);
  cutoff.setUTCMonth(cutoff.getUTCMonth()-groundFreshnessMonths);
  // Month/year precision is retained; the oldest possible capture establishes freshness.
  const earliest=date.length===4 ? date+"-01-01" : date.length===7 ? date+"-01" : date;
  return earliest < cutoff.toISOString().slice(0,10);
}

export type AngleView = {angle:Exclude<PhotoAngle,"other">;label:string;status:"recent"|"historical"|"obscured"|"missing"|"undated";
  newestCapture:string|null;sourceUrl:string|null;nextCheck:string;newestClearCapture:string|null};

export function summarizeAngleCoverage(site:{businessType?:string},findings:readonly AngleFinding[],now=new Date()) {
  const kind=site.businessType ?? "";
  const required:AngleView["angle"][]=[];
  if (/wash|vacuum|detail/i.test(kind)) required.push("wash-queue","bays-vacuums");
  if (/repair|auto service|mechanic|garage|industrial|yard|tire|truck|body shop|quick[ -]?lube/i.test(kind)) required.push("tow-loading");
  required.push("entrance","turning","side-rear","parking","exit","frontage");
  // Retain a positively identified view even if the site's business classification is incomplete.
  for (const f of findings) if (f.view && f.view!=="other" && !required.includes(f.view)) required.push(f.view);
  const views:AngleView[]=required.map(angle=>{
    const matching=findings.filter(f=>f.view===angle && f.alignment==="matched" && f.sourceUrl &&
      (!f.date || /^\d{4}(?:-(?:0[1-9]|1[012])(?:-(?:0[1-9]|[12]\d|3[01]))?)?$/.test(f.date) && f.date<=now.toISOString().slice(0,10)))
      .sort((a,b)=>b.date.localeCompare(a.date));
    const clear=matching.find(f=>f.visibility==="clear" && f.effect!=="unseen");
    const [label,request]=instructions[angle];
    const latest=matching[0];
    const status=!latest ? "missing" : clear?.date && !isHistoricalCapture(clear.date,now) ? "recent" :
      clear && !clear.date ? "undated" : clear || latest.visibility==="historical" ? "historical" : "obscured";
    return {angle,label,status,newestCapture:latest?.date || null,sourceUrl:latest?.sourceUrl ?? null,
      newestClearCapture:clear?.date || null,nextCheck:latest?.nextCheck || request};
  });
  const frames=new Set(findings.map(f=>f.imageDigest || f.sourceUrl).filter(Boolean)).size;
  return {views,nextView:views.find(v=>v.status!=="recent") ?? null,frames};
}

/** Interleave independent camera approaches before revisiting a heavily photographed frontage. */
export function alternateAngles<T>(rows:readonly T[],bucket:(row:T)=>string):T[] {
  const groups=new Map<string,T[]>();
  for(const row of rows) {
    const key=bucket(row);
    const group=groups.get(key);
    if(group) group.push(row);
    else groups.set(key,[row]);
  }
  const ordered:T[]=[];
  for(let i=0;ordered.length<rows.length;i++) for(const group of groups.values()) {
    if(i<group.length) ordered.push(group[i]);
  }
  return ordered;
}
