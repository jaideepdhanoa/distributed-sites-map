async function provider(call,args) {
  const res=await call(args);
  if(res.isError) throw Error("Connected project read failed.");
  const payload=JSON.parse(res.content[0].text);
  if(!payload.data)throw Error("Invalid connected response.");
  return payload;
}
const settings=await host("settings");
try {
  const user=(await provider(tools.mcp__codex_apps__asana_get_me,{})).data;
  if(user.email.toLowerCase()!==settings.account.toLowerCase())throw Error("Unexpected project account.");
  const manifest=[];
  let offset;
  do {
    const page=await provider(tools.mcp__codex_apps__asana_get_tasks,{project:settings.project,limit:100,completed_since:"1970-01-01T00:00:00Z",opt_fields:"gid,modified_at",...(offset?{offset}:{})});
    manifest.push(...page.data);
    offset=page.next_page?.offset;
  } while(offset);
  const packet={account:user.email,project:settings.project,capturedAt:new Date().toISOString(),manifest,complete:true};
  const work=await host("plan",packet);
  const tasks=[];
  for(let start=0;start<work.readIds.length;start+=5) {
    const batch=await Promise.allSettled(work.readIds.slice(start,start+5).map(async id=>{
      const details=await provider(tools.mcp__codex_apps__asana_get_task,{task_id:id,comment_limit:50});
      const t=details.data;
      if(!Array.isArray(t.comments)||t.comments.length>=50)throw Error("Source comment inventory needs a full export.");
      const a=[];let pos;
      do{
        const page=await provider(tools.mcp__codex_apps__asana_get_attachments,{parent:id,limit:100,...(pos?{offset:pos}:{})});
        a.push(...page.data); pos=page.next_page?.offset;
      }while(pos);
      return {...t,attachments:a};
    }));
    if(batch.some(x=>x.status!=="fulfilled"))throw Error("Incomplete project evidence; retry required.");
    tasks.push(...batch.map(x=>x.value));
  }
  const result=await host("commit",{...packet,...work,tasks});
  return {...result,delivery:"private_staging_only"};
} catch(error) {
  await host("failure");
  throw Error("Asana intake poll incomplete. Check the private health file.");
}
