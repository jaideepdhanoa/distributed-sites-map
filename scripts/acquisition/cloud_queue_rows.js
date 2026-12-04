// Shared by the trusted native connector and the local bootstrap. No dependency on Node.
function hexSha256(value) {
  const bytes=Array.from(unescape(encodeURIComponent(value)), x=>x.charCodeAt(0));
  const bitLength=bytes.length*8;
  bytes.push(128);
  while(bytes.length%64!==56) bytes.push(0);
  for(let i=7;i>=0;i--) bytes.push(Math.floor(bitLength/2**(8*i))&255);
  const primes=[], constants=[], initial=[];
  for(let i=2;primes.length<64;i++){
    if(primes.some(p=>i%p===0)) continue;
    primes.push(i);
    constants.push(Math.floor((Math.cbrt(i)%1)*2**32));
    if(initial.length<8) initial.push(Math.floor((Math.sqrt(i)%1)*2**32));
  }
  const rotate=(n,v)=>(v>>>n)|(v<<(32-n));
  for(let start=0;start<bytes.length;start+=64){
    const words=[];
    for(let i=0;i<16;i++){
      const p=start+4*i;
      words.push((bytes[p]<<24)|(bytes[p+1]<<16)|(bytes[p+2]<<8)|bytes[p+3]);
    }
    for(let i=16;i<64;i++){
      const x=words[i-15], y=words[i-2];
      words.push((words[i-16]+(rotate(7,x)^rotate(18,x)^(x>>>3))+words[i-7]+(rotate(17,y)^rotate(19,y)^(y>>>10)))|0);
    }
    let [a,b,c,d,e,f,g,h]=initial;
    for(let i=0;i<64;i++){
      const t=(h+(rotate(6,e)^rotate(11,e)^rotate(25,e))+((e&f)^(~e&g))+constants[i]+words[i])|0;
      const u=((rotate(2,a)^rotate(13,a)^rotate(22,a))+((a&b)^(a&c)^(b&c)))|0;
      h=g;g=f;f=e;e=(d+t)|0;d=c;c=b;b=a;a=(t+u)|0;
    }
    [a,b,c,d,e,f,g,h].forEach((v,i)=>{initial[i]=(initial[i]+v)|0;});
  }
  return initial.map(v=>(v>>>0).toString(16).padStart(8,"0")).join("");
}
function canonical(value){
  if(Array.isArray(value))return value.map(canonical);
  if(value && typeof value==="object")return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])]));
  return value;
}
function columnName(n) {
  let s="";
  while(n>0){n--;s=String.fromCharCode(65+n%26)+s;n=Math.floor(n/26);}
  return s;
}
function gridBlock(grid) {
  const values=[], formulas=[], cellData={};
  for(const [r,row] of (grid.rowData||[]).entries()){
    const display=[], derived=[];
    for(const [c,cell] of (row.values||[]).entries()){
      if(!cell)continue;
      const typed=cell.userEnteredValue, effective=cell.effectiveValue, val=cell.formattedValue;
      const formula=typed?.formulaValue, detail={};
      if(val!=null && val!=="")display[c]=val;
      if(formula) derived[c]=formula;
      if(typed && !formula && (!("stringValue" in typed)||typed.stringValue!==val))detail.userEnteredValue=typed;
      if(effective && (formula||!("stringValue" in effective)||effective.stringValue!==val))detail.effectiveValue=effective;
      for(const k of ["note","hyperlink","chipRuns"])if(cell[k]&&(!Array.isArray(cell[k])||cell[k].length))detail[k]=cell[k];
      if(cell.textFormatRuns?.some(run=>run.format?.link))detail.textFormatRuns=cell.textFormatRuns;
      if(cell.userEnteredFormat?.textFormat?.link)detail.link=cell.userEnteredFormat.textFormat.link;
      if(Object.keys(detail).length)cellData[columnName(c+1)+(r+1)]=detail;
    }
    values.push(display);formulas.push(derived);
  }
  return {values,formulas,cellData};
}
function rowEvidence(block){
  const clean=x=>String(x??"").trim().normalize("NFKC").replace(/\s+/g," ").replace(/:+$/,"").toLowerCase();
  const header=block.values.findIndex(row=>row?.some(v=>["address","address / site name","site name / address"].includes(clean(v))));
  if(header<0)throw Error("Unknown tracker structure.");
  const headers=Array.from(block.values[header]||[],v=>v??null);
  const addressColumn=headers.findIndex(v=>["address","address / site name","site name / address"].includes(clean(v)));
  const nativeColumn=headers.findIndex(v=>clean(v)==="site id");
  const indexColumn=headers.findIndex(v=>clean(v)==="index");
  const evidenceByRow={};
  for(const [coord,details] of Object.entries(block.cellData||{})){
    const match=/^([A-Z]+)([0-9]+)$/.exec(coord);
    if(!match)throw Error("Invalid cell coordinate.");
    (evidenceByRow[match[2]]??={})[match[1]]=details;
  }
  const rows=new Map(), conflicts=new Set();
  for(let r=header+1;r<block.values.length;r++){
    const values=Array.from(block.values[r]||[],v=>v??null);
    const address=clean(values[addressColumn]);
    if(!address)continue;
    const count=values.filter(v=>v!=null&&String(v).trim()).length;
    if(["address","site name","site name / address"].includes(address) || (count<=3 &&
      (/^(q[1-4] )?(google )?maps?( links?)?$/.test(address) || address==="map of sites")))continue;
    const native=String(values[nativeColumn]??"").trim()||String(values[indexColumn]??"").trim();
    const key=hexSha256(JSON.stringify(native?["id",String(native).trim()]:["address",address]));
    const formulas=Array.from(block.formulas?.[r]||[],v=>v??null), cells=evidenceByRow[r+1]||{};
    const original=Array.from({length:headers.length},(_,c)=>{
      const detail={...(cells[columnName(c+1)]||{})};
      if(formulas[c]){delete detail.effectiveValue; delete detail.error;return [headers[c],formulas[c],detail];}
      return [headers[c],values[c]??null,detail];
    });
    const version=hexSha256(JSON.stringify(canonical(original)));
    if(rows.has(key)){conflicts.add(key); continue;}
    const cellData=Object.fromEntries(Object.entries(cells).map(([label,detail])=>[label+(r+1),detail]));
    rows.set(key,{version,headerRow:header+1,headers,rowNumber:r+1,row:{values,formulas,cellData}});
  }
  conflicts.forEach(k=>rows.delete(k));
  return {rows,conflicts};
}
