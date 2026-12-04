// Work Mode Code Mode entry point: tools, repoDir and rootDir are supplied by the operator.
const paths=["connected_host.js","poll_connected_asana.js","poll_connected_sheets.js"];
const pieces=await Promise.allSettled(paths.map(async n=>{
  const r=await tools.exec_command({cmd:"cat scripts/acquisition/"+n,workdir:repoDir,max_output_tokens:12000});
  if(r.exit_code!==0) throw Error("Local connector worker unavailable.");
  return r.output;
}));
if(pieces.some(p=>p.status!=="fulfilled")) throw Error("Private connector host unavailable.");
const makeHost=new Function("tools","rootDir","repoDir","adapter",pieces[0].value);
const outcomes=await Promise.allSettled(["asana","sheets"].map(async (name,i)=>{
  const host=makeHost(tools,rootDir,repoDir,"connected_"+name);
  const worker=new Function("tools","host","return (async()=>{"+pieces[i+1].value+"})()");
  return await worker(tools,host);
}));
return Object.fromEntries(outcomes.map((v,i)=>[["asana","sheets"][i],v.status==="fulfilled"?v.value:{status:"private_poll_incomplete"}]));
