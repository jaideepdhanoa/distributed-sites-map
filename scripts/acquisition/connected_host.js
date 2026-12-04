// Work Mode Code Mode body. The scheduler supplies tools, rootDir and repoDir.
const quote = s => "'" + s.replaceAll("'", "'\\''") + "'";
async function host(action, packet) {
  const cmd = "umask 077\n" + (packet ? "stty -echo -icanon\n" : "") +
    "PYTHONDONTWRITEBYTECODE=1 python3 scripts/acquisition/"+adapter+".py --private-root " + quote(rootDir) + " " + action;
  let run = await tools.exec_command({cmd,workdir:repoDir,tty:Boolean(packet),yield_time_ms:400,max_output_tokens:24000});
  let output=run.output||"";
  while(packet && run.session_id && !output.includes("READY")) {
    run=await tools.write_stdin({session_id:run.session_id,chars:"",yield_time_ms:1000,max_output_tokens:24000});
    output+=run.output||"";
  }
  if(packet){
    if(!run.session_id || !output.includes("READY"))throw Error("Private packet receiver unavailable.");
    const payload=JSON.stringify(packet);
    for(let i=0;i<payload.length;i+=12000){
      run=await tools.write_stdin({session_id:run.session_id,chars:payload.slice(i,i+12000),yield_time_ms:50,max_output_tokens:100});
      if(!run.session_id)throw Error("Private packet was interrupted.");
    }
    run=await tools.write_stdin({session_id:run.session_id,chars:"\n",yield_time_ms:1000,max_output_tokens:24000});
    output=run.output||"";
  }
  while(run.session_id && run.exit_code===undefined) {
    run=await tools.write_stdin({session_id:run.session_id,chars:"",yield_time_ms:1000,max_output_tokens:24000});
    output+=run.output||"";
  }
  if(run.exit_code!==0)throw Error("Private "+action+" failed.");
  return JSON.parse(output.trim());
}
return host;
