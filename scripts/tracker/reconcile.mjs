import {createHash} from "node:crypto";
import {mkdirSync, readFileSync, realpathSync, statSync, writeFileSync} from "node:fs";
import {isAbsolute, join, relative, resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {readTemplate} from "./literals.mjs";

const digest = data => createHash("sha256").update(data).digest("hex");
const keys = {sites:"siteAcqTracker_v8", needs:"siteAcqNeeds_v2", outlook:"siteAcqOutlook_v2"};
const month = /^\d{4}-(0[1-9]|1[0-2])$/;
const valid = (condition, message) => { if (!condition) throw Error(message); };
const object = v => v !== null && typeof v === "object" && !Array.isArray(v);
const same = (a,b) => Object.is(a,b);
const safeFields = fields => Object.entries(fields).every(([k,v]) =>
  !["__proto__","constructor","prototype"].includes(k) &&
  (v === null || typeof v === "string" || typeof v === "boolean" || Number.isFinite(v)));

function stableId(identity) {
  const hex = digest("legacy-tracker/v1/" + identity);
  return [hex.slice(0,8),hex.slice(8,12),"8"+hex.slice(13,16),"a"+hex.slice(17,20),hex.slice(20,32)].join("-");
}

function flatten(source) {
  const rows = new Map();
  const counts = new Map();
  function add(kind, label, changes, meta={}) {
    valid(typeof label === "string" && label.trim() && typeof changes.market === "string" &&
      changes.market.trim() && safeFields(changes),"Invalid row or non-scalar field");
    const key = JSON.stringify([kind,changes.market,label]);
    const occurrence = (counts.get(key) ?? 0) + 1;
    counts.set(key,occurrence);
    const id = kind === "demand" ? "need:"+changes.market+":"+label : stableId(key+"/"+occurrence);
    rows.set(id,{kind, label, changes, meta, occurrence});
  }
  source.sites?.forEach(({id,updatedAt,createdAt,...site},i) => {
    if (typeof site.costPerCharger === "number") site.costPerCharger = String(site.costPerCharger);
    add("site",site.address,site,{position:i+1,id,updatedAt,createdAt});
  });
  source.outlook?.forEach(({siteId,months,...row},i) => {
    valid(object(months) && Object.keys(months).every(k=>month.test(k)),"Invalid group months");
    // Browser-generated associations are evidence only. A reviewer must assign each link.
    add("group",row.site,{...row,siteId:"",...months},{position:i+1,siteId});
  });
  for (const [market,measures] of Object.entries(source.needs ?? {})) {
    valid(object(measures),"Invalid demand");
    for (const [measure,values] of Object.entries(measures)) {
      valid(["charging","fdr","parking"].includes(measure) && object(values) &&
        Object.keys(values).every(k=>month.test(k)),"Invalid measure or month");
      add("demand",measure,{market,measure,...values});
    }
  }
  return rows;
}

function views(capture, warnings) {
  valid(capture.format === "tracker-capture-1" && object(capture.storage) &&
    object(capture.memory) && Array.isArray(capture.drafts),"Unsupported capture");
  const storage = {}, memory = {}, state = {};
  for (const [name,key] of Object.entries(keys)) {
    const raw = capture.storage[key];
    state[name] = raw === null ? "missing" : raw === undefined ? "unavailable" : "present";
    const matches = x => name === "needs" ? object(x) : Array.isArray(x);
    if (typeof raw === "string") {
      try {
        const parsed = JSON.parse(raw);
        if (!matches(parsed)) throw Error();
        storage[name] = parsed;
      } catch { state[name] = "malformed"; }
    } else if (raw != null) state[name] = "malformed";
    if (matches(capture.memory[name])) memory[name] = capture.memory[name];
    else warnings.push("Missing or invalid live " + name);
    if (state[name] !== "present") warnings.push(name+" storage "+state[name]);
  }
  return {storage,memory,state};
}

function flags(entry, base, data) {
  const out = [];
  const {kind, changes:c, meta} = entry;
  if (entry.occurrence > 1) out.push("duplicate label, check the earlier row too");
  if (kind === "group") {
    const site = data.sites?.find(s=>s.address===c.site && s.market===c.market);
    if (site) out.push("exact text candidate only");
    if (!base && meta.siteId) out.push("possible generated row, compare every month");
    if (base?.stage === "Operating" && c.stage === "Pipeline" && !site)
      out.push("possible automatic operating downgrade");
    if (base && c.stage!==base.stage && site && c.stage===(site.operational?"Operating":site.stage))
      out.push("possible automatic stage overwrite");
    if (base?.comments && !c.comments) out.push("blank or missing comment");
  }
  if (kind === "site" && c.stage==="Dropped" && c.confidence===0 && base?.confidence)
    out.push("possible automatic confidence reset");
  if (kind==="demand" && !base && Object.entries(c).every(([k,v])=>!month.test(k)||v===0))
    out.push("possible generated zeros, confirm before inclusion");
  return out;
}

// Diagnostic sums of entered, enabled schedules only. No imputation or weighting.
export function controls(rows) {
  const inventory = {site:0, group:0, demand:0, comments:0, marketMonths:{}};
  for (const {kind,changes} of rows) {
    inventory[kind]++;
    if (kind === "group" && changes.comments) inventory.comments++;
    if (kind === "site") continue;
    for (const [field,value] of Object.entries(changes)) {
      if (!month.test(field)) continue;
      const key = changes.market + "/" + field;
      const totals = inventory.marketMonths[key] ??= {demand:{},gross:null,unknown:0};
      if (kind === "demand") totals.demand[changes.measure] = value;
      else if (changes.enabled) {
        if (Number.isFinite(value)) totals.gross = (totals.gross??0) + value;
        else totals.unknown++;
      }
    }
  }
  return inventory;
}

// Originals are always separate. Never treat array position or browser timestamps as authority.
export function compare(files) {
  const sources = [], records = new Map(), totals = {};
  let template, base, sourceIndex = 0;
  function index(name, data, origin) {
    const rows = flatten(data);
    totals[name] = controls(rows.values());
    for (const [id,row] of rows) {
      const original = origin?.get(id)?.changes;
      const delta = original ? Object.keys({...original,...row.changes}).filter(k=>
        !same(original[k],row.changes[k])) : [];
      if (!records.has(id)) records.set(id,{id,kind:row.kind,label:row.label,options:{},missing:[]});
      const rec = records.get(id);
      rec.options[name] = {changes:row.changes,meta:row.meta,flags:flags(row,original,data),
        difference:!origin?"embedded":original?delta:"added"};
    }
    if (origin) {
      for (const [id,row] of origin) {
        if (!rows.has(id) && data[{site:"sites",demand:"needs",group:"outlook"}[row.kind]] !== undefined)
          records.get(id).missing.push(name);
      }
    }
    return rows;
  }
  for (const {type,bytes} of files) {
    const name = "source" + (++sourceIndex);
    const common = {name,sha256:digest(bytes),bytes:bytes.length};
    if (type==="html") {
      template = name;
      const data = readTemplate(bytes.toString("utf8"));
      base = index(template,data);
      sources.push({...common,kind:"original",months:data.months,comments:data.comments});
    } else {
      valid(template && type==="capture","Place each capture after its own original HTML");
      const capture = JSON.parse(bytes.toString("utf8"));
      const warnings = [...(capture.warnings??[])];
      const {storage,memory,state} = views(capture,warnings);
      index(name+".storage",storage,base);
      index(name+".memory",memory,base);
      sources.push({...common,kind:"capture",template,state,warnings,
        version:capture.storage.siteAcqTracker_v8_ver, capturedAt:capture.capturedAt,
        memoryFallback:capture.memory.useMemory, drafts:capture.drafts});
    }
  }
  valid(sources.length>0,"No sources");
  for (const rec of records.values()) {
    const opts = Object.values(rec.options);
    const fields = new Set(opts.flatMap(o=>Object.keys(o.changes)));
    rec.conflicts = [...fields].filter(k=>opts.some(o=>!same(o.changes[k],opts[0].changes[k])));
    rec.absentFromOriginals = sources.filter(s=>s.kind==="original" && !rec.options[s.name]).map(s=>s.name);
  }
  const review = {format:"tracker-review-1",sources,totals,records:[...records.values()]};
  // Bind decisions to the original bytes and exact option list, including missing fields.
  return {...review,reviewHash:digest(JSON.stringify(review))};
}

export function decisions(review) {
  return {reviewHash:review.reviewHash, reviewer:"", reviewedAt:"", notes:"",
    choices:review.records.map(({id,kind,label,options,conflicts,missing,absentFromOriginals})=>{
      const names = Object.keys(options);
      const reviewNeeded = conflicts.length || missing.length || absentFromOriginals.length ||
        Object.values(options).some(o=>o.flags.length);
      return {id,kind,label,sources:names,use:reviewNeeded?"":names[0],overrides:{},reason:""};
    })};
}

export function buildBatch(review, resolved) {
  const rehearsal = !resolved;
  if (rehearsal) valid(review.sources.length===1 && review.sources[0].kind==="original",
    "A single original is required for an unreviewed rehearsal");
  else {
    valid(resolved.reviewHash===review.reviewHash && resolved.reviewer?.trim() &&
      resolved.notes?.trim() && /[+-]\d\d:\d\d$/.test(resolved.reviewedAt) &&
      Number.isFinite(Date.parse(resolved.reviewedAt)), "Check review hash, reviewer, date with offset and notes");
    valid(resolved.choices.length===review.records.length,"Every row needs a decision");
  }
  const choices = new Map((resolved?.choices??[]).map(c=>[c.id,c]));
  const patches = [];
  for (const rec of review.records) {
    const choice = rehearsal ? {use:review.sources[0].name,overrides:{}} : choices.get(rec.id);
    valid(choice && object(choice.overrides) && safeFields(choice.overrides),"Missing or invalid decision");
    if (choice.use === "exclude" || Object.keys(choice.overrides).length || rec.conflicts.length || rec.missing.length)
      valid(choice.reason?.trim(),"Exclusions, conflicts and overrides need a reason");
    if (choice.use==="exclude") continue;
    valid(Object.hasOwn(rec.options,choice.use),"Choose a source or exclude each row");
    const changes = {...rec.options[choice.use].changes,...choice.overrides};
    valid(rec.kind!=="demand" || rec.id==="need:"+changes.market+":"+changes.measure,"Demand identity changed");
    patches.push({id:rec.id,kind:rec.kind,changes,expected:Object.fromEntries(Object.keys(changes).map(k=>[k,0]))});
  }
  const sites = new Map(patches.filter(p=>p.kind==="site").map(p=>[p.id,p.changes]));
  for (const {kind,changes} of patches) if (kind==="group" && changes.siteId) {
    const linked = sites.get(changes.siteId);
    valid(linked && !linked.archived && linked.market===changes.market,"Invalid link in decisions");
  }
  const reason = rehearsal ? "Original template rehearsal only" : "Reviewed legacy migration " + digest(JSON.stringify(resolved));
  const batch = {patches,reason,importHash:digest(JSON.stringify(patches))};
  valid(patches.length>0 && patches.length<=500 && Buffer.byteLength(JSON.stringify(batch))<=2*1024*1024,
    "Empty or oversized batch. Separate reviewed batches before importing.");
  return batch;
}

function run([dir,...args]) {
  const decisionFile = args[0]==="--decisions" ? args.splice(0,2)[1] : null;
  valid(dir && args.length && !args.includes("--decisions"),"See scripts/tracker/README.md for usage");
  const files = args.map(file=>{
    valid(statSync(file).size<=16*1024*1024,"Input exceeds 16 MiB");
    return {type:/\.html?$/i.test(file)?"html":"capture",bytes:readFileSync(file)};
  });
  const review = compare(files);
  const resolved = decisionFile ? JSON.parse(readFileSync(decisionFile,"utf8")) : null;
  const batch = decisionFile ? buildBatch(review,resolved) :
    files.length===1 ? buildBatch(review) : null;
  const root = realpathSync(fileURLToPath(new URL("../../",import.meta.url)));
  const dest = resolve(dir);
  const rel = relative(root,realpathSync(resolve(dest,"..")));
  valid(rel===".." || rel.startsWith("../") || isAbsolute(rel),"Use a private output directory outside the repository");
  valid(!root.startsWith(dest+"/") && root!==dest,"Invalid destination");
  mkdirSync(dest,{mode:0o700});
  function write(file, data) {
    writeFileSync(join(dest,file),JSON.stringify(data,null,2)+"\n",{mode:0o600,flag:"wx"});
  }
  write("review.json",review);
  write("decisions.json",resolved??decisions(review));
  if (batch) {
    write("preview.json",batch);
    write("totals.json",controls(batch.patches));
  }
  console.log(JSON.stringify({sources:files.length,rows:review.records.length,
    conflicts:review.records.filter(r=>r.conflicts.length).length,preview:!!batch}));
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  // Never include raw JSON, data or input paths in error output.
  try { run(process.argv.slice(2)); }
  catch (e) {
    console.error(e instanceof SyntaxError || e instanceof TypeError || e.code ?
      "Capture failed. Check input format and use a new private output folder." : e.message);
    process.exitCode = 1;
  }
}
