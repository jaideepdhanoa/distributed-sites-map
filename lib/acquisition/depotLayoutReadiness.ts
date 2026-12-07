import { matchedDepotPages, type DepotDocumentView } from "./depotDocuments";

const cues = {
  drawing:"Site or floor plan", scale:"Drawing scale or dimension line", boundary:"Offered boundary",
  route:"Vehicle access or maneuver", vehicle:"Design vehicle", operations:"Areas to keep clear", rights:"Operating rights",
} as const;
export type LayoutCue=keyof typeof cues;
export const layoutCues=cues;
export type LayoutSourcePage={
  jobId:string;resultId:string;page:number;title:string;premises:string;source:"ocr"|"text"|"image";
  passages:Partial<Record<LayoutCue,number>>; drawingCandidate:boolean;
};
const drawing=/\b(?:(?:site|floor|yard|parking|demise|lease|premises|ground|warehouse|unit|swept[- ]path)\s+(?:plan|layout|drawing)|plan (?:of|view)|dimensioned survey|plano (?:de (?:la )?)?(?:planta|emplazamiento|sitio|parcela|nave|conjunto|implantación))\b|平面図|配置図|敷地図|区画図|車両軌跡図/i;
const scale=/(?:\b(?:(?:drawing\s+)?scale|escala)\b|縮尺)\s*[:=]?\s*(?:1\s*:\s*[1-9][\d,]*|(?:\d+\/\d+|\d+(?:\.\d+)?)\s*(?:inches|in\.?|["″])\s*=\s*\d+\s*(?:ft|feet|['′]))|\b(?:scale bar|dimension (?:line|arrow|callout)s?|línea de cota)\b|寸法線|寸法矢印/i;
const length=/\b\d+(?:[.,]\d+)?\s*(?:mm|cm|m|metres?|meters?|metros?|pies|ft|feet|inches)\b|\b\d+(?:\.\d+)?\s*['′](?=\s|$)|\d+(?:\.\d+)?\s*(?:メートル|ミリ)/i;
const boundary=/\b(?:(?:offered|demised|leased)\s+(?:outline|boundary|footprint)|(?:outline|boundary) of (?:the )?(?:offer|suite|demise)|lease (?:exhibit|line)|line of demise|límite de (?:la )?parcela arrendada)\b|賃貸範囲|賃貸区画線/i;
const route=/\b(?:swept[- ]path|turning (?:radius|circle|envelope)|(?:gate|entrance|driveway|aisle) (?:opening|width|clearance)|entry and exit|curb cuts?|dock approach|truck courts?|vehicle route|radio de giro|ancho (?:de acceso|del portón)|ruta vehicular)\b|車両動線|車両軌跡|進入路幅|出入口幅|回転半径/i;
const vehicle=/\b(?:wheelbase|(?:front|rear) overhang|design vehicle|vehicle (?:length|width|envelope)|rear[- ]axle radius|vehículo de diseño|distancia entre ejes)\b|設計車両|ホイールベース|車両全長|車両全幅/i;
const retained=/\b(?:fire lane|loading apron|dock apron|emergency route|accessible route|pedestrian crossing|keep[- ]clear (?:zone|area)|retained (?:operation|loading|access)|ruta de emergencia|zona de carga y descarga)s?\b|消防活動空地|緊急車両通路|荷捌き場/i;
const rights=/\b(?:rights?[- ]of[- ]way|access easement|exclusive use of|reserved for (?:the )?(?:tenant|operator|fleet)|shared access rights?|servidumbre de paso|uso exclusivo de)\b|通行地役権|専用使用権/i;
const locator=/\b(?:(?:location|regional|vicinity|transit) map|table of contents|mapa de ubicaci[oó]n|plano de situaci[oó]n|índice de planos)\b|案内図|位置図|周辺地図|周辺図|目次/i;
const uncertain=/\?|\b(?:obtain|verify|confirm|check whether|check (?:the |if |scale)|request(?:ed)?|needs?|unknown|unverified|unconfirmed|unavailable|unspecified|tbc|tbd|assumed|to be determined|to be confirmed|no evidence|no (?:documented|plan|scale|dimension|vehicle|gate)|not (?:provided|shown|documented|available|supplied)|on request|without|lacks?|lacking|absent|missing|no|does not show|not specified|not included|sin confirmar|por confirmar|no disponible|por determinar)\b|未確認|未定|不明|要確認|記載なし/i;
const noScale=/\b(?:n\.?t\.?s\.?|not to scale|do not scale|scale unknown|sin escala|fuera de escala)\b|縮尺不明|縮尺なし|縮尺不同|ノンスケール/i;

export function layoutSourcePages(doc:DepotDocumentView):LayoutSourcePage[] {
  return matchedDepotPages(doc).flatMap(page=>{
    const regions=page.regions.map(r=>({...r,text:r.text.normalize("NFKC")}));
    const insets=regions.filter(r=>locator.test(r.text));
    const separate=(a:number[],b:number[])=>a.length===4 && b.length===4 && a[0]<a[2] && a[1]<a[3] && b[0]<b[2] && b[1]<b[3] &&
      (a[2]<=b[0] || b[2]<=a[0] || a[3]<=b[1] || b[3]<=a[1]);
    const passages:LayoutSourcePage["passages"]={};
    const scaled=!regions.some(r=>noScale.test(r.text));
    const hasPlan=regions.some(r=>drawing.test(r.text) && !locator.test(r.text) && !uncertain.test(r.text));
    regions.forEach((region,index)=>{
      if(insets.some(inset=>!separate(inset.box,region.box))) return;
      for(const clause of region.text.split(/[;。\n]|(?<=[.!?])\s+/)) {
        if(uncertain.test(clause)) continue;
        const mark=(cue:LayoutCue)=>{passages[cue]??=index;};
        if(drawing.test(clause)) mark("drawing");
        // Bare dimensions, room area, a door height or brochure totals do not calibrate a drawing.
        const ratio=/(?:^|[^\d])1\s*:\s*[1-9][\d,]{1,5}(?![\d/])/u.test(clause);
        const bareRatio=/^\s*1\s*:\s*[1-9][\d,]{1,5}\s*$/u.test(clause);
        const namedScale=scale.test(clause) && (ratio || length.test(clause) || /\d+\s*["″]\s*=\s*\d+/u.test(clause));
        // On a mixed page the scale must be explicitly attached to the plan passage.
        // A freestanding locator scale can otherwise belong to another frame on the same sheet.
        if(scaled && (!insets.length || drawing.test(clause)) &&
            (namedScale || (bareRatio && hasPlan) || (drawing.test(clause) && ratio))) mark("scale");
        if(boundary.test(clause)) mark("boundary");
        if(route.test(clause)) mark("route");
        if(vehicle.test(clause)) mark("vehicle");
        if(retained.test(clause)) mark("operations");
        if(rights.test(clause)) mark("rights");
      }
    });
    if(passages.drawing===undefined && passages.route===undefined && passages.vehicle===undefined && passages.scale===undefined) return [];
    return [{jobId:doc.id,resultId:doc.resultId!,page:page.page,title:doc.title,premises:doc.premises,source:page.source,passages,
      drawingCandidate:passages.drawing!==undefined && passages.scale!==undefined}];
  });
}
