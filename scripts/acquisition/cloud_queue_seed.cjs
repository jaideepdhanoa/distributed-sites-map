// Build a source-free-of-content checkpoint from the verified private regional snapshot.
// Prints only to the invoking operator's private, protected destination on stdout.
const fs=require("node:fs");
const path=require("node:path");
const root=path.resolve(process.argv[2]);
const read=p=>JSON.parse(fs.readFileSync(path.join(root,p),"utf8"));
const factory=new Function(fs.readFileSync(path.join(__dirname,"cloud_queue_rows.js"),"utf8")+"\nreturn {hexSha256,rowEvidence};");
const {hexSha256,rowEvidence}=factory();
if(hexSha256("abc")!=="ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")throw Error("Hash implementation mismatch.");
const cfg=read("continuous/config.json"), queue=read("continuous/cloud-queue.json");
const asana=read("asana/runner-config.json").asana, state=read("continuous/asana/state/index.json");
const register=read("sheets/source-register.json");
const admin={owner:queue.account,service:queue.service,project:asana.project,books:[]};
const rows=[["asana",asana.project,"",JSON.stringify(Object.fromEntries(Object.entries(state.tasks).map(([id,t])=>[id,t.modifiedAt])))]];
for(const book of register.sources.filter(x=>x.availability==="in-scope"&&x.role==="regional")){
  const tabs=book.tabs.filter(t=>t.kind==="regional-current" || (t.kind==="regional-supplement"&&t.title==="Car Wash"));
  const selected=[];
  for(const tab of tabs){
    const snap=read("sheets/raw/"+book.id+"/"+tab.id+".json");
    const {rows:material,conflicts}=rowEvidence(snap.ranges[0]);
    const entries=Array.from(material,([key,item])=>[key,item.version]);
    const chunks=[];for(let i=0;i<entries.length;i+=120)chunks.push(JSON.stringify(Object.fromEntries(entries.slice(i,i+120))));
    rows.push(["sheets",book.id,String(tab.id),snap.sourceModifiedAt,...(chunks.length?chunks:["{}"])]);
    selected.push({id:tab.id,title:tab.title,kind:tab.kind,market:book.market==="per-tab"?tab.title:book.market});
  }
  if(selected.length)admin.books.push({id:book.id,tabs:selected});
}
console.log(JSON.stringify({config:admin,rows}));
