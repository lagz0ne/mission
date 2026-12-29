import {test,expect} from "bun:test";
import {portOn} from "../server/daemon-port.ts";

test("lead starts on its own daemon's provider defaults and respects explicit models and disabled accounts",async()=>{
 const launched:unknown[]=[];
 const providers={work:{enabled:true}};
 const c={
  fetchWorkspaces:async()=>({entries:[{id:"w",workspaceDirectory:"/project"}]}),
  createAgent:async(args:unknown)=>{launched.push(args);return {id:"lead"}},
  getDaemonConfig:async()=>({config:{providers,agentProfiles:[
   {provider:"other",id:"mission-other",model:"wrong"},
   {provider:"work",id:"mission-work",model:"chosen",thinkingOptionId:"medium"}
  ]}})
 };
 const p=portOn(c);
 const request={workspace:"w",title:"demo",labels:{role:"lead"},mode:"auto",thinking:"high",provider:"work",prompt:"start"};
 await p.run(request);
 await p.run({...request,provider:"work/explicit"});
 expect(launched).toMatchObject([{model:"chosen",thinkingOptionId:"medium"},{model:"explicit",thinkingOptionId:"high"}]);
 await p.run({...request,provider:"work/chosen",selectedRole:true});
 expect(launched.at(-1)).toMatchObject({model:"chosen",thinkingOptionId:"high"});
 providers.work.enabled=false;
 await expect(p.run(request)).rejects.toThrow("disabled");
 expect(launched).toHaveLength(3);
});
