import { evaluate, startingPrice, type Economics, type Evaluation, type Structure } from "./economics.ts";
import { publishedCost } from "../charging/costPerCharge.ts";

export type PacketReport = {
  site: string; // site ID
  name: string;
  address: string;
  revision: string; // version / status, e.g. "Draft · r2"
  asOf: string;
  base: Economics; // price = proposed opening
  downside: Economics;
  target: number | null;
  review: number | null;
  ask: number | null; // comparable seller ask only, in the same units
  upgrades: number[]; // sensitivity budgets
  otherPrices?: {label: string; price: number}[];
  decision: string;
  warnings?: string[];
  comparisons?: PacketReport[];
  rights: string;
  priceEvidence: string;
  rationale: string;
  visit: string;
  conditions: {stage: string; item: string; owner?: string; due?: string; status?: string}[];
  authority: string;
  expiry?: string;
  terms?: string;
  sources?: {label: string; url: string}[];
  evidence?: {label:string; url:string}[]; // local/data image or link
  provenance?: string;
  alternative?: string;
  // Read-only presentation metadata from the selected proposal option.
  siteReview?: {
    layout:string; fit:string; control:string; visit:string;
    loadKw:number|null; powerStatus:string; powerSource:string; hasStress:boolean;
  };
};

export type PacketKind = "memo" | "slides" | "seller";
const formats:Record<Structure,string> = {
  "area-lease":"Partial site lease", leasehold:"Business and leasehold",
  combined:"Property and business", purchase:"Property purchase",
};
const esc = (s:string) => s.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;")
  .replaceAll('"',"&quot;").replaceAll("'","&#39;");
const note = (s?:string) => esc(s?.trim() || "To verify");
const numeric = (n:number|null|undefined): n is number => n!=null && Number.isFinite(n);
const count = (n?:number|null,digits=0) => numeric(n)? n.toLocaleString("en-US",{maximumFractionDigits:digits}):"—";
const money = (n?:number|null) => numeric(n)? (n<0?"−":"")+"$"+count(Math.abs(n)):"—";
const cost = (n?:number|null) => numeric(n)? "$"+publishedCost(n):"—";
const pct = (n?:number|null) => numeric(n)? count(n,2)+"%":"—";
const limit = (n?:number|null) => numeric(n) && n<0?"Fails at $0":money(n);
const value = (e:Evaluation) => e.ok? e.result:null;
const label = (k:string,v:string) => '<p><strong>'+k+'</strong> '+v+'</p>';
const band = (rows:[string,string][]) => '<dl>'+rows.map(([k,v])=>'<div><dt>'+k+'</dt><dd>'+v+'</dd></div>').join('')+'</dl>';
const grid = (headers:string[],rows:string[][]) =>
  '<div class="scroll"><table><thead><tr>'+headers.map(k=>'<th scope="col">'+k+'</th>').join('')+
  '</tr></thead><tbody>'+rows.map(row=>'<tr><th scope="row">'+row[0]+'</th>'+
  row.slice(1).map(cell=>'<td>'+cell+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
function batches<T>(items:T[],size:number) {
  const result:T[][]=[];
  for (let i=0;i<items.length;i+=size) result.push(items.slice(i,i+size));
  return result;
}
function link(item:{label:string; url:string}) {
  try {
    const url=new URL(item.url);
    if (url.protocol==="https:" && !url.username && !url.password)
      return '<a rel="noopener noreferrer" target="_blank" href="'+esc(url.href)+'">'+note(item.label)+'</a>';
  } catch { /* Unknown source remains visible without an active link. */ }
  return note(item.label)+" (check link)";
}
const isPhoto = (v:string) => /^data:image\/(png|jpeg|webp);base64,[a-z0-9+/]+=*$/i.test(v);
function outcome(e:Evaluation) {
  if (!e.ok) return "Missing inputs — "+esc(e.missing.join(", "));
  const r=e.result;
  if (r.passes) return money(r.headroom)+" in annual headroom at the tested opening.";
  return '<b class="fail">Above benchmark.</b> '+(r.priceLimit<0?"A zero price still fails.":"Reduce proposed terms by "+money(Math.ceil(r.priceCut))+".")+
    (r.upgradeLimit<0?" Zero upgrade spend still fails.":" Alternatively, offset "+money(Math.ceil(r.contribution))+" of project cost.")+" Recheck or exit.";
}
type Section = [string,string];
function matrices(p:PacketReport,e:Economics,title:string):Section[] {
  const area=e.structure==="area-lease";
  const equivalent = (label:string, amount:number|null) => ({
    label:area?label+" ("+money(amount)+" all-in)":label,price:numeric(amount)?startingPrice(e,amount):null
  });
  const terms=[{label:"Opening",price:p.base.price},equivalent("Target",p.target),equivalent("Review",p.review),
    {label:"Seller ask",price:p.ask},...(p.otherPrices??[])];
  const tested=terms.filter((r):r is {label:string;price:number}=>numeric(r.price));
  const budgets=Array.from(new Set(p.upgrades.filter(numeric))).sort((a,b)=>a-b);
  if (!tested.length||!budgets.length) return [[title,"<p>Record at least one price and power budget to calculate sensitivities.</p>"]];
  const pages:Section[]=[];
  for (const rates of batches(budgets,4)) for (const group of batches(tested,7)) {
    const rows=group.map(({label:name,price})=>{
      const cells=rates.map(upgrade=>value(evaluate(e,{price,upgrade})));
      return [note(name)+" • "+money(price),...cells.map(r=>!r?"—":r.passes?cost(r.cpc):'<b class="fail">'+cost(r.cpc)+'*</b>'),
        "<strong>"+limit(cells.find(Boolean)?.upgradeLimit)+"</strong>"];
    });
    pages.push([title,
      '<p class="sub">'+count(e.stalls)+' stalls / '+count(e.posts)+(e.posts===1?' post / ':' posts / ')+pct(e.volume)+' volume / '+cost(e.benchmark)+' benchmark</p>'+
      grid([area?"Starting rent / mo":"Purchase price",...rates.map(n=>money(n)+" power"),"Max. upgrade"],rows)+
      '<p class="small">* Above the cost-per-charge benchmark. The final column is the maximum net power spend at parity. A dash indicates incomplete inputs. Prices are scenarios only.</p>']);
  }
  return pages;
}

// A single option drives all six decision pages. The appendix retains the full
// saved comparison and discrepancies, even if a stress changes the stall count.
function openingLedger(b:Economics, plan:Evaluation) {
  if (!plan.ok) return label("Complete the model.",note(plan.missing.join(", ")));
  const r=plan.result;
  const area=b.structure==="area-lease";
  const build=b.stalls!*b.unitBuild!;
  const works=build+b.conversion!+b.upgrade!;
  const upfront=area ? "No property purchase" : money(b.price)+" plus "+money(b.price!*b.closing!/100)+" closing";
  const cash=area ? 12*r.monthlyEquivalent : -r.annualCash;
  const rows:[string,number][]=[
    ["Infrastructure tax ("+pct(b.tax)+")",works*b.tax!/100],
    ["Staffing ("+count(b.posts)+" posts)",b.posts!*b.postCost!],
    ["Upkeep and insurance",b.fixed!],
    ["Charger maintenance ("+count(Math.ceil(b.stalls!/b.ports!))+" chargers)",Math.ceil(b.stalls!/b.ports!)*b.perCharger!],
    ["Incremental cost per session",r.sessions*(b.extraPerCharge??0)],
    [area?"All-in rent":cash>0?"Operating loss after rent":"Operating cash credit after rent",cash]
  ];
  // Recover the exact capital component of evaluate's total, without a second
  // implementation of discounting or a separate rent model.
  const capital=r.annualCost-rows.reduce((sum,[,amount])=>sum+amount,0);
  const item=([name,annual]:[string,number])=>[name,money(annual),cost(annual/r.sessions)];
  return '<p class="sub">'+upfront+' + '+money(build)+' installation + '+money(b.conversion)+' conversion + '+
    money(b.upgrade)+' power = <strong>'+money(r.upfront)+' upfront</strong></p>'+
    grid(["At the proposed opening","Annual cost","Per charge"],[
      item(["Capital recovery ("+count(b.months)+" months at "+pct(b.rate)+")",capital]),
      ...rows.map(item),["Total",money(r.annualCost),"<strong>"+cost(r.cpc)+"</strong>"]
    ])+
    '<p><strong>'+money(r.annualCost)+' ÷ '+count(r.sessions,2)+' sessions = '+cost(r.cpc)+' per charge</strong> against '+
    cost(b.benchmark)+' per charge at the depot.</p>'+
    '<p class="small">'+count(b.stalls)+' stalls × '+count(b.sessionsPerStall,2)+' sessions per stall × '+pct(b.volume)+
    ' volume. Totals use unrounded inputs. Check energy and route costs on the same basis.</p>';
}

type Attachment = {label:string; url:string};
function gallery(items:Attachment[]) {
  return '<div class="gallery">'+items.map(f=>'<figure><img src="'+esc(f.url)+'" alt="'+note(f.label)+
    '"><figcaption>'+note(f.label)+'</figcaption></figure>').join("")+'</div>';
}

function slidePages(p:PacketReport):Section[] {
  const b=p.base, plan=evaluate(b), a=value(plan), s=p.siteReview;
  const area=b.structure==="area-lease";
  const sameLayout=b.stalls===p.downside.stalls && b.structure===p.downside.structure;
  const risk=sameLayout && s?.hasStress!==false ? evaluate(p.downside) : null;
  const evidence=p.evidence??[], images=evidence.filter(f=>isPhoto(f.url));
  const plans=images.filter(f=>/^(layout|aerial|site plan)\b/i.test(f.label.trim()));
  const photos=images.filter(f=>!plans.includes(f));
  const cover=photos.length>4?photos[0]:null;
  const views=cover?photos.slice(1):photos;
  const terms=area?"Starting base rent / mo":"Opening price";
  const units=area?" all-in / mo":"";
  const power=s?.loadKw;
  const caution="Internal draft. No offer, expenditure or signature is authorized by this document.";
  const summary=band([["Proposed stalls",count(b.stalls)],[terms,money(b.price)],
    ["Cost per charge",cost(a?.cpc)],["Depot comparison",cost(b.benchmark)]]);
  const visual=plans.length===1?gallery(plans):'<p class="small">'+
    (plans.length?"Multiple plans attached. Identify the selected drawing before use.":
    'No drawing selected. Add one local image with a caption starting with “Layout”.')+'</p>';
  const budgets=Array.from(new Set([b.upgrade,p.downside.upgrade,...p.upgrades].filter(numeric)));
  // Only the comparable seller ask belongs alongside the proposed terms.
  // Additional quote evidence stays in the appendix with its original scope.
  const sensitivity=matrices({...p,otherPrices:[],upgrades:budgets.slice(0,4)},b,
    (area?"Starting rent":"Purchase price")+" and power upgrades")[0];
  const decision=band([[terms,money(b.price)],["Target"+units,money(p.target)],["Review trigger"+units,money(p.review)]]);
  const links=evidence.filter(f=>!isPhoto(f.url));
  const stages=p.conditions.filter(c=>/utility|power|electric|energiz|transformer|easement/i.test(c.item));
  const pages:Section[]=[
    [note(p.name),'<div class="intro"><div><p class="lead">'+formats[b.structure]+' · LOI review</p><p>'+
      note(p.address)+'</p><p>'+note(p.asOf)+'</p><p class="small">'+caution+'</p></div>'+
      (cover?gallery([cover]):"")+'</div>'],
    ["Site layout and visit findings",summary+'<div class="site-grid"><div>'+visual+'</div><div>'+
      label("Layout.",note(s?.layout))+label("Visit.",note(s?.visit??p.visit))+
      label("Rights.",note(p.rights))+ '<p class="small">Fit: '+note(s?.fit)+' / Control: '+note(s?.control)+'</p></div></div>'],
    ["Site photographs",(views.length?gallery(views.slice(0,4)):
      '<p>No local photographs attached. Check the linked evidence before drawing conclusions about access.</p>')+
      (links.length?'<p class="small">'+links.slice(0,3).map(link).join(" / ")+'</p>':"")],
    ["Cost per charge at the proposed opening",'<div class="ledger">'+openingLedger(b,plan)+'</div>'],
    sensitivity,
    ["Utility request and available power",
      band([["Recorded load",numeric(power)?count(power/1000,3)+" MW":"To verify"],
        ["Power evidence",note(s?.powerStatus)],["Net works budget",money(b.upgrade)]])+
      label("Scope and source.",note(s?.powerSource))+
      (stages.length?grid(["Power checks","Owner","Due","Status"],stages.slice(0,3).map(c=>[
        note(c.item),note(c.owner),note(c.due),note(c.status)])):"")+
      '<aside>Confirm the filed load, remaining site demand, customer share and delivery date with the utility. A cost estimate alone cannot confirm how much power the utility can deliver.</aside>'],
    ["Offer range and approval",decision+label("Decision requested.",note(p.decision))+
      (area?label("Opening including occupancy costs.",money(a?.monthlyEquivalent)+" per month."):"")+
      label("Plan.",outcome(plan))+
      label("Downside.",risk?(risk.ok?cost(risk.result.cpc)+" per charge. ":"")+outcome(risk):sameLayout?"No downside recorded.":"Different layout in the stress test. Review it separately in the appendix.")+
      label("Economic limit at modeled power.",(area?"Starting rent per month":"Purchase price")+
        " — plan "+limit(a?.priceLimit)+", downside "+limit(risk&&value(risk)?.priceLimit)+".")+
      label("Authority.",note(p.authority)+(p.expiry?" · Expires "+note(p.expiry):""))+
      '<aside>'+(p.warnings?.length?"See the checks before issue in the appendix. ":"")+
      'Confirm Gate 3 approval for the exact LOI before issue. Final agreement approval is separate.</aside>'],
    ["Appendix",'<p class="lead appendix">Price evidence, operating assumptions, downside tests and diligence</p>'+
      label("Basis.",note(p.rationale))+label("Source and comparison.",note(p.provenance))]
  ];
  if (views.length>4) pages.push(["Additional photographs",gallery(views.slice(4))]);
  if (plans.length>1) for (const group of batches(plans,2)) pages.push(["Unmatched layout evidence",gallery(group)]);
  return pages;
}

function internal(p:PacketReport, slides=false):Section[] {
  const {base:b,downside:d}=p, plan=evaluate(b), risk=evaluate(d);
  const area=b.structure==="area-lease";
  const a=value(plan),z=value(risk);
  const sections:Section[]=slides?slidePages(p):[
    [note(p.name),
      '<p class="sub">'+note(p.address)+' / '+formats[b.structure]+'</p>'+
      '<p class="lead">'+note(p.decision)+'</p>'+
      band([[area?"Opening / mo":"Opening",money(b.price)],[area?"Target all-in / mo":"Target",money(p.target)],[area?"Review all-in / mo":"Fresh review",money(p.review)]])+
      (area?label("All-in monthly equivalent.",money(a?.monthlyEquivalent)):"")+
      label("Basis.",note(p.rationale))+
      '<aside>'+label("Joint downside.",outcome(risk))+'</aside>'+
      label("Authority.",note(p.authority)+(p.expiry?" • Expires "+note(p.expiry):""))+
      '<p class="small">Internal draft. Estimates need verification. No offer, expenditure or signature is authorized by this document.</p>'],
  ];
  sections.push(["Rights and price evidence",
      label("What Moove would control.",note(p.rights))+
      label("Seller position.",note(p.priceEvidence))+
      label("Comparable ask.",numeric(p.ask)?money(p.ask)+(area?" per month":""):"Unconfirmed for these rights.")+
      label("Alternative.",note(p.alternative))+
      label("Visit findings.",note(p.visit))]);
  for(const group of batches(p.warnings??[],8))
    sections.push(["Checks before issue","<ol>"+group.map(x=>"<li>"+note(x)+"</li>").join("")+"</ol>"]);
  const evidence=p.evidence??[];
  const photos=slides?[]:evidence.filter(x=>isPhoto(x.url));
  const groups=photos.length%2 ? [photos.slice(0,1),...batches(photos.slice(1),2)] : batches(photos,2);
  for(const group of groups) {
    sections.push(["Site evidence",'<div class="photos">'+group.map(f=>'<figure><img src="'+f.url+'" alt="'+note(f.label)+'"><figcaption>'+note(f.label)+'</figcaption></figure>').join("")+'</div>']);
  }
  sections.push(["Operating case at opening",
    grid(["Metric","Plan","Joint downside"],[
      ["Stalls / staffed posts",count(b.stalls)+" / "+count(b.posts),count(d.stalls)+" / "+count(d.posts)],
      ["Sessions / year",count(a?.sessions),count(z?.sessions)],
      ["Net power spend",money(b.upgrade),money(d.upgrade)],
      ["Upfront cash",money(a?.upfront),money(z?.upfront)],
      ["Annual business cash",money(a?.annualCash),money(z?.annualCash)],
      ["Cost / charge",cost(a?.cpc),cost(z?.cpc)],
      ["Benchmark",cost(b.benchmark),cost(d.benchmark)],
      [area?"Max. starting rent / month":"Purchase limit",limit(a?.priceLimit),limit(z?.priceLimit)],
      ...(area?[["Max. all-in / month",limit(a?.monthlyLimit),limit(z?.monthlyLimit)]]:[]),
      ["Power limit",limit(a?.upgradeLimit),limit(z?.upgradeLimit)],
    ])+label("Plan.",outcome(plan))+label("Joint downside.",outcome(risk))]);
  const bridge = (e:Economics) => typeof e.cash==="object" && e.cash?e.cash:null;
  const f=bridge(b),g=bridge(d);
  sections.push(["Operating cash after conversion",
    grid(["Annual cash bridge","Plan","Joint downside"],[
      ...(f||g?[
        ["Normalized before rent",money(f?.beforeRent),money(g?.beforeRent)],
        ["Lost sales",money(f?.lostSales),money(g?.lostSales)],
        ["Costs avoided",money(f?.avoidedCosts),money(g?.avoidedCosts)],
        ["Reserve",money(f?.reserve),money(g?.reserve)],
        ["Oversight",money(f?.oversight),money(g?.oversight)],
      ]:[]),
      ["First-year business cash",money(a?.firstYearCash),money(z?.firstYearCash)],
      ["Equivalent annual business cash",money(a?.annualCash),money(z?.annualCash)],
      ["All-in occupancy / month",money(a?.monthlyEquivalent),money(z?.monthlyEquivalent)],
      ["Operating months / renewal months",count(b.months)+" / "+count(a?.renewalMonths),count(d.months)+" / "+count(z?.renewalMonths)]
    ])+
    (area?"<p>The operator retains the business. Moove carries occupancy costs separately.</p>":
      "<p>Negative cash increases charging cost. Verify displaced sales, remaining costs, tenure and who operates the business.</p>")+
    '<p class="small">Equivalent costs use the modeled discount rate. Confirm any renewal needed to cover the operating period.</p>']);
  sections.push(...matrices(p,b,"Cost per charge on plan"),...matrices(p,d,"Cost per charge under joint downside"));
  sections.push(["Capital and operating assumptions",
    grid(["Input","Plan","Joint downside"],[
      ["Sessions / stall at full use",count(b.sessionsPerStall),count(d.sessionsPerStall)],
      ["Volume",pct(b.volume),pct(d.volume)],
      ["Discount rate / closing costs",pct(b.rate)+" / "+pct(b.closing),pct(d.rate)+" / "+pct(d.closing)],
      ["Infrastructure tax",pct(b.tax),pct(d.tax)],
      ["Build per stall",money(b.unitBuild),money(d.unitBuild)],
      ["Conversion",money(b.conversion),money(d.conversion)],
      ["Annual cost per post",money(b.postCost),money(d.postCost)],
      ["Annual fixed / per charger",money(b.fixed)+" / "+money(b.perCharger),money(d.fixed)+" / "+money(d.perCharger)],
      ["Incremental cost / charge",cost(b.extraPerCharge===undefined?0:b.extraPerCharge),cost(d.extraPerCharge===undefined?0:d.extraPerCharge)]
    ])]);
  for(const alt of p.comparisons??[]) {
    const name=formats[alt.base.structure];
    const r=value(evaluate(alt.base));
    const lease=alt.base.structure==="area-lease";
    sections.push([name+" alternative",
      band([[lease?"Starting / mo":"Opening",money(alt.base.price)],[lease?"Target all-in / mo":"Target",money(alt.target)],[lease?"Review all-in / mo":"Review",money(alt.review)]])+
      label("Rights.",note(alt.rights))+
      label("Price evidence.",note(alt.priceEvidence))+
      label("Plan.",cost(r?.cpc)+" per charge with "+money(r?.annualCash)+" annual business cash and "+money(r?.upfront)+" upfront.")+
      label("Downside.",outcome(evaluate(alt.downside)))+
      label("Authority.",note(alt.authority))]);
    sections.push(...matrices(alt,alt.base,name+" on plan"),...matrices(alt,alt.downside,name+" under stress"));
  }
  for(const [i,conditions] of batches(p.conditions,6).entries()){
    sections.push([i?"Further conditions":"Conditions and responsibilities",
      '<div class="checks">'+grid(["Stage","Condition","Owner / due","Status"],conditions.map(c=>[
        note(c.stage),note(c.item),note(c.owner)+" / "+note(c.due),note(c.status)
      ]))+'</div>']);
  }
  const sources=[...(p.sources??[]),...evidence.filter(x=>!isPhoto(x.url))];
  sections.push(["Diligence and decision record",
    label("Proposed protections.",note(p.terms))+
    (!p.conditions.length?"<p>Conditions, owners and dates remain to be recorded.</p>":"")+
    label("Source revision.",note(p.provenance))+
    label("Approval evidence.",note(p.authority))+
    '<aside>Confirm Gate 3 approval for the exact LOI before issue. Return for review if the operating case or commercial terms change. Obtain final approval separately.</aside>'+
    '<p class="small">Source access remains restricted. Local attachments belong to this export only.</p>']);
  for(const group of batches(sources,10)) sections.push(["Reference material",'<ol>'+group.map(x=>'<li>'+link(x)+'</li>').join("")+'</ol>']);
  return sections;
}

// No untrusted text, raw source links, app JS or user-entered styles in the seller version.
// Start with a blank site, amount and recipients until the terms are cleared for release.
function seller(structure:Structure):Section[] {
  return [[formats[structure]+" • discussion draft",
    '<aside>HOLD FOR VERIFICATION AND LEGAL REVIEW • No authority to issue</aside>'+
    '<p>Property _________________________  Date ___________</p>'+
    '<p>Dear property representative,</p>'+
    '<p>We would like to explore the transaction described above, subject to confirming the parties, the property boundaries, the assets and rights included, and any required consents.</p>'+
    '<p>Proposed consideration and term _________________________</p>'+
    '<p>We would seek access to relevant records and reasonable site access for diligence. The parties would agree on the scope, timetable and termination rights in writing.</p>'+
    '<p>This preliminary expression of interest is nonbinding. Any transaction requires further approval and mutually acceptable definitive documents.</p>']];
}
const stylesheet = `
*{box-sizing:border-box}html{scroll-snap-type:y proximity}
body{--navy:#102e42;--green:#075f56;margin:0;color:var(--navy);background:#e9edec;font:17px/1.44 Georgia,serif;overflow-wrap:anywhere}
article{max-width:860px;background:white;margin:auto;padding:5%;min-height:100vh}
section{margin:auto auto 2.2em;scroll-snap-align:start}
header,footer,dt,.small,.sub,table,nav{font-family:Arial,sans-serif}
header,footer,nav{display:flex;align-items:baseline;justify-content:space-between;gap:1em;color:#436177}
header,footer,dt{font-size:.75em;font-weight:700;letter-spacing:.05em;text-transform:uppercase}
header{color:var(--green);margin-bottom:1.3em}
footer{padding-top:.8em;margin-top:auto;border-top:1px solid #dce4e7}
h1{font-size:1.72em;line-height:1.12;margin:0 0 .43em;break-after:avoid}
p{margin:.65em 0;white-space:pre-wrap}
ol{padding-left:1.25em}li{margin-bottom:.45em}
.lead{font-size:1.15em}
aside{border-left:.25em solid #087d72;padding:.55em .9em;background:#e7f5f0;margin:1em 0;break-inside:avoid}
aside p{margin:0}
.small,.sub,nav{color:#435e70;font-size:.85em}
a{color:#075f73;text-underline-offset:3px}
dl{display:flex;gap:1em;justify-content:space-between;border-top:1px solid #91b0b1;border-bottom:1px solid #91b0b1;padding:.85em 0;break-inside:avoid}
dt{color:var(--green)}
dd{font:700 1.5em/1.24 Arial,sans-serif;margin:.25em 0 0;font-variant-numeric:tabular-nums}
.scroll{overflow-x:auto;margin:1em 0}
table{font-size:.87em;border-collapse:collapse;width:100%;text-align:right;font-variant-numeric:tabular-nums}
td,th{padding:.5em .65em;border:1px solid white}
thead{background:#15374b;color:white}
th:first-child,.checks table{text-align:left}
tbody tr:nth-child(odd){background:#eef3f5}
tbody tr:nth-child(even){background:#f7f9fa}
tbody tr:first-child{background:#daf2ea}
.checks th:last-child,.checks td:last-child{min-width:5em}
.checks th:first-child,.checks td:first-child{min-width:7em}
tr,figure{break-inside:avoid}
.fail{color:#9c3711}
.photos{display:flex;align-items:center;gap:1em}
figure{margin:.8em 0;flex:1;min-width:0}
img{display:block;object-fit:contain;width:100%;height:clamp(220px,45vh,500px)}
figcaption{margin:.35em 0;font-size:.85em}
.slides{font:clamp(16px,min(1.6vw,2.6vh),25px)/1.35 Arial,sans-serif}
.slides article{max-width:none;background:#dce4e7;padding:0}
.slides section{background:white;padding:2.5em 4em;min-height:100vh;max-width:79em;display:flex;flex-direction:column;margin:auto auto 1em}
.slides section:first-child{border-top:.6em solid var(--green)}
.slides h1{font-size:1.9em}
.slides dl{justify-content:space-between}
.slides footer{font-size:.65em}
.slides td,.slides th{padding:.4em .55em}
nav a{display:inline-flex;align-items:center;min-height:44px}
@media screen and (max-width:700px){
  .slides section{padding:1.5em 1em}
  .slides dl,dl,.photos{flex-wrap:wrap;gap:1em}
  .slides h1{font-size:1.6em}
  .scroll table{overflow-wrap:normal;min-width:430px}
  figure{min-width:100%}
  header,footer{font-size:.68em}
}
@media print{
  *{print-color-adjust:exact;-webkit-print-color-adjust:exact}
  body,article,.slides article{background:white;padding:0;margin:0;min-height:0}
  article{max-width:none}
  .scroll{overflow:visible}
  body{font-size:10.6pt}
  .memo section{break-inside:avoid;page-break-inside:avoid;margin-bottom:1.3em}
  .memo td,.memo th{padding:.43em .58em}
  .memo figure{margin:0}
  .memo img{height:auto;max-height:3.5in}
  figure+figure{margin-left:.8em}
  .slides{font-size:13.5pt}
  .slides .checks{font-size:.96em}
  .slides footer{margin-top:1.2em}
  .slides section,.slides section:first-child{min-height:0;border:0;display:block;margin:0;padding:0}
  .slides section+section{break-before:page}
  img{height:3.6in}
  header{break-after:avoid}
  footer{break-before:avoid;margin-top:1em}
  nav{display:none}
}
`;

const slideStyle = `
.slides{--navy:#133a32;--green:#00745b;color:var(--navy)}
.slides article{background:#dce5df}
.slides section{background:#faf9f5}
.slides thead{background:var(--navy)}
.slides td,.slides th{border-color:#faf9f5}
.slides tbody tr:nth-child(odd){background:#eef2ef}
.slides tbody tr:nth-child(even){background:#f5f6f1}
.slides tbody tr:first-child{background:#dcf0e8}
.slides :is(.sub,.small,footer){color:#425e54}
.slides a{color:var(--green)}
.slides aside{border-color:var(--green);background:#e4f2eb}
.slides section:first-child,.slides section:has(.appendix){background:#133a32;color:#fff;justify-content:center}
.slides section:first-child h1,.slides section:has(.appendix) h1{font-size:2.7em}
.slides section:is(:first-child,:has(.appendix)) :is(header,footer,.small,nav a){color:white}
.slides section:is(:first-child,:has(.appendix)) header{margin-bottom:auto}
.slides .gallery,.slides .site-grid,.slides .intro{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:1em 1.5em;align-items:center}
.slides .intro:not(:has(figure)),.slides .gallery:has(figure:only-child){grid-template-columns:1fr}
.slides .gallery figure{margin:0}
.slides .gallery img{height:clamp(130px,23vh,300px)}
.slides .gallery:has(figure:only-child) img{height:clamp(240px,38vh,480px)}
.slides .gallery figcaption{font-size:.78em}
.slides .site-grid .gallery img{height:34vh}
.slides .site-grid p{margin:.35em 0}
.slides dl{margin:.7em 0;padding:.6em 0}
.slides .ledger tbody tr:first-child{background:#eef2ef}
.slides .ledger tbody tr:last-child{background:#daf2ea}
@media screen and (max-width:700px){
  .slides .site-grid,.slides .gallery,.slides .intro{grid-template-columns:1fr}
  .slides header,.slides footer{flex-wrap:wrap}
}
@media print{
  .slides{font-size:13pt}
  .slides header,.slides .scroll,.slides aside{margin:.55em 0}
  .slides td,.slides th{padding:.28em .48em}
  .slides .gallery img{height:1.92in}
  .slides .gallery:has(figure:only-child) img{height:3.1in}
  .slides section:is(:first-child,:has(.appendix)){padding:.4in;min-height:6.45in;display:flex}
  .slides section:is(:first-child,:has(.appendix)) footer{margin-top:auto}
}
`;

// Pure render function shared by preview, portable download and browser print.
// All images are inline. Opening an export never fetches a remote image or script.
export function packetHtml(p:PacketReport,kind:PacketKind):string {
  const draft=kind==="seller", slides=kind==="slides";
  const content=draft?seller(p.base.structure):internal(p,slides);
  const title=draft?"Preliminary discussion draft":note(p.name)+" — "+(slides?"LOI presentation":"LOI review memo");
  const header=draft?"For review only":"Moove / Distributed Sites";
  const stamp=draft?"Draft":note(p.asOf)+" / "+note(p.revision);
  const footer=draft?"Nonbinding draft":note(p.site)+" / Confidential • Internal only";
  const sections=content.map(([heading,body],i)=>{
    const prev=i>0?'<a href="#section-'+i+'">← Previous</a>':'<span></span>';
    const next=i<content.length-1?'<a href="#section-'+(i+2)+'">Next →</a>':'<a href="#section-1">First slide ↑</a>';
    return '<section id="section-'+(i+1)+'">'+(slides||i===0?'<header><span>'+header+'</span><span>'+stamp+'</span></header>':"")+
      '<h1>'+heading+'</h1><div>'+body+'</div>'+
      (slides||i===content.length-1?'<footer><span>'+footer+'</span>'+(slides?'<span>'+(i+1)+' / '+content.length+'</span>':'')+'</footer>':"")+
      (slides?'<nav>'+prev+next+'</nav>':'')+'</section>';
  });
  const print=slides?"13.333in 7.5in; margin:.42in .6in":"letter; margin:.8in";
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
    '<meta name="referrer" content="no-referrer"><meta name="robots" content="noindex,nofollow">'+
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">'+
    '<title>'+title+'</title><style>'+stylesheet+(slides?slideStyle:"")+'@page{size:'+print+'}</style></head><body class="'+kind+'"><article>'+sections.join("")+'</article></body></html>';
}
