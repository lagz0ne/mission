// Who owns a terminal (src/mission/terms.ts): the record beside the ledgers, and mission term writing it.
import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { createScope, resource } from "@tinkered/core";
import { makeTestClock } from "@tinkered/core/testing";

import { disk } from "../../server/disk.ts";
import { type Opener, paseoLink } from "../../cmds/link.ts";
import { hostOf } from "../../src/mission/deps.ts";
import { mission } from "../../src/mission/index.ts";
import { endOwned, endTerminal, ownTerminal, readOwners } from "../../src/mission/terms.ts";
import type { Host, PaseoPort, PortTerminal } from "../../src/mission/types.ts";
import { fakePort } from "../fake-paseo.ts";
import { NOW, ROOT, STATE, worldConfig } from "../world.ts";

const LEAD = "bbbbbbbb-2222-4222-8222-222222222222";
const HOME = `${ROOT}/terms-home`;
const cfg = { ...worldConfig(), cacheDir: `${HOME}/cache`, ledgerDir: `${HOME}/ledgers`, paseoHome: `${HOME}/.paseo`, otherHome: "", pastHome: "", projects: { alpha: `${HOME}/alpha` } };
/** An agent record as Paseo keeps it; a lead of a mission when labels say so. */
const agent = (id: string, labels: Record<string, string>, raw?: string): void => {
  const f = join(cfg.paseoHome, "agents", "terms", id + ".json");
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, raw ?? JSON.stringify({ id, labels }));
};
const fresh = (): void => { rmSync(HOME, { recursive: true, force: true }); };
const FILE = `${cfg.ledgerDir}/terminals.jsonl`;

async function scope(p: PaseoPort = fakePort(STATE, NOW), agentId = "") {
  const said = { out: "", err: "" };
  const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }): Host => ({ ...disk, out: (t) => { said.out += t; }, say: (l) => { said.out += l + "\n"; }, err: (t) => { said.err += t; } }) });
  const fake = resource({ label: "test.paseo", factory: (): Opener => ({ open: async () => ({ port: p, close: async () => {} }) }) });
  const app = mission({ cfg, host: hostOf({ backend: host }), paseo: paseoLink({ opener: fake }) });
  const live = await createScope({ clock: makeTestClock({ now: NOW }), capsules: [exits({ file: process.env.TINKER_EXITS }), app] }).ready;
  return { live, app, said, agentId };
}

test("the owners: the last own of a terminal holds, an end takes it away, a broken line is passed over", async () => {
  fresh();
  const { live } = await scope();
  expect([...(await live.run(readOwners, {})).keys()]).toEqual([]);
  await live.run(ownTerminal, { input: { id: "t1", owner: "alpha/one", name: "apt", made: true } });
  await live.run(ownTerminal, { input: { id: "t2", owner: "alpha", name: "shell", made: false } });
  await live.run(ownTerminal, { input: { id: "t1", owner: "beta/two", name: "apt", made: true } });
  writeFileSync(FILE, readFileSync(FILE, "utf8") + '{"kind":"own","id":"t9"\n{"kind":"own","id":"t8","owner":"../x"}\n');
  await live.run(endTerminal, { input: { id: "t2" } });
  const owners = await live.run(readOwners, {});
  expect([...owners.values()]).toEqual([{ id: "t1", owner: "beta/two", name: "apt", by: "human", t: "2026-12-01T04:00:00Z", made: true, handedTo: "" }]);
  // the file is the ledger's kind of line, at the root of the ledgers (no project folder reads it)
  expect(readFileSync(FILE, "utf8").split("\n")[0]).toBe('{"t":"2026-12-01T04:00:00Z","by":"human","kind":"own","id":"t1","owner":"alpha/one","name":"apt","made":true}');
  await live.close();
});

test("an owner is a mission or a project, and a terminal has an id", async () => {
  const { live } = await scope();
  for (const [id, owner, err] of [
    ["t1", "", 'owner: a mission <project>/<slug> or a project <project>, not ""'],
    ["t1", "a/b/c", 'owner: a mission <project>/<slug> or a project <project>, not "a/b/c"'],
    ["t1", "../x", 'owner: a mission <project>/<slug> or a project <project>, not "../x"'],
    ["", "alpha", "give the terminal's id"],
  ] as const) {
    const own = async () => live.run(ownTerminal, { input: { id, owner, name: "", made: true } });
    await expect(own()).rejects.toThrow(err);
  }
  await live.close();
});

test("mission term gives its terminal to the caller's mission while it runs, and ends the record after", async () => {
  fresh();
  agent(LEAD, { project: "alpha", mission: "term-x", role: "lead" });
  const seen: string[] = [];
  const base = fakePort(STATE, NOW);
  const p: PaseoPort = {
    ...base,
    agents: async () => [{ id: LEAD, title: "lead", status: "running", labels: {}, metadata: {}, workspaceId: "w1", cwd: ROOT, createdAt: "2026-12-01T00:00:00Z", background: false }],
    setAgentMetadata: async () => {},
    openTerminal: async () => "t7",
    followTerminal: async (_id, chunk) => {
      // while the human types, the terminal has its owner
      seen.push(readFileSync(FILE, "utf8"));
      chunk("\r\n[mission-term-x exit 0]\r\n");
      return "";
    },
    killTerminal: async () => {},
  };
  const { live, app } = await scope(p);
  const code = await live.run(app.main, { input: { argv: ["term", "--", "true"], agentId: LEAD, taskActor: "", cwd: ROOT } });
  // the made-up screen has no mark of this run, so term says the terminal ended first: the record ends all the same
  expect(code).toBe(1);
  expect(seen[0]).toContain('"kind":"own","id":"t7","owner":"alpha/term-x","name":"For you: true","made":true');
  expect([...(await live.run(readOwners, {})).keys()]).toEqual([]);
  expect(readFileSync(FILE, "utf8").trim().split("\n").map((l) => JSON.parse(l).kind)).toEqual(["own", "end"]);
  await live.close();
});

/** A made-up daemon with these terminals live; what it was asked to end. */
function daemon(ids: string[], lists = true) {
  const killed: string[] = [], typed: [string, string][] = [];
  const live = (): PortTerminal[] => ids.filter((i) => !killed.includes(i)).map((id) => ({ id, name: `shell ${id}`, workspaceId: "w1", cwd: ROOT, createdAt: "2026-12-01T01:00:00Z" }));
  const p: PaseoPort = { ...fakePort(STATE, NOW), ...(lists ? {
    listTerminals: async () => live(),
    killTerminal: async (id: string) => { killed.push(id); },
    captureTerminal: async (id: string) => [`$ sudo apt update   `, `[sudo] password for you: ${id}`],
    typeTerminal: async (id: string, data: string) => { typed.push([id, data]); },
  } : {}) };
  return { p, killed, typed };
}
async function terms(argv: string[], p: PaseoPort, agentId = "") {
  const { live, app, said } = await scope(p);
  const code = await live.run(app.main, { input: { argv: ["terms", ...argv], agentId, taskActor: "", cwd: ROOT } });
  await live.close();
  return { code, ...said };
}
async function own(rows: [string, string][], made = true) {
  const { live } = await scope();
  for (const [id, owner] of rows) await live.run(ownTerminal, { input: { id, owner, name: `for ${owner}`, made } });
  await live.close();
}

test("terms lists each live terminal with its owner, unmanaged when it has none; a lead sees its mission's only", async () => {
  fresh();
  agent(LEAD, { project: "alpha", mission: "term-x", role: "lead" });
  await own([["t1", "alpha/term-x"], ["t2", "alpha"]]);
  const d = daemon(["t1", "t2", "t3"]);
  const all = await terms([], d.p);
  expect(all).toEqual({ code: 0, err: "", out: "ID\tOWNER\tAGE\tNAME\nt1\talpha/term-x\t3h\tfor alpha/term-x\nt2\talpha\t3h\tfor alpha\nt3\tunmanaged\t3h\tshell t3\n" });
  // an agent on no mission may use none
  expect((await terms([], d.p, "dddddddd-4444-4444-8444-444444444444")).out).toBe("no terminals of your mission\n");
  const mine = await terms([], d.p, LEAD);
  expect(mine.out).toBe("ID\tOWNER\tAGE\tNAME\nt1\talpha/term-x\t3h\tfor alpha/term-x\n");
  expect((await terms([], daemon([]).p)).out).toBe("no terminals\n");
  expect((await terms([], daemon(["t2"]).p, LEAD)).out).toBe("no terminals of alpha/term-x\n");
  expect(d.killed).toEqual([]);
  // one terminal two members list (the home's link to a host and that host's own daemon) shows once
  expect((await terms([], daemon(["t3", "t3"]).p)).out).toBe("ID\tOWNER\tAGE\tNAME\nt3\tunmanaged\t3h\tshell t3\n");
});

test("terms --sweep ends the listed terminals of a gone owner, keeps the record of one not listed, keeps the unmanaged", async () => {
  fresh();
  agent(LEAD, { project: "alpha", mission: "live", role: "lead" });
  // t3 and t10 are not listed: their host may not answer (server/many-port.ts), so their records stay; t10's owner is gone
  await own([["t1", "alpha/gone"], ["t2", "alpha/live"], ["t3", "alpha/live"], ["t4", "alpha"], ["t5", "omega"], ["t10", "alpha/gone"]]);
  // the human's own shell, given to a mission later, and one handed to a mission whose lead is gone
  await own([["t7", "alpha/gone"]], false);
  const { appendFileSync } = await import("node:fs");
  appendFileSync(FILE, '{"kind":"hand","id":"t4","to":"alpha/gone"}\n');
  const d = daemon(["t1", "t2", "t4", "t5", "t6", "t7"]);
  const r = await terms(["--sweep"], d.p);
  expect(r.code).toBe(0);
  expect(r.out).toBe([
    "ended t1 (for alpha/gone): its owner alpha/gone is gone",
    "took back t4 from alpha/gone: its lead is gone",
    "ended t5 (for omega): its owner omega is gone",
    "forgot t7 (for alpha/gone): its owner alpha/gone is gone; it is the human's, kept",
    "unmanaged: t6 (shell t6), kept: give it an owner or end it",
    "sweep: 2 ended, 1 unmanaged, 2 not listed (kept: its host may not answer)",
    "",
  ].join("\n"));
  expect(d.killed).toEqual(["t1", "t5"]);
  const { live } = await scope();
  const left = await live.run(readOwners, {});
  expect([...left.keys()]).toEqual(["t2", "t3", "t4", "t10"]);
  expect(left.get("t4")?.handedTo).toBe("");
  await live.close();
  // one Paseo cannot end: said, the rest go on, exit 1, its record stays
  await own([["t8", "alpha/gone"], ["t9", "alpha/gone"]]);
  const e = daemon(["t8", "t9"]);
  const stuck: PaseoPort = { ...e.p, killTerminal: async (id: string) => { if (id === "t8") throw new Error("busy"); e.killed.push(id); } };
  const s = await terms(["--sweep"], stuck);
  expect(s.code).toBe(1);
  expect(s.out).toContain("could not end t8: busy\nended t9 (for alpha/gone): its owner alpha/gone is gone\n");
  expect(s.out).toEndWith(", 1 not ended\n");
});

test("terms refuses: a wrong option, a lead's sweep, a sweep while an agent record does not read, no terminals", async () => {
  fresh();
  agent(LEAD, { project: "alpha", mission: "live", role: "lead" });
  const d = daemon(["t1"]);
  expect(await terms(["--all"], d.p)).toEqual({ code: 1, out: "", err: "mission: terms: --all is not an option: mission terms [--sweep | --read <terminal> | --keys <terminal> <text> [--enter]]\n" });
  expect(await terms(["--sweep", "x"], d.p)).toEqual({ code: 1, out: "", err: "mission: terms: --sweep x is not an option: mission terms [--sweep | --read <terminal> | --keys <terminal> <text> [--enter]]\n" });
  expect((await terms(["--read"], d.p)).code).toBe(1);
  expect((await terms(["--keys", "t1"], d.p)).code).toBe(1);
  expect((await terms(["--keys", "t1", "x", "--now"], d.p)).code).toBe(1);
  expect((await terms(["--sweep"], d.p, LEAD)).err).toBe("mission: terms --sweep is the human's: it ends the terminals of every mission whose lead is gone\n");
  expect((await terms([], daemon([], false).p)).err).toBe("mission: this way to Paseo has no terminals: run the mission bin on the daemon\n");
  const failing: PaseoPort = { ...d.p, listTerminals: async () => { throw new Error("daemon down"); } };
  expect(await terms([], failing)).toEqual({ code: 1, out: "", err: "Error: daemon down\n" });
  await own([["t1", "alpha/gone"]]);
  agent("cccccccc-3333-4333-8333-333333333333", {}, "{not json");
  expect((await terms(["--sweep"], d.p)).err).toBe("mission: an agent record does not read (mission doctor names it): the sweep ends nothing until it does\n");
  expect(d.killed).toEqual([]);
});

test("retire's part: endOwned ends the live terminals of one owner and closes their records; one Paseo cannot end stays", async () => {
  fresh();
  await own([["t1", "alpha/x"], ["t2", "alpha/x"], ["t3", "alpha/y"], ["t4", "alpha/x"]]);
  await own([["t5", "alpha/x"]], false);
  const { appendFileSync } = await import("node:fs");
  appendFileSync(FILE, '{"kind":"hand","id":"t3","to":"alpha/x"}\n');
  const d = daemon(["t1", "t3", "t4", "t5"]);
  const p: PaseoPort = { ...d.p, killTerminal: async (id: string) => { if (id === "t4") throw new Error("busy"); d.killed.push(id); } };
  const { live } = await scope();
  // a list that fails changes nothing (the hand-over is taken back first, as the mission goes)
  const blind: PaseoPort = { ...p, listTerminals: async () => { throw new Error("down"); } };
  expect(await live.run(endOwned, { input: { P: blind, owner: "alpha/x" } })).toEqual([]);
  expect([...(await live.run(readOwners, {})).keys()]).toEqual(["t1", "t2", "t3", "t4", "t5"]);
  expect(await live.run(endOwned, { input: { P: p, owner: "alpha/x" } })).toEqual(["t1"]);
  // t5 was the human's: forgotten, not ended
  expect(d.killed).toEqual(["t1"]);
  const left = await live.run(readOwners, {});
  expect([...left.keys()]).toEqual(["t3", "t4"]);
  expect(left.get("t3")?.handedTo).toBe("");
  // keys handed to the mission it owns too go back, even when the list fails
  appendFileSync(FILE, '{"kind":"hand","id":"t4","to":"alpha/x"}\n');
  expect(await live.run(endOwned, { input: { P: blind, owner: "alpha/x" } })).toEqual([]);
  expect((await live.run(readOwners, {})).get("t4")?.handedTo).toBe("");
  // an owner with nothing, or a way to Paseo with no terminals: nothing to do
  expect(await live.run(endOwned, { input: { P: p, owner: "alpha/z" } })).toEqual([]);
  expect(await live.run(endOwned, { input: { P: daemon([], false).p, owner: "alpha/y" } })).toEqual([]);
  await live.close();
});

test("a lead reads and types only into a terminal its mission owns or the human handed to it", async () => {
  fresh();
  agent(LEAD, { project: "alpha", mission: "term-x", role: "lead" });
  await own([["t1", "alpha/term-x"], ["t2", "alpha"], ["t3", "alpha"]]);
  const { live } = await scope();
  // the human hands t2 over (the app writes this line), and t4, a shell with no owner
  const { appendFileSync } = await import("node:fs");
  appendFileSync(FILE, '{"t":"2026-12-01T04:00:00Z","by":"human","kind":"hand","id":"t2","to":"alpha/term-x"}\n{"t":"2026-12-01T04:00:00Z","by":"human","kind":"hand","id":"t4","to":"alpha/term-x"}\n');
  expect((await live.run(readOwners, {})).get("t2")?.handedTo).toBe("alpha/term-x");
  await live.close();
  const d = daemon(["t1", "t2", "t3", "t4"]);
  expect((await terms([], d.p, LEAD)).out).toBe("ID\tOWNER\tAGE\tNAME\nt1\talpha/term-x\t3h\tfor alpha/term-x\nt2\talpha (handed to alpha/term-x)\t3h\tfor alpha\nt4\tunmanaged (handed to alpha/term-x)\t3h\tshell t4\n");
  expect(await terms(["--read", "t2"], d.p, LEAD)).toEqual({ code: 0, err: "", out: "$ sudo apt update\n[sudo] password for you: t2\n" });
  expect(await terms(["--keys", "t1", "y"], d.p, LEAD)).toEqual({ code: 0, err: "", out: "sent to t1\n" });
  expect(await terms(["--keys", "t2", "ls", "--enter"], d.p, LEAD)).toEqual({ code: 0, err: "", out: "sent to t2\n" });
  expect(await terms(["--keys", "t3", "ls"], d.p, LEAD)).toEqual({ code: 1, out: "", err: "mission: terminal t3 is not alpha/term-x's: the human hands it over from the Terminals list of the Mission app\n" });
  expect((await terms(["--read", "t3"], d.p, "dddddddd-4444-4444-8444-444444444444")).err).toBe("mission: terminal t3 is not your mission's: the human hands it over from the Terminals list of the Mission app\n");
  expect((await terms(["--read", "t8"], d.p, LEAD)).err).toBe("mission: no live terminal t8: mission terms lists them\n");
  // no agent id proves no human: the human types in the app
  expect((await terms(["--keys", "t3", "q"], d.p)).err).toBe("mission: the human types in a terminal in the Mission app; --read and --keys are a lead's, for a terminal of its mission\n");
  expect(d.typed).toEqual([["t1", "y"], ["t2", "ls\r"]]);
  // a new owner ends the hand-over
  await own([["t2", "beta"]], false);
  expect((await terms(["--read", "t2"], d.p, LEAD)).err).toBe("mission: terminal t2 is not alpha/term-x's: the human hands it over from the Terminals list of the Mission app\n");
  // a way to Paseo that lists but cannot read or type
  const half: PaseoPort = { ...d.p, captureTerminal: undefined, typeTerminal: undefined };
  expect((await terms(["--read", "t1"], half, LEAD)).err).toBe("mission: this way to Paseo has no terminals: run the mission bin on the daemon\n");
  expect((await terms(["--keys", "t1", "y"], half, LEAD)).err).toBe("mission: this way to Paseo has no terminals: run the mission bin on the daemon\n");
  const failing: PaseoPort = { ...d.p, captureTerminal: async () => { throw new Error("gone"); }, typeTerminal: async () => { throw new Error("gone"); } };
  expect((await terms(["--read", "t1"], failing, LEAD)).err).toBe("Error: gone\n");
  expect((await terms(["--keys", "t1", "y"], failing, LEAD)).err).toBe("Error: gone\n");
});

test("a password the human types never reaches the lead, the ledgers, the owners record or the cache", async () => {
  fresh();
  agent(LEAD, { project: "alpha", mission: "term-x", role: "lead" });
  const SECRET = "hunter2-correct-horse";
  const keys: string[] = [];
  const base = fakePort(STATE, NOW);
  let script = "";
  const p: PaseoPort = {
    ...base,
    agents: async () => [{ id: LEAD, title: "lead", status: "running", labels: {}, metadata: {}, workspaceId: "w1", cwd: ROOT, createdAt: "2026-12-01T00:00:00Z", background: false }],
    setAgentMetadata: async () => {},
    openTerminal: async (r) => { script = r.args[1] ?? ""; return "t7"; },
    // as sudo does: the prompt shows, the keys go in and are not echoed, then the command's output and the mark
    followTerminal: async (_id, chunk) => {
      chunk("[sudo] password for you: ");
      keys.push(SECRET + "\r");
      const mark = /'(mission-term-[0-9a-f]+)'/.exec(script)?.[1] ?? "";
      chunk("\r\nupdated 3 packages\r\n\r\n[" + mark + " exit 0]\r\n");
      return "";
    },
    killTerminal: async () => {},
  };
  const { live, app, said } = await scope(p);
  const code = await live.run(app.main, { input: { argv: ["term", "--", "sudo", "dnf", "upgrade"], agentId: LEAD, taskActor: "", cwd: ROOT } });
  await live.close();
  expect(code).toBe(0);
  expect(said.out).toBe("[sudo] password for you: \nupdated 3 packages\n");
  expect(keys).toEqual([SECRET + "\r"]);
  expect(said.out + said.err).not.toContain(SECRET);
  // every file the tools wrote under their home (ledgers, terminals.jsonl, the cache and the telemetry spool)
  const { readdirSync, statSync } = await import("node:fs");
  const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const f = join(d, n); return statSync(f).isDirectory() ? walk(f) : [f]; });
  const written = walk(HOME).filter((f) => !f.includes("/.paseo/"));
  expect(written.some((f) => f.endsWith("terminals.jsonl"))).toBe(true);
  for (const f of written) expect(readFileSync(f, "utf8")).not.toContain(SECRET);
});

test("mission term ends its terminal when the wait cannot start, and keeps the record of one Paseo could not end", async () => {
  fresh();
  agent(LEAD, { project: "alpha", mission: "term-x", role: "lead" });
  const killed: string[] = [];
  const base = fakePort(STATE, NOW);
  const mk = (meta: () => Promise<void>, kill: (id: string) => Promise<void>): PaseoPort => ({
    ...base,
    agents: async () => [{ id: LEAD, title: "lead", status: "running", labels: {}, metadata: {}, workspaceId: "w1", cwd: ROOT, createdAt: "2026-12-01T00:00:00Z", background: false }],
    setAgentMetadata: meta,
    openTerminal: async () => "t7",
    followTerminal: async () => "",
    killTerminal: kill,
  });
  let first = true;
  const p1 = mk(async () => { if (first) { first = false; throw new Error("Paseo is down"); } }, async (id) => { killed.push(id); });
  const s1 = await scope(p1);
  // the link words a failure of Paseo as the paseo CLI does
  expect(await s1.live.run(s1.app.main, { input: { argv: ["term", "--", "true"], agentId: LEAD, taskActor: "", cwd: ROOT } })).toBe(1);
  expect(s1.said.err).toBe("Error: Paseo is down\n");
  await s1.live.close();
  expect(killed).toEqual(["t7"]);
  expect([...(await (async () => { const s = await scope(); const r = await s.live.run(readOwners, {}); await s.live.close(); return r; })()).keys()]).toEqual([]);
  // a mission label the record refuses: the terminal still ends
  agent(LEAD, { project: "alpha", mission: ".bad x", role: "lead" });
  killed.length = 0;
  const p3 = mk(async () => {}, async (id) => { killed.push(id); });
  const s3 = await scope(p3);
  expect(await s3.live.run(s3.app.main, { input: { argv: ["term", "--", "true"], agentId: LEAD, taskActor: "", cwd: ROOT } })).toBe(1);
  expect(killed).toEqual(["t7"]);
  await s3.live.close();
  agent(LEAD, { project: "alpha", mission: "term-x", role: "lead" });
  const p2 = mk(async () => {}, async () => { throw new Error("busy"); });
  const s2 = await scope(p2);
  expect(await s2.live.run(s2.app.main, { input: { argv: ["term", "--", "true"], agentId: LEAD, taskActor: "", cwd: ROOT } })).toBe(1);
  expect([...(await s2.live.run(readOwners, {})).keys()]).toEqual(["t7"]);
  await s2.live.close();
});
