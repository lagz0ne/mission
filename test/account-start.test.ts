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

test("a named effort goes before the profile's only where the model offers it", async () => {
  const launched: { thinkingOptionId?: string }[] = [];
  let listed: unknown = { models: [{ id: "chosen", thinkingOptions: [{ id: "medium" }, { id: "high" }] }] };
  const p = portOn({
    fetchWorkspaces: async () => ({ entries: [{ id: "w", workspaceDirectory: "/project" }] }),
    createAgent: async (args: { thinkingOptionId?: string }) => { launched.push(args); return { id: "chat" }; },
    getDaemonConfig: async () => ({ config: { providers: {}, agentProfiles: [{ provider: "work", id: "mission-work", model: "chosen", thinkingOptionId: "medium" }] } }),
    listProviderModels: async () => listed,
  });
  const request = { workspace: "w", title: "demo", labels: { role: "lead" }, mode: "auto", thinking: "high", provider: "work", prompt: "start", namedEffort: true as const };
  await p.run(request);
  await p.run({ ...request, thinking: "max" });
  listed = { error: "no list" };
  await p.run(request);
  expect(launched.map((x) => x.thinkingOptionId)).toEqual(["high", "medium", "medium"]);
});

test("a doer and a reviewer keep the effort of their start: no profile default is read for them", async () => {
  const launched: { thinkingOptionId?: string; model?: string }[] = [];
  let read = 0;
  const p = portOn({
    fetchWorkspaces: async () => ({ entries: [{ id: "w", workspaceDirectory: "/project" }] }),
    createAgent: async (args: { thinkingOptionId?: string; model?: string }) => { launched.push(args); return { id: "agent" }; },
    getDaemonConfig: async () => { read++; return { config: { providers: {}, agentProfiles: [{ provider: "work", id: "mission-work", model: "chosen", thinkingOptionId: "medium" }] } }; },
  });
  for (const role of ["doer", "reviewer"]) for (const provider of ["work", "work/chosen"])
    await p.run({ workspace: "w", title: "demo", labels: { role }, mode: "auto", thinking: "high", provider, prompt: "start" });
  expect(launched.map((x) => x.thinkingOptionId)).toEqual(["high", "high", "high", "high"]);
  expect(read).toBe(0);
});
