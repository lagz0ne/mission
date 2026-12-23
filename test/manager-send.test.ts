import { expect, test } from "bun:test";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tryFlock } from "../server/core/lock.ts";
import { runCli } from "../server/core/cli.ts";
import { runOnApp } from "../server/send-app.ts";
import { fakePort, loadState } from "./fake-paseo.ts";
import { agents, buildWorld, fixtures, NOW, ROOT, STATE, worldConfig } from "./world.ts";

const { l0, l1, rep } = agents(fixtures());
const peer = "alpha/levuh-r", source = "alpha/muke-zamur", manager = "alpha/reporter";
const ledger = (key: string) => readFileSync(join(ROOT, "ledgers", key + ".jsonl"), "utf8");
const sent = () => loadState(STATE).calls.filter(c => c.op === "send");
const run = (core: boolean, to: string, flags: string[] = [], linked = false) => {
  const deps = { cfg: { ...worldConfig(), mediator: "on" as const }, agentId: linked ? "far" : l1.id, cwd: ROOT,
    check: async () => { throw Error("no checks"); }, paseo: async () => fakePort(STATE, NOW) };
  const argv = ["send", to, "need evidence", ...flags];
  return core ? runCli(argv, { ...deps, ...(linked ? { linkedMission: source } : {}) }) : runOnApp(argv, deps);
};

for (const core of [true, false]) {
  const name = core ? "core" : "app";
  test(name + " queues coordination and replies only to the manager", async () => {
    buildWorld();
    const before = ledger(peer), old = ledger(manager);
    for (const flags of [[], ["--now"], ["--ask"]]) {
      const r = await run(core, peer, flags);
      expect(r.code).toBe(0);
      expect(r.stdout).toContain(rep.id);
      expect(r.stdout).not.toContain(l0.id);
    }
    expect((await run(core, manager)).code).toBe(0);
    expect(sent()).toHaveLength(4);
    for (const [i, call] of sent().entries()) {
      expect(call).toMatchObject({ to: rep.id, steer: false });
      for (const text of ["Coordination", source, i === 3 ? manager : peer, "need evidence"]) expect(call.text).toContain(text);
      expect(call.text).not.toContain("the human's word");
    }
    expect(sent()[1]!.text).toContain("--now");
    expect(sent()[2]!.text).toContain("--ask");
    expect(ledger(peer)).toBe(before);
    if (!core) {
      const lines = ledger(manager).slice(old.length).trim().split("\n").map(l => JSON.parse(l));
      expect(lines.map(l => l.kind)).toEqual(Array(4).fill(["msg", "delivered"]).flat());
      expect(lines[0]).toMatchObject({from:source,cls:"now",text:sent()[0]!.text});
      expect(lines[1].id).toBe(lines[0].id);
    }
  });
  test(name + " refuses missing, ambiguous and unverified managers without a fallback", async () => {
    for (const kind of ["missing","duplicate","untagged","doer","wrong","archived"]) {
      buildWorld();
      const state = loadState(STATE), row = state.agents.find(a=>a.id===rep.id)!;
      if (kind === "missing") state.agents = state.agents.filter(a=>a!==row);
      if (kind === "duplicate") state.agents.push({...row,id:"duplicate",background:true});
      if (kind === "untagged") row.metadata = {};
      if (kind === "doer") row.metadata = {mission:{key:manager,role:"doer"}};
      if (kind === "wrong") row.metadata = {mission:{key:peer}};
      if (kind === "archived") row.archivedAt = new Date(NOW).toISOString();
      writeFileSync(STATE,JSON.stringify(state));
      const before = ledger(peer), old = ledger(manager);
      for (const to of [peer, manager]) {
        const r = await run(core,to,["--now"]);
        expect(r.code).toBe(1);
        expect(r.stderr).toContain(manager);
        expect(r.stderr).toMatch(/mission (doctor|reporter)/);
      }
      expect(sent()).toHaveLength(0);
      expect(ledger(peer)).toBe(before);
      expect(ledger(manager)).toBe(old);
    }
  });
  test(name + " manager send failure never falls back or records acceptance", async () => {
    buildWorld();
    const before = ledger(peer), old = ledger(manager);
    writeFileSync(STATE,JSON.stringify({...loadState(STATE),fail:{send:"offline"}}));
    expect((await run(core,peer,["--now"])).code).toBe(1);
    expect(ledger(peer)).toBe(before);
    expect(ledger(manager).slice(old.length)).not.toContain('"delivered"');
    expect(sent().every(c=>c.to===rep.id)).toBe(true);
  });
  test(name + " cannot bypass manager routing if the local lead file is missing", async () => {
    buildWorld();
    unlinkSync(join(worldConfig().paseoHome, "agents", "d1", l1.id + ".json"));
    const before = ledger(peer);
    const r = await run(core,peer,["--now"]);
    expect(r.code).toBe(0);
    expect(sent()[0]?.to).toBe(rep.id);
    expect(ledger(peer)).toBe(before);
  });
  test(name + " holds the manager lock and leaves the peer unlocked through delivery", async () => {
    buildWorld();
    const port = fakePort(STATE,NOW), send = port.send;
    const blocked: string[] = [];
    port.send = async (...args) => {
      for (const slug of ["reporter","levuh-r"]) {
        const lock = await tryFlock(join(ROOT,"ledgers","alpha","." + slug + ".lock"),0);
        if (lock === "busy") blocked.push(slug);
        else await lock();
      }
      return send(...args);
    };
    const deps = { cfg: worldConfig(), cwd: ROOT, agentId: l1.id, paseo: async () => port, check: async () => { throw Error("no checks"); } };
    const r = await (core ? runCli : runOnApp)(["send",peer,"blocked on tests","--now"],deps);
    expect(r.code).toBe(0);
    expect(blocked).toEqual(["reporter"]);
  });
  test(name + " preserves self delivery", async () => {
    buildWorld();
    expect((await run(core,source,["--now"])).code).toBe(0);
    expect(sent()[0]).toMatchObject({to:l1.id, steer:false});
  });
}

test("a bound remote core lead also queues to the manager", async () => {
  buildWorld();
  expect((await run(true,peer,[],true)).code).toBe(0);
  expect(sent()[0]).toMatchObject({to:rep.id,steer:false,from:""});
});

test("explicit FYI waits in the manager inbox with its intended destination", async () => {
  buildWorld();
  const before = ledger(peer), old = ledger(manager);
  const r = await run(false,peer,["--fyi"]);
  expect(r.stdout).toContain("mission inbox " + manager);
  expect(sent()).toHaveLength(0);
  expect(ledger(peer)).toBe(before);
  const line = JSON.parse(ledger(manager).slice(old.length));
  expect(line).toMatchObject({from:source,cls:"fyi"});
  for (const word of [peer,"--fyi","need evidence","Coordination"]) expect(line.text).toContain(word);
});
