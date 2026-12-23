import { afterEach, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PaseoPort, PortAgent } from "../src/mission/types.ts";
import { keepMail } from "../server/mediator.ts";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function manager(p: string): PortAgent {
  return { id: p + "-manager", status: "idle", title: "", background: true, cwd: "/", workspaceId: "w", createdAt: "",
    labels: { project: p, mission: "reporter", role: "lead" }, metadata: { mission: { key: p + "/reporter" } } };
}
function world() {
  const root = mkdtempSync(join(tmpdir(),"manager-updates-"));
  roots.push(root);
  const calls: { id: string; text: string; how: Parameters<PaseoPort["send"]>[2] }[] = [];
  const w = { mode: "on", now: Date.parse("2026-12-23T00:00:00Z"), opens: 0, fail: false, agents: [manager("p"),manager("q")], own: undefined as PortAgent[] | undefined };
  const send: PaseoPort["send"] = async (id,text,how) => {
    calls.push({id,text,how});
    if (w.fail) throw Error("lost reply");
    return { messageId: how.messageId, deliveryStatus: "queued" };
  };
  const daemon = { agents: async () => w.own ?? w.agents, send } as unknown as PaseoPort;
  const start = () => keepMail({ ledgerDir:root, everyMs:0, now:()=>w.now, cfg:()=>({ mediator:w.mode }),
    port:async()=>{ w.opens++; return { port: { agents:async()=>w.agents } as unknown as PaseoPort, at:()=>daemon, owner:()=>"home", tokened:()=>false, close:async()=>{} }; } });
  const add = (key: string, line: object) => {
    mkdirSync(join(root,key.split("/")[0]!),{recursive:true});
    appendFileSync(join(root,key+".jsonl"),JSON.stringify({ t:new Date(w.now).toISOString(), by:"paseo-leadone", text:"PRIVATE $(touch evil)", ...line })+"\n");
  };
  const leg = (key="p/a", state="ask") => add(key,{ kind:"leg",leg:"unsafe;exit",state });
  const read = () => add("p/reporter",{kind:"seen",upto:new Date(w.now).toISOString(),by:"paseo-p-manag"});
  let k = start();
  const tick = () => { w.now += 10000; return k.look(); };
  const restart = () => { k.close(); k=start(); };
  return { w, calls, add, leg, read, tick, restart };
}

test("no startup history, mail, manager echoes, baseline failure, chatter or quiet daemon polls", async()=>{
  const x=world();
  x.leg(); await x.tick();
  x.leg("p/reporter"); x.read();
  for (const kind of ["note","step","seen","msg","sent","delivered","open"]) x.add("p/a",{kind,stream:"-",baseline:"fail"});
  x.add("p/a",{kind:"result",when:"open",res:"fail"});
  x.add("p/a",{kind:"result",when:"verify",res:"ok"});
  x.leg("p/a","next");
  await x.tick(); x.restart(); await x.tick();
  expect(x.w.opens).toBe(0);
  expect(x.calls).toEqual([]);
});

test("one bounded queue per project, no raw ledger input, no repeats across restarts or while unread", async()=>{
  const x=world();
  await x.tick();
  for(let i=0;i<60;i++) x.leg("p/unsafe-"+i,"now");
  x.leg("p/b","done"); x.leg("q/c");
  expect(await x.tick()).toBe(2);
  expect(x.calls.map(c=>c.id).sort()).toEqual(["p-manager","q-manager"]);
  for (const {id,text,how} of x.calls) {
    expect(how).toMatchObject({steer:false,from:""});
    expect(how.interrupt).toBeFalsy();
    expect(how.messageId).toBeTruthy();
    expect(text).toContain("mission board "+id[0]);
    expect(text).toContain("mission news "+id[0]+" --mark");
    expect(text.toLowerCase()).toContain("coordination");
    expect(text).not.toMatch(/PRIVATE|unsafe|touch|exit/);
    expect(text.length).toBeLessThan(500);
  }
  x.restart(); await x.tick(); x.leg(); await x.tick(); x.restart(); await x.tick();
  expect(x.calls).toHaveLength(2);
  expect(x.w.opens).toBe(1);
  x.read(); await x.tick(); x.leg(); await x.tick();
  expect(x.calls).toHaveLength(3);
  expect(x.calls[2]!.how.messageId).not.toBe(x.calls[0]!.how.messageId);
});

test("only fresh asks, starts, completions, closes and failed checks trigger a refresh", async()=>{
  for(const event of [{kind:"leg",state:"ask"},{kind:"leg",state:"now"},{kind:"leg",state:"done"},{kind:"close",stream:"build.1"},
    {kind:"result",when:"verify",res:"fail"},{kind:"result",when:"close",res:"timeout"}]){
    const x=world(); await x.tick(); x.add("p/a",event); await x.tick();
    expect(x.calls).toHaveLength(1);
  }
});

test("off and shadow never wake a manager or replay history on enable",async()=>{
  const x=world();
  for(const mode of ["off","shadow"]){x.w.mode=mode; x.leg(); await x.tick();}
  x.w.mode="on"; await x.tick();
  expect(x.w.opens).toBe(0);
  x.leg(); await x.tick();
  expect(x.calls).toHaveLength(1);
});

test("failed delivery survives restart with the same request and recovers",async()=>{
  const x=world(); await x.tick(); x.w.fail=true; x.leg(); await x.tick();
  expect(x.calls).toHaveLength(1);
  x.restart(); x.w.fail=false; await x.tick(); await x.tick();
  expect(x.calls).toHaveLength(2);
  expect(x.calls[1]).toEqual(x.calls[0]!);
});

test("only a unique live reporter with matching birth metadata on its daemon receives updates",async()=>{
  const p=manager("p");
  for(const roster of [[],[manager("q")],[p,{...p,id:"twin"}],[{...p,metadata:{}}],[{...p,status:"closed"}],[{...p,status:"unknown"}],
    [{...p,metadata:{mission:{key:"q/reporter"}}}],[{...p,metadata:{mission:{key:"p/reporter",role:"doer"}}}],
    [{...p,labels:{...p.labels,role:"doer"}}]]){
    for(const own of [false,true]){
      const x=world(); await x.tick();
      if(own) x.w.own=roster; else x.w.agents=roster;
      x.leg(); await x.tick();
      expect(x.calls).toEqual([]);
    }
  }
});

test("post-restart changes and markers racing a later event are handled once", async () => {
  const x=world(); await x.tick();
  x.leg(); x.restart(); await x.tick();
  expect(x.calls).toHaveLength(1);
  x.read(); await x.tick();
  x.leg(); await x.tick();
  x.add("p/reporter",{kind:"seen",upto:new Date(x.w.now-1000).toISOString()});
  x.leg("p/b","done"); await x.tick();
  expect(x.calls).toHaveLength(3);
  x.leg(); x.read(); await x.tick(); x.restart(); await x.tick();
  expect(x.calls).toHaveLength(3);
});

test("missing manager backs off, rechecks ownership, and a disabled tick drops retries", async () => {
  const x=world(); await x.tick();
  x.w.agents=[]; x.leg(); await x.tick(); await x.tick();
  expect(x.w.opens).toBe(1);
  x.w.agents=[{...manager("p"),status:"running"}]; x.w.now+=60000;
  await x.tick();
  expect(x.calls).toHaveLength(1);
  x.read(); await x.tick(); x.w.fail=true; x.leg(); await x.tick();
  expect(x.calls).toHaveLength(2);
  x.w.mode="off"; await x.tick(); x.w.fail=false; x.w.mode="on"; x.restart(); await x.tick();
  expect(x.calls).toHaveLength(2);
});

test("unsafe project names and mismatched manager metadata cannot produce notifications", async () => {
  for (const p of ["bad;echo", "x".repeat(210)]) {
    const x=world(); await x.tick(); x.w.agents=[manager(p)];
    x.leg(p+"/a");
    await x.tick(); expect(x.calls).toHaveLength(0);
  }
  for (const tag of [{key:"p/reporter",project:"q"}, {key:"p/reporter",slug:"a"}, {key:"p/reporter",workspace:"elsewhere"}]) {
    const x=world(); await x.tick(); x.w.agents=[{...manager("p"),metadata:{mission:tag}}];
    x.leg(); await x.tick(); expect(x.calls).toHaveLength(0);
  }
});

test("a missed news marker never repeats a reminder or suppresses a later milestone indefinitely", async () => {
  const x = world();
  await x.tick();
  x.leg(); await x.tick();
  x.leg("p/b", "now"); await x.tick();
  x.w.now += 10 * 60_000;
  x.restart(); await x.tick();
  expect(x.calls.map(c => c.id)).toEqual(["p-manager"]);
  x.leg("q/b"); await x.tick();
  expect(x.calls.map(c => c.id)).toEqual(["p-manager", "q-manager"]);
  x.leg("p/c", "done"); await x.tick();
  expect(x.calls.map(c => c.id)).toEqual(["p-manager", "q-manager", "p-manager"]);
  expect(x.calls[2]!.text).toContain("Stay silent unless the human needs a decision, a blocker needs their help, or a requested outcome is verified.");
  x.w.now += 10 * 60_000;
  await x.tick();
  expect(x.calls).toHaveLength(3);
});
