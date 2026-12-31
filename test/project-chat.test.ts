import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCli } from "../server/core/cli.ts";
import { loadConfig } from "../server/core/config.ts";
import { runOnApp } from "../server/send-app.ts";
import { fakePort, loadState } from "./fake-paseo.ts";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function world() {
  const root = mkdtempSync(join(tmpdir(), "project-chat-"));
  roots.push(root);
  const cfg = loadConfig({ HOME: root });
  cfg.projects = { p: root, q: root };
  cfg.ledgerDir = join(root, "ledgers");
  cfg.paseoHome = join(root, "paseo");
  cfg.mediator = "on";
  const file = join(root, "fake.json"), hand = join(cfg.ledgerDir, "_reporter/p/docs/handoff");
  const ledger = join(cfg.ledgerDir, "p/reporter.jsonl");
  for (const dir of [hand,join(root,"docs/handoff"),join(cfg.paseoHome,"agents/w"),join(cfg.ledgerDir,"p"),join(cfg.ledgerDir,"q")]) mkdirSync(dir,{recursive:true});
  writeFileSync(file, JSON.stringify({ agents:[], workspaces:[], schedules:[], calls:[], seq:0 }));
  const state = () => loadState(file);
  const save = (s: ReturnType<typeof state>) => writeFileSync(file, JSON.stringify(s));
  const port = fakePort(file, Date.now());
  const run = (core: boolean, argv = ["reporter","p"], agentId = "") => {
    const deps = { cfg, cwd:root, agentId, check: async () => { throw Error("no checks"); }, paseo: async () => port };
    return core ? runCli(argv, deps) : runOnApp(argv, deps);
  };
  return { root, cfg, ledger, hand, port, state, save, run };
}

for (const core of [true, false]) {
  const name = core ? "plugin" : "app CLI";
  test(name + " serializes simultaneous first opens and reuses a background Project chat", async () => {
    const w = world(), start = w.port.run;
    w.port.run = async r => { await Bun.sleep(40); return start(r); };
    const results = await Promise.all([w.run(core),w.run(core),w.run(!core)]);
    expect(results.map(r => r.code)).toEqual([0,0,0]);
    const s = w.state();
    expect(s.agents).toHaveLength(1);
    expect(s.workspaces).toHaveLength(1);
    const a = s.agents[0]!;
    expect(a.labels).toMatchObject({project:"p", mission:"reporter", role:"lead"});
    const reuse = 'reporter: lead ' + a.id.slice(0,7) + '. Talk to it in Paseo, or: mission send p/reporter "..."\n';
    expect(results.map(r=>r.stdout).sort()).toEqual([a.id+"\n", reuse, reuse].sort());
    expect((await w.run(core,["status"])).stdout).not.toContain("reporter");
    expect((await w.run(core,["status","p/reporter"])).stdout).toContain("reporter");
    a.background = true;
    w.save(s);
    expect((await w.run(core)).stdout).toBe(reuse);
    writeFileSync(join(w.root,"docs/handoff/reporter.md"),"legacy");
    expect((await w.run(core,["list"])).stdout).not.toContain("reporter");
    expect(w.state().calls.filter(c => c.op === "run")).toHaveLength(1);
  });
  test(name + " reopens a parked reporter once on reuse, even before its first send", async () => {
    const w = world();
    expect((await w.run(core)).code).toBe(0);
    writeFileSync(w.ledger, JSON.stringify({ kind: "step", stream: "-", by: "human", text: "retired: parked" }) + "\n");
    for (let i = 0; i < 2; i++) expect((await w.run(core)).stdout).toContain("reporter: lead ");
    const rows = readFileSync(w.ledger, "utf8").trim().split("\n").map(l => JSON.parse(l));
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({ kind: "step", stream: "-", text: "restarted: mission start" });
    expect(w.state().agents).toHaveLength(1);
  });
  test(name + " refuses ambiguity, fails safely on a lost start response and recovers by discovery", async () => {
    const w = world(), start = w.port.run;
    w.port.run = async r => { await start(r); throw Error("lost response"); };
    expect((await w.run(core)).code).toBe(1);
    expect((await w.run(core)).stdout).toContain("reporter: lead");
    const s = w.state();
    s.agents.push({...s.agents[0]!, id:"second-1234"});
    w.save(s);
    const r = await w.run(core);
    expect(r.code).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain("more than one lead");
    expect(w.state().calls.filter(c=>c.op==="run")).toHaveLength(1);
  });
  test(name + " stops on failed discovery or empty start ID and releases the lock for retry", async () => {
    const w = world(), { agents, run } = w.port;
    w.port.agents = async () => { throw Error("offline"); };
    expect((await w.run(core)).code).toBe(1);
    expect(w.state().workspaces).toHaveLength(0);
    w.port.agents = agents;
    w.port.run = async () => "";
    expect((await w.run(core)).code).toBe(1);
    w.port.run = run;
    expect((await w.run(core)).code).toBe(0);
    expect(w.state().agents).toHaveLength(1);
    expect(w.state().workspaces).toHaveLength(1);
  });
  test(name + " keeps reporter history and gives fresh and resumed chats the same project boundaries", async () => {
    for (const resumed of [false,true]) {
      const w = world(), page = join(w.hand,"reporter.md");
      if (resumed) {
        writeFileSync(page,"# Stale owner p/gone and closed questions\n");
        writeFileSync(join(w.hand,"README.md"),"old template");
        writeFileSync(w.ledger,'{"kind":"step","stream":"-","text":"old"}\n');
      }
      expect((await w.run(core)).code).toBe(0);
      const prompt = w.state().calls.find(c=>c.op==="run")!.prompt;
      for (const word of ["Project chat",page,"preferences","sources","secrets","--ask","mission send p/","subagents","queue"]) expect(prompt).toContain(word);
      expect(prompt).not.toContain("Ask the human for the right order");
      expect(prompt).not.toContain("End a turn only");
      expect(prompt).toContain("Stay silent");
      expect(prompt).toContain("verified result");
      expect(prompt).not.toContain("welcome or update");
      expect(prompt).not.toContain("report to the human has 5 parts");
      expect(prompt).toContain("Do not ask again what a lead has pinned (mission pin p/<slug>): name the mission. What the human took off stays off.");
      // 2600 before the words on a decision (shared/decisions.ts, the human's order of 12-28)
      // 3900 before the two hidden lines (shared/hidden-lines.ts, the human's word of 12-28)
      // 4400 before the manager owned progress (the human's role model, 12-31 00:45 UTC). The lead text gave up more than this
      // took: test/roles.test.ts holds the four texts together to their old length
      expect(prompt.length).toBeLessThan(5700);
      if (resumed) {
        expect(prompt).toContain("Resume");
        expect(prompt.indexOf("mission board p")).toBeLessThan(prompt.indexOf(page));
        expect(prompt).toContain("potentially stale");
        expect(prompt).toContain("Recheck owners and outstanding questions");
        expect(readFileSync(page,"utf8")).toBe("# Stale owner p/gone and closed questions\n");
        expect(readFileSync(join(w.hand,"README.md"),"utf8")).toBe("old template");
        expect(readFileSync(w.ledger,"utf8")).toBe('{"kind":"step","stream":"-","text":"old"}\n');
      }
    }
  });
  test(name + " queues mandates and questions to the project owner, without false receipts", async () => {
    const w = world();
    await w.run(core);
    const s = w.state(), rep = s.agents[0]!;
    writeFileSync(join(w.cfg.paseoHome,"agents/w",rep.id+".json"),JSON.stringify(rep));
    for (const project of ["p","q"]) {
      s.agents.push({...rep,id:project+"-target",labels:{project,mission:"task",role:"lead"},metadata:{mission:{key:project+"/task"}}});
      writeFileSync(join(w.cfg.ledgerDir,project,"task.jsonl"),"");
    }
    w.save(s);
    const send = (...args:string[]) => w.run(core,["send",...args],rep.id);
    expect((await send("p/task","ship")).code).toBe(0);
    expect((await send("p/task","which?","--ask")).code).toBe(0);
    expect((await send("q/task","outside")).code).toBe(1);
    const sent = w.state().calls.filter(c=>c.op==="send");
    expect(sent.map(c=>[c.to,c.steer])).toEqual([["p-target",false],["p-target",false]]);
    expect(sent[0]!.text).toContain("the human's word");
    expect(sent[1]!.text).toContain("Question from the reporter");
    expect(sent[1]!.text).toContain('mission send p/reporter "..." --now');
    expect((await send("p/missing","unknown")).code).toBe(1);
    const duplicate = w.state();
    duplicate.agents.push({...duplicate.agents[1]!,id:"duplicate",background:true});
    w.save(duplicate);
    expect((await send("p/task","ambiguous")).code).toBe(1);
    duplicate.agents.pop();
    w.save(duplicate);
    expect(w.state().calls.filter(c=>c.op==="send")).toHaveLength(2);
    const file = join(w.cfg.paseoHome,"agents/w",rep.id+".json");
    for (const patch of [{archivedAt:"yesterday"}, {metadata:{}}, {metadata:{mission:{key:"p/task"}}}, {metadata:{mission:{key:"p/reporter",role:"doer"}}}]) {
      writeFileSync(file,JSON.stringify({...rep,...patch}));
      expect((await send("p/task","spoofed")).code).toBe(1);
    }
    writeFileSync(file,JSON.stringify(rep));
    expect(w.state().calls.filter(c=>c.op==="send")).toHaveLength(2);
    const before = readFileSync(w.ledger,"utf8");
    w.save({...w.state(),fail:{send:"offline"}});
    expect((await send("p/task","failed")).code).toBe(1);
    expect(readFileSync(w.ledger,"utf8")).toBe(before);
  });
}
