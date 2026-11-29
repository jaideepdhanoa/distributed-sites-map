import { sampleTerms } from "./sample-terms.mjs";

// All rows are invented here. Some stable routing IDs exercise existing deep links.
const day = "2026-11-11";
const markets = { PHX: [-112.1, 33.5], LAS: [-115.15, 36.15], MIA: [-80.25, 25.8] };
const dataIds = {
  PHX: [1, 4, 5, 6, 7, 8, 9, 14, 18, 67, 68, 69, 81, 84, 85, 98],
  LAS: [15, 16, 17, 70, 71, 72, 73, 83],
  MIA: [75, 76, 77, 79, 80, 82],
};
const stores = new Set(["PHX-0067","PHX-0068","PHX-0069","LAS-0070","LAS-0071","MIA-0075","MIA-0076"]);
const pad = (n) => String(n).padStart(4, "0");
const collection = (features) => ({ type: "FeatureCollection", features });
const feature = (properties, coordinates) => ({ type: "Feature", properties, geometry: { type: "Point", coordinates } });

function catalogs() {
  const deals = [], sites = [];
  for (const [city, numbers] of Object.entries(dataIds)) {
    for (const [i, n] of numbers.entries()) {
      const code = city + "-" + pad(n);
      const type = stores.has(code) ? "Convenience store" : n === 7 ? "Tire and lube" : n === 98 ? "Quick lube" : "Car wash";
      const group = (n === 79 || n === 14) ? "dropped" : n === 84 ? "financial" : "desk";
      const id = "PIPE-" + code, universe = city + "-U" + (city === "PHX" && n === 8 ? 180 : city === "MIA" && n === 80 ? 747 : 1000 + n);
      const name = n === 80 ? "Example Soap & Wheels" : "Example " + type + " " + city + " " + n;
      const address = String(9700 + n) + (n === 80 ? " Demonstration Way" : " Fixture Avenue");
      const [lng, lat] = markets[city];
      const coords = [lng + 0.004 * i, lat + 0.002 * (i % 4)];
      const stage = { desk: "1 Desk screen", financial: "2 Financial screen", dropped: "Dropped" }[group];
      const props = {
        deal_id: id, universe_id: universe, city, kind: "pipeline", name, address, listed: true,
        business_type: type, is_c_store: stores.has(code), stage, stage_group: group,
        ...sampleTerms(true),
        bays_that_fit: 5, score: 50, location_points: 5, coord_status: "geocoded", in_area: true,
        county_value: n === 1 ? 432100 : null, broker_contacted: i % 2 === 0,
        broker: n === 80 || n === 7 ? "Example Agent" : "", firm: n === 80 || n === 7 ? "Example Agency" : "",
      };
      if (n === 84) Object.assign(props, { open_land_sqft: 8000, open_land_basis:"Synthetic measurement", package_status: "Received", figures_status: "not_in_package",
        photo_status: "Complete", photos: ["building","lot_aerial","listing","listing","listing"].map((role,index) => ({
          role, view_url: "https://images.example.invalid/test-" + index + ".png",
        })) });
      deals.push(feature(props, coords));
      sites.push(feature({ site_id: universe, name, address, city, listed: true, origin: "universe", in_area: true,
        service_area_class: "inside", linked_deal_id: id, linked_deal_ids: [id], linked_deal_stage: stage,
        pipeline_stage: stage, lot_ac: 1, pass: true, usable_stalls: 5 }, coords));
    }
  }
  // Comparisons reserve separate unlinked rows for desktop, phone and each evidence workflow.
  const unlinkedNumbers = [189, 645, ...Array.from({ length: 12 }, (_, index) => 9801 + index)];
  for (const number of unlinkedNumbers) {
    sites.push(feature({site_id:"PHX-U"+number, city:"PHX", name:"Example census site "+number, origin:"universe",
      listed:false, business_type:"Car wash", in_area:true, service_area_class:"inside", lot_ac:1, parcel_acres:1, pass:true,
      counts_as_site: true, land_tier: "L10",
      county_url: number === 189 ? "https://county.example.test/fixture-parcel" : "",
      address:"Example census block "+number, spare_ac_own:0.4},[-112.065 - (number % 4)*0.002,33.406 + (number % 5)*0.002]));
  }
  deals.push(feature({ deal_id: "LAND-PHX-0003", kind: "land", city: "PHX", name: "Example test lot", address: "10 Fixture Circle",
    stage: "Financial screen", stage_group: "financial", listed: true, coord_status: "geocoded", ...sampleTerms(false), in_area: true, business_type: "Land" }, markets.PHX));
  for (const deal of deals) {
    deal.properties = {apn:"", broker:"", firm:"", miles_to_depot:null,
      listing_url:"",listing_removed:false,next_step:"",universe_id:"",photos:[],photo_status:"",
      photo_diligence_count:null,photo_listing_count:null,photos_checked:"",photo_notes:"", ...deal.properties};
  }
  return { deals, sites };
}

function communicationFiles() {
  const line = (id, site, direction, summary, source = "") => ({
    comms_id: id, site_ids: site, direction, summary, source, firm: "Example Desk", person: "Sample Contact", at: day, channel: "Email",
    thread_id: "", link: "", asks_made: "", asks_answered: "", attachments: "", state_changes: "", message_id: "", subject: "",
  });
  const rows = [line("CM-0001", "PIPE-MIA-0082", "in", "A sample document arrived.", "Activity A-000088"),
    line("CM-0016", "LAND-PHX-0049", "out", ""), line("CM-9901", "PIPE-PHX-0001", "internal", "An internal test note."),
    line("CM-9902","L-441","in","A fixture from an older listing."),
    {...line("CM-0377","LAND-PHX-0059","in","Example share"),thread_id:"f".repeat(16)},
    ...[1,2,3].map(n => line("CM-970" + n, "PIPE-MIA-0082", n === 2 ? "out" : "in", "Sample note " + n))];
  return { source: "workbook", as_of: day, label: "Synthetic Comms Log", unexpected_directions: [], rows,
    sites: Object.fromEntries([...new Set(rows.map(r => r.site_ids))].filter(id=>!id.startsWith("L-")).map(id=>[id,rows.filter(r=>r.site_ids===id).map(r=>r.comms_id)])) };
}

function workFiles() {
  const refDay = (days) => new Date(Date.parse(day) - days * 86400000).toISOString().slice(0,10);
  const mirror = { nda_id: "NDA-907", nda_status: "With counterparty legal", nda_waiting_on: "Them — legal",
    nda_gates: "Package", nda_days_open: 13, nda_days_in_court: 1, stage_blocker: "NDA execution", stage_blocker_since: day };
  const agreement = (id, court, days, covered = "") => ({ ...mirror, nda_id: id, nda_waiting_on: court, nda_days_in_court: days,
    site_ids: covered, counterparty_firm: "Example Agreement " + id, counterparty_person: "", scope: "Test scope",
    nda_status: court.startsWith("Us") ? "With Moove legal" : "With counterparty legal", nda_waiting_on_since: refDay(days),
    nda_last_action_date: day, nda_form: "", nda_opened_date: refDay(24), nda_sent_date: "", nda_executed_date: "", source: "fixture", notes: "" });
  const register = [agreement("NDA-904","Us — signer",8),agreement("NDA-902","Them — legal",20,"Example confidential business"),
    agreement("NDA-903","Them — legal",16),agreement("NDA-905","Them — signer",0,"PIPE-PHX-9201"),
    agreement("NDA-908","Them — signer",2,"PIPE-LAS-9202; PIPE-LAS-9203"),
    {...agreement("NDA-909","—",0),nda_status:"Executed",nda_days_open:5}, {...agreement("NDA-910","—",0),nda_status:"Expired",nda_days_open:2}];
  const site = (id, blocker, days, extra = {}) => ({ site_id: id, label: "Example " + id, market: id.split("-")[1], stage: "1 Desk screen",
    next_step: "Review the test survey.", nda_id: "", stage_blocker: blocker, stage_blocker_since: refDay(days), ...extra });
  const sites = [
    site("LAND-PHX-9204","We owe a reply",2), site("LAND-LAS-9205","Our-side diligence",3,{label:"Closed example facility"}),
    site("PIPE-SNA-9206","Awaiting broker reply",28), site("PIPE-PHX-9207","Awaiting package",5),
    site("PIPE-PHX-9201","NDA execution",1,{nda_id:"NDA-905"}),site("PIPE-LAS-9202","NDA execution",1,{nda_id:"NDA-908"}),
    site("PIPE-LAS-9203","NDA execution",1,{nda_id:"NDA-908"}),
    site("PIPE-LAS-9208","Awaiting package",22,{next_step:"Keep parked as a suggested drop."}),
    site("PIPE-LAS-9209","Our-side diligence",16,{next_step:"Monitor only — parked at owner's direction."}),
    site("PIPE-PHX-9210","Awaiting package",8,{next_step:"Closed — fixture is complete."}),
    site("PIPE-PHX-9211","We owe a reply",10,{next_step:"Dropped after internal review."}),
    site("PIPE-PHX-9212","Our-side diligence",11,{next_step:"It stays dropped."}),
  ];
  const ndaSites = Object.fromEntries(["PIPE-LAS-0016","PIPE-LAS-0017","LAND-LAS-0001"].map(id => [id, mirror]));
  const nda = { source: "fixture", label: "Synthetic NDA register", as_of: day, register: [...register, agreement(mirror.nda_id,mirror.nda_waiting_on,1,Object.keys(ndaSites).join("; "))], sites: ndaSites };
  const loops = { source: "fixture", label: "Synthetic work queue", as_of: day, register, sites };
  return { nda, loops };
}

export function snapshotFiles() {
  const { deals, sites } = catalogs();
  const { nda, loops } = workFiles();
  const comms = communicationFiles();
  const rows = deals.map(f => f.properties);
  const active = rows.filter(r => r.stage_group !== "dropped" && r.broker_contacted);
  const counts = Object.fromEntries(Object.keys(markets).map(city => [city,active.filter(r => r.city === city).length]));
  const stages = ["universe","in_area","land","county","cleared","listed","contacted"].map(id => ({
    id, name: id, unit: id === "contacted" ? "deals" : "sites",
    total: id === "contacted" ? active.length : sites.length,
    by_city: id === "contacted" ? counts : Object.fromEntries(Object.keys(markets).map(city => [city,sites.filter(f => f.properties.city === city).length])),
    note: id === "contacted" ? "Deals in this city, in the categories you have on, with an outbound email or call to the broker on file. Dropped deals stay out. Census sites are a separate count." : "Synthetic cohort",
  }));
  const props = rows.map(({deal_id,kind,stage}) => ({deal_id,kind,stage}));
  const generated = {
    "deals.geojson": collection(deals), "sites.geojson": collection(sites),
    "funnel.json": { generated_at: day, workbook_as_of: day, stages, candidates: [] },
    "timeline.json": { generated_at: day, records: {"PIPE-PHX-0014":{folder_url:"https://drive.google.com/drive/folders/exampleFixtureFolder1", last_touched:day}},
      items: [{record_id:"PIPE-PHX-0014", event_id:"A-000002", date:day, type:"stage", summary:"Stage set to Dropped in the test workbook."}] },
    "comms.json": comms, "nda.json": {...nda,source:"workbook"}, "open-loops.json": {...loops,source:"workbook"},
    "financials.json": {sites:{}}, "pricing.json": {asOf:day, workbook:"Synthetic",markets:{},deals:{"PIPE-PHX-0001":{county_value:432100}}},
    "suggested_drops.json":[{id:"PIPE-PHX-0085",stage:"1 Desk screen",reason:"Layout needs review."}],
    "queue_changes.json": {events: rows.filter(r => r.kind === "pipeline").map(r => ({id:r.deal_id, siteId:r.deal_id, type:"stage", at:day,summary:"Sample routing event."})),baseline:{},activity:{},materials:{}},
    "build_report.json": {generated_at:day, census_rows:sites.length, in_area:sites.length},
    "changes.json": {new_sites:0,removed_sites:0,verdict_changes:0,stage_moves:0,sample_new:[],sample_verdicts:[],sample_stages:[]},
  };
  for (const name of ["depots","parcels","parcels-PHX","parcels-LAS","parcels-MIA","grid","areas","unscreened"]) generated[name + ".geojson"] = collection([]);
  const perAcreRows = [{id:"LAND-PHX-9401",price:"112000",acres:"0.553"}, {id:"LAND-PHX-9402",price:"220000",acres:"1.213"},
    {id:"PIPE-PHX-9403",price:"330000",acres:"0.887"}];
  const landSource = perAcreRows.slice(0,2).map(row=>({...row,source:"land",market:"PHX",segment:"Vacant land",status:"Listed",address:"Sample plot "+row.id,area:"Yes",checked:day}));
  const comps = ["PHX","LAS"].flatMap(market => Array.from({length:5}, (_,n) => ({
    id:"EXAMPLE-"+market+"-"+n, source:"land", market, address:"Sample "+n+" Comp Avenue",
    acres:"1", price:String(100000+n*15000), area:"Yes", status:"Listed", checked:day, segment:"Vacant land",
  })));
  const miami = {id:"PIPE-MIA-0080",market:"MIA",segment:"Car wash",stage:"1 Desk screen",
    acres:"1",asking:"140000",ebitda:"3000",label:"EBITDA",countyValue:"14000",countyBasis:"Sample assessment"};
  return {
    ...Object.fromEntries(Object.entries(generated).map(([name,doc]) => ["generated/" + name,doc])),
    "workbook_stages.json":{workbook_as_of:day, rows:props, pipeline:props.filter(d=>d.kind==="pipeline"), land:props.filter(d=>d.kind==="land")},
    "note_rewrites.json":{notes:{},deals:{"Check the sample drawing with reviewer approval.":"Check the sample drawing."}},
    "fixtures/nda.json":nda, "fixtures/open-loops.json":loops, "fixtures/comms.json":comms,
    "fixtures/public-next-step.json":{source:"fixture",deal_id:"PIPE-MIA-0080",signed_in_next_step:"Ask the broker for POS/car counts and tax returns.",public_next_step:"",dropped_fragments:["tax returns"]},
    "pricing/sources.json":{asOf:day,workbook:"Synthetic",land:[...landSource,...comps],sites:[{...perAcreRows[2],market:"PHX",segment:"Car wash",stage:"1 Desk screen"},miami],register:[],facts:[]},
  };
}
