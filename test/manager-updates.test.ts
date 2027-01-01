import { afterEach, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PaseoPort, PortAgent } from "../src/mission/types.ts";
import { QUIET_MS } from "../server/manager-updates.ts";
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
  const w = { mode: "on", now: Date.parse("2026-12-23T00:00:00Z"), opens: 0, fail: false, agents: [manager("p"),manager("q")], own: undefined as PortAgent[] | undefined, refuse: () => "" };
  const send: PaseoPort["send"] = async (id,text,how) => {
    calls.push({id,text,how});
    if (w.fail) throw Error("lost reply");
    const why = w.refuse();
    if (why) throw Error("Failed to send message: " + why);
    return { messageId: how.messageId, deliveryStatus: "queued" };
  };
  const daemon = { agents: async () => w.own ?? w.agents, send } as unknown as PaseoPort;
  const said: string[] = [];
  const start = () => keepMail({ ledgerDir:root, everyMs:0, now:()=>w.now, say: line => said.push(line), cfg:()=>({ mediator:w.mode }),
    port:async()=>{ w.opens++; return { port: { agents:async()=>w.agents } as unknown as PaseoPort, at:()=>daemon, owner:()=>"home", tokened:()=>false, close:async()=>{} }; } });
  const add = (key: string, line: object) => {
    mkdirSync(join(root,key.split("/")[0]!),{recursive:true});
    appendFileSync(join(root,key+".jsonl"),JSON.stringify({ t:new Date(w.now).toISOString(), by:"paseo-leadone", text:"PRIVATE $(touch evil)", ...line })+"\n");
  };
  let legs = 0;
  // each a leg of its own, so that an ask is one that becomes ask
  const leg = (key="p/a", state="ask", name="unsafe;exit"+legs++) => add(key,{ kind:"leg",leg:name,state });
  const read = () => add("p/reporter",{kind:"seen",upto:new Date(w.now).toISOString(),by:"paseo-p-manag"});
  // the goal loop (goal-loop.test.ts) has nothing to say here: for it all of this is from before its first start
  writeFileSync(join(root, ".goal-loop.json"), JSON.stringify({ version: 1, start: 9e15, missions: {}, out: [] }));
  let k = start();
  const tick = () => { w.now += 10000; return k.look(); };
  /** looks as the controller does, each 10 s, until so long from now */
  const wait = async (ms: number) => { let sent = 0; for (const end = w.now + ms; w.now < end;) sent += await tick(); return sent; };
  const restart = () => { k.close(); k=start(); };
  return { w, root, calls, said, add, leg, read, tick, wait, restart };
}

test("a broken reporter lock leaves that update pending and other projects go ahead", async () => {
  const x = world(), lock = join(x.root, "p", ".reporter.lock");
  x.leg("p/a", "done"); x.leg("q/a", "done"); await x.tick();
  // The ledger stays readable but the lock cannot be created, even for root.
  symlinkSync("missing/lock", lock);
  x.leg("p/a"); x.leg("q/a"); await x.tick();
  expect(x.calls.map(c => c.id)).toEqual(["q-manager"]);
  await x.wait(60_000);
  expect(x.said.filter(s => s.includes("manager update for p waits:"))).toHaveLength(1);
  rmSync(lock);
  expect(await x.wait(50_000)).toBe(0);
  expect(await x.tick()).toBe(1);
  expect(x.calls.map(c => c.id)).toEqual(["q-manager", "p-manager"]);
});

test("no startup history, mail, manager echoes, baseline failure, chatter or quiet daemon polls", async()=>{
  const x=world();
  x.leg(); await x.tick();
  x.leg("p/reporter"); x.read();
  for (const kind of ["note","step","seen","msg","sent","delivered","open"]) x.add("p/a",{kind,stream:"-",baseline:"fail"});
  x.add("p/a",{kind:"result",when:"open",res:"fail"});
  x.add("p/a",{kind:"result",when:"verify",res:"ok"});
  x.leg("p/a","next");
  await x.tick(); x.restart(); await x.wait(2*QUIET_MS);
  expect(x.w.opens).toBe(0);
  expect(x.calls).toEqual([]);
});

test("news that Paseo already has from a controller before the sender's name counts as sent; any other failure is tried again", async()=>{
  const x=world();
  let why="agent_request_key_conflict";
  x.w.refuse=()=>why;
  x.leg("p/b","done"); await x.tick();
  x.leg(); expect(await x.tick()).toBe(1);
  await x.wait(5*60_000);
  expect(x.calls).toHaveLength(1);
  const y=world();
  why="lost reply"; y.w.refuse=()=>why;
  y.leg("p/b","done"); await y.tick();
  y.leg(); expect(await y.tick()).toBe(0);
  why=""; expect(await y.tick()).toBe(1);
  expect(new Set(y.calls.map(c=>c.how.messageId)).size).toBe(1);
});

test("one bounded queue per project, no raw ledger input, no repeats across restarts or while unread", async()=>{
  const x=world();
  await x.tick();
  for(let i=0;i<60;i++) x.leg("p/unsafe-"+i,"now");
  x.leg("p/b","done"); x.leg("p/b"); x.leg("q/c");
  expect(await x.tick()).toBe(2);
  expect(x.calls.map(c=>c.id).sort()).toEqual(["p-manager","q-manager"]);
  for (const {id,text,how} of x.calls) {
    expect(how).toMatchObject({steer:false,from:"mission"});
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

test("starts, completions, closes and failed checks trigger a refresh after half an hour; an ask and a stop at once", async()=>{
  const DOER="0a1b2c3d-0000-4000-8000-0123456789ab", RETIRED="retired: 2 open streams parked; claims freed: none; uncommitted files its leads edited: none. Start again: mission start p/a";
  for(const event of [{kind:"leg",state:"now"},{kind:"leg",state:"done"},{kind:"close",stream:"build.1"},
    {kind:"result",when:"verify",res:"fail"},{kind:"result",when:"close",res:"timeout"}]){
    const x=world(); await x.tick(); x.add("p/a",event);
    expect(await x.wait(QUIET_MS)).toBe(0);
    expect(await x.tick()).toBe(1);
    expect(await x.wait(2*QUIET_MS)).toBe(0);
  }
  for(const event of [{kind:"leg",leg:"ship",state:"ask"},{kind:"step",stream:"-",text:"decided: doer "+DOER+" stop: it is done"},{kind:"step",stream:"-",text:RETIRED}]){
    const x=world(); await x.tick(); x.add("p/a",event);
    expect(await x.tick()).toBe(1);
    expect(await x.wait(2*QUIET_MS)).toBe(0);
  }
  // the same in someone's own words, on a stream or as a note, is no stop, and it is no change either
  for(const event of [{kind:"step",stream:"-",text:"I stopped the doer"},{kind:"step",stream:"-",text:"decided: doer 0a1b2c3 stop: x"},{kind:"step",stream:"-",text:"retired: the old plan"},
    {kind:"step",stream:"-",text:"decided: reviewer "+DOER+" stop: it has read enough"},
    {kind:"step",stream:"build.1",text:RETIRED},{kind:"note",leg:"build",text:"decided: doer "+DOER+" stop: x"},{kind:"msg",stream:"-",text:RETIRED},{kind:"step",stream:"-",text:"we installed it"}]){
    const x=world(); await x.tick(); x.add("p/a",event);
    expect(await x.wait(2*QUIET_MS)).toBe(0);
  }
});

test("one ordinary wake for a project in half an hour: what comes meanwhile goes with it, and what comes after it waits for the next", async()=>{
  const x=world(); await x.tick();
  const from=x.w.now, at: string[]=[], run=async(min: number)=>{ while(x.w.now<from+min*60_000) if(await x.tick()) at.push(((x.w.now-from)/60_000).toFixed(1)); };
  // the first change after a quiet half hour starts the wait, and nothing goes at once
  x.leg("p/a","now"); await run(12); x.leg("p/b","done"); await run(29); x.leg("p/a","done"); await run(35);
  // the next wake is half an hour after the last one, not after the change
  x.leg("p/c","now"); await run(59); x.leg("p/c","done"); await run(100);
  // it was quiet for longer: again a full wait
  x.leg("p/a","now"); await run(170);
  expect(at).toEqual(["30.2","60.2","130.2"]);
  expect(new Set(x.calls.map(c=>c.how.messageId)).size).toBe(3);
});

test("an ask during a wait goes at once, carries what waited, and the half hour starts again; the same words again wait, other words are a new question", async()=>{
  const x=world(); await x.tick();
  x.leg("p/a","now"); await x.wait(20*60_000);
  x.leg("p/b","ask","ship");
  expect(await x.tick()).toBe(1);
  // what waited went with it: nothing goes at the end of the first half hour
  expect(await x.wait(15*60_000)).toBe(0);
  x.leg("p/b","ask","ship"); x.leg("p/a","done");
  expect(await x.wait(14*60_000)).toBe(0);
  expect(await x.wait(2*60_000)).toBe(1);
  // it was answered and asks again
  x.read(); await x.tick(); x.leg("p/b","now","ship"); x.leg("p/b","ask","ship");
  expect(await x.tick()).toBe(1);
  // still an ask, with other words: a new question, also after a restart; then the same words of it
  const ask=(text: string)=>x.add("p/b",{kind:"leg",leg:"ship",state:"ask",text});
  x.read(); await x.tick(); x.restart(); ask("another question");
  expect(await x.tick()).toBe(1);
  x.read(); await x.tick(); ask("another question");
  expect(await x.wait(20*60_000)).toBe(0);
  x.read(); await x.tick(); ask("a third one");
  expect(await x.tick()).toBe(1);
  // the other project has a half hour of its own
  x.leg("q/a","now");
  expect(await x.wait(QUIET_MS)).toBe(0);
  expect(await x.tick()).toBe(1);
  expect(x.calls.at(-1)!.id).toBe("q-manager");
});

test("the clock goes back two hours: a change waits its half hour from there and no longer, an ask its minute, and a retry its minute", async()=>{
  const back=(x: ReturnType<typeof world>)=>{ x.w.now-=2*3_600_000; };
  // after a wake
  const a=world(); await a.tick(); a.leg(); await a.tick(); back(a); a.leg("p/b","now");
  expect(await a.wait(QUIET_MS-10_000)).toBe(0); expect(await a.wait(30_000)).toBe(1);
  // in the first wait
  const b=world(); await b.tick(); b.leg("p/a","now"); await b.wait(10*60_000); back(b);
  expect(await b.wait(QUIET_MS-10_000)).toBe(0); expect(await b.wait(30_000)).toBe(1);
  // an ask behind a wake that nobody read
  const c=world(); await c.tick(); c.leg(); await c.tick(); back(c); c.leg();
  expect(await c.wait(50_000)).toBe(0); expect(await c.wait(30_000)).toBe(1);
  // no project chat was there
  const d=world(), all=d.w.agents; await d.tick(); d.w.agents=[]; d.leg(); await d.tick(); back(d); d.w.agents=all;
  expect(await d.wait(60_000)).toBe(1);
});

test("a stop whose line has a time from before the last news mark wakes once, and an ask that was read is not in a hurry", async()=>{
  const STOP="decided: doer 0a1b2c3d-0000-4000-8000-0123456789ab stop: x", old=(x: ReturnType<typeof world>)=>new Date(x.w.now-60_000).toISOString();
  for(const same of [false,true]){
    const x=world(); await x.tick(); const t=old(x); x.read(); if(!same) await x.tick();
    x.add("p/a",{t,kind:"step",stream:"-",text:STOP});
    expect(await x.tick()).toBe(1);
    expect(await x.wait(2*QUIET_MS)).toBe(0);
  }
  // a change after that stop is judged by its own time again
  const z=world(); await z.tick(); z.add("p/a",{kind:"step",stream:"-",text:STOP}); await z.tick(); z.leg("p/a","done"); z.read();
  expect(await z.wait(2*QUIET_MS)).toBe(0);
  // the ask and the mark that read it come in one look, with a change after the mark: only that one waits
  const y=world(); await y.tick(); y.leg(); y.read(); y.w.now+=5000; y.leg("p/b","now");
  expect(await y.wait(QUIET_MS)).toBe(0); expect(await y.tick()).toBe(1);
});

test("two asks close together, the first not read: the second goes a minute after it, with no new change", async()=>{
  const x=world(); await x.tick();
  x.leg(); expect(await x.tick()).toBe(1);
  x.leg(); expect(await x.wait(50_000)).toBe(0);
  expect(await x.tick()).toBe(1);
  expect(await x.wait(2*QUIET_MS)).toBe(0);
});

test("a restart in the middle of a wait changes nothing, and a send that fails at its end goes again with the same id", async()=>{
  const x=world(); await x.tick();
  x.leg("p/a","done"); await x.wait(17*60_000);
  x.restart();
  expect(await x.wait(13*60_000)).toBe(0);
  x.w.fail=true; await x.tick();
  expect(x.calls).toHaveLength(1);
  x.restart(); x.w.fail=false;
  expect(await x.wait(QUIET_MS)).toBe(1);
  expect(x.calls).toHaveLength(2);
  expect(x.calls[1]).toEqual(x.calls[0]!);
  // the time of the last wake is on disk too
  x.leg("p/a","now"); await x.tick(); x.restart();
  const from=x.w.now;
  while(x.calls.length<3) await x.tick();
  expect(x.w.now-from).toBeLessThanOrEqual(QUIET_MS);
  expect(await x.wait(2*QUIET_MS)).toBe(0);
});

test("an ask is read while its wake could not go: ordinary news that came after it waits, with an id of its own", async()=>{
  // no project chat for two hours, or a send whose reply is lost
  for(const how of ["none","lost"]){
    const x=world(), all=x.w.agents; await x.tick();
    if(how==="none") x.w.agents=[]; else x.w.fail=true;
    x.leg(); await x.wait(2*3_600_000);
    const tried=x.calls.length, mark=x.w.now; x.w.now+=5000; x.leg("p/b","now"); await x.tick(); x.add("p/reporter",{kind:"seen",upto:new Date(mark).toISOString()});
    x.w.agents=all; x.w.fail=false;
    expect(await x.wait(QUIET_MS-30_000)).toBe(0);
    x.restart();
    expect(await x.wait(20_000)).toBe(1);
    // Paseo takes the id of the first one as delivered already: this wake would not come
    if(how==="lost"){ expect(tried).toBeGreaterThan(0); expect(x.calls.at(-1)!.how.messageId).not.toBe(x.calls[0]!.how.messageId); }
    expect(await x.wait(2*QUIET_MS)).toBe(0);
  }
  // a new ask in the look that reads the first one goes at once
  const y=world(); await y.tick(); y.w.fail=true; y.leg(); await y.tick(); y.read(); y.w.now+=5000; y.leg("p/b"); y.w.fail=false;
  expect(await y.tick()).toBe(1);
  expect(y.calls[1]!.how.messageId).not.toBe(y.calls[0]!.how.messageId);
  // the mark is older than the ask, which is still due: one wake more than needed when the first one came after all, and none is lost
  const z=world(); await z.tick(); const before=z.w.now-60_000; z.w.fail=true; z.leg(); await z.tick(); z.add("p/reporter",{kind:"seen",upto:new Date(before).toISOString()}); z.w.fail=false;
  expect(await z.tick()).toBe(1);
  expect([z.calls[1]!.text,z.calls[1]!.how.messageId===z.calls[0]!.how.messageId]).toEqual([z.calls[0]!.text,false]);
}, 30_000);

test("a wake whose reply was lost, a mark that reads its ask, news after it, and a controller that comes back when the wait is over: the wake goes with an id of its own", async()=>{
  const x=world(); await x.tick();
  x.w.fail=true; x.leg(); await x.tick(); expect(x.calls).toHaveLength(1);
  const mark=x.w.now; x.w.now+=5000; x.leg("p/b","now"); await x.tick(); x.add("p/reporter",{kind:"seen",upto:new Date(mark).toISOString()});
  // the controller is away until the news is due: its first look reads the mark and sends
  x.w.now+=QUIET_MS; x.w.fail=false; x.restart();
  const before=x.calls.length; expect(await x.tick()).toBe(1); expect(x.calls).toHaveLength(before+1);
  expect(x.calls.at(-1)!.how.messageId).not.toBe(x.calls[0]!.how.messageId);
  expect(await x.wait(2*QUIET_MS)).toBe(0);
});

test("a clock that went back is on disk at once, and a restart keeps the last wake and an ask that waits", async()=>{
  const state=(x: ReturnType<typeof world>)=>JSON.parse(readFileSync(join(x.root,".manager-updates.json"),"utf8")).projects.p, HOURS=2*3_600_000;
  // each time by itself: the file has it before anything else changes, and a new controller that starts later goes on from there
  const a=world(); await a.tick(); a.leg("p/a","now"); await a.tick(); a.w.now-=HOURS; await a.tick();
  expect(state(a).since).toBe(a.w.now);
  a.restart(); expect(await a.wait(QUIET_MS-10_000)).toBe(0); expect(await a.wait(20_000)).toBe(1);
  const b=world(); await b.tick(); b.leg(); await b.tick(); b.w.now-=HOURS; await b.tick();
  expect([state(b).woke,state(b).unreadSince]).toEqual([b.w.now,b.w.now]);
  // the second ask waits for its minute, over a restart
  const c=world(); await c.tick(); c.leg(); expect(await c.tick()).toBe(1); c.leg(); await c.wait(20_000); c.restart();
  expect(await c.wait(30_000)).toBe(0); expect(await c.tick()).toBe(1);
  // an ordinary change five minutes after a wake that was read goes half an hour after the wake, over a restart
  const d=world(); await d.tick(); d.leg(); expect(await d.tick()).toBe(1); d.read(); await d.wait(5*60_000); d.leg("p/b","now"); await d.wait(60_000); d.restart();
  expect(await d.wait(QUIET_MS-6*60_000-10_000)).toBe(0); expect(await d.wait(20_000)).toBe(1);
});

test("news that the chat read by itself drops what waited, but not a change that came after it", async()=>{
  const x=world(); await x.tick();
  x.leg("p/a","done"); await x.wait(10*60_000); x.read();
  expect(await x.wait(2*QUIET_MS)).toBe(0);
  // its wait ended with it: the next change waits a whole half hour
  x.leg("p/a","done");
  expect(await x.wait(QUIET_MS)).toBe(0);
  expect(await x.tick()).toBe(1);
  x.read(); await x.wait(QUIET_MS);
  x.leg("p/a","now"); await x.wait(10*60_000);
  const mark=x.w.now; x.w.now+=5000; x.leg("p/b","done"); await x.tick();
  x.add("p/reporter",{kind:"seen",upto:new Date(mark).toISOString()});
  expect(await x.wait(2*QUIET_MS)).toBe(1);
  // an ask was read before a later change that waits: that one is not in a hurry
  const y=world(); await y.tick(); y.leg(); await y.tick(); y.leg(); await y.tick();
  const read=y.w.now; y.w.now+=5000; y.leg("p/b","now"); await y.tick();
  y.add("p/reporter",{kind:"seen",upto:new Date(read).toISOString()});
  expect(await y.wait(20*60_000)).toBe(0);
  expect(await y.wait(QUIET_MS)).toBe(1);
  // an ask that waits for its minute is read meanwhile
  x.leg(); await x.tick(); x.leg(); await x.tick(); x.read();
  const n=x.calls.length;
  await x.wait(2*QUIET_MS);
  expect(x.calls).toHaveLength(n);
});

test("a state file from before the half hour reads: what waited there goes, an ask since then at once, an old stop never", async()=>{
  const old=(x: ReturnType<typeof world>, p: object, counts: object)=>writeFileSync(join(x.root,".manager-updates.json"),JSON.stringify({counts,projects:{p}}));
  const stop={kind:"step",stream:"-",text:"decided: doer 0a1b2c3d-0000-4000-8000-0123456789ab stop: x"};
  // nothing new: no wake, though its ledger has an ask and a stop from before
  const a=world(); a.leg(); a.add("p/a",stop); old(a,{seen:0},{"p/a":1});
  expect(await a.wait(2*QUIET_MS)).toBe(0);
  // it is written anew with what is an ask there, so after a restart a plain change is one
  expect(JSON.parse(readFileSync(join(a.root,".manager-updates.json"),"utf8")).urgents).toEqual({"p/a":2});
  a.restart(); a.leg("p/a","now"); expect(await a.tick()).toBe(0); a.read(); await a.tick();
  a.add("p/a",stop); expect(await a.tick()).toBe(1);
  // none of its ledgers has an ask: it is of the new kind all the same
  const n=world(); n.leg("p/a","now"); old(n,{seen:0},{"p/a":1}); await n.tick();
  expect(JSON.parse(readFileSync(join(n.root,".manager-updates.json"),"utf8")).urgents).toEqual({});
  // a change waited there, behind a wake that was not read
  const b=world(); b.leg(); old(b,{seen:0,unreadSince:b.w.now,later:b.w.now},{"p/a":1});
  expect(await b.wait(QUIET_MS)).toBe(0);
  expect(await b.tick()).toBe(1);
  // a wake was on its way: the same id
  const c=world(); c.leg(); old(c,{seen:0,later:c.w.now,pending:"the-id"},{"p/a":1});
  expect(await c.tick()).toBe(1);
  expect(c.calls[0]!.how.messageId).toBe("the-id");
  // an ask that came while no controller ran
  const d=world(); d.leg(); d.leg(); old(d,{seen:0},{"p/a":1});
  expect(await d.tick()).toBe(1);
});

test("a ledger that was written anew, with fewer asks and more of the rest, is no news", async()=>{
  const x=world(); await x.tick(); x.leg(); await x.tick(); x.read(); await x.tick(); x.restart();
  rmSync(join(x.root,"p/a.jsonl")); x.leg("p/a","now"); x.leg("p/a","done");
  expect(await x.wait(2*QUIET_MS)).toBe(0);
  x.leg(); expect(await x.tick()).toBe(1);
});

test("only counts, times and the id of a wake come to the file", async()=>{
  const x=world(); await x.tick();
  x.leg("p/a","now"); x.leg("p/b"); x.leg("q/a","done"); x.add("q/a",{kind:"step",stream:"-",text:"decided: doer 0a1b2c3d-0000-4000-8000-0123456789ab stop: PRIVATE"});
  x.w.fail=true; await x.tick(); x.w.fail=false;
  const state=()=>JSON.parse(readFileSync(join(x.root,".manager-updates.json"),"utf8"));
  const some=state(); await x.wait(60_000); x.leg("p/a","done"); await x.tick();
  for(const s of [some,state()]){
    expect(Object.keys(s).sort()).toEqual(["counts","projects","urgents"]);
    for(const n of [...Object.values(s.counts),...Object.values(s.urgents)]) expect(typeof n).toBe("number");
    for(const p of Object.values(s.projects) as object[]) for(const [k,v] of Object.entries(p)) expect({k,t:typeof v}).toEqual({k,t:k==="pending"?"string":"number"});
    expect(JSON.stringify(s)).not.toMatch(/PRIVATE|unsafe|0a1b2c3d/);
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
  expect(x.calls).toHaveLength(2);
  await x.wait(QUIET_MS);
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
  expect(x.calls.map(c => c.id)).toEqual(["p-manager", "q-manager"]);
  await x.wait(20 * 60_000);
  expect(x.calls.map(c => c.id)).toEqual(["p-manager", "q-manager", "p-manager"]);
  expect(x.calls[2]!.text).toContain("Stay silent unless the human needs a decision, a blocker needs their help, or a requested outcome is verified.");
  await x.wait(2 * QUIET_MS);
  expect(x.calls).toHaveLength(3);
});
