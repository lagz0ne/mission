// Levels (mission/mediator-2 roles-build.2; docs/research/mediator-2/roles.md "Levels"): one map from a command to its
// lowest level, one compare, and a doer's own rules: a note on any leg; now takes only a next leg on the road whose
// waits are done, as it is; done only by the lead; open, close, claim and free only on a
// leg it took. Both cores say the same: the mission command (src/mission) on proj/one, the plugin's core (server/core)
// on proj/two, each step in both, the lines compared with the mission's name swapped.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { createScope, resource } from "@tinkered/core";

import { type Opener, paseoLink } from "../../cmds/link.ts";
import { runCli } from "../../server/core/cli.ts";
import { runTool, TOOLS } from "../../server/tools.ts";
import { loadConfig } from "../../server/core/config.ts";
import { disk } from "../../server/disk.ts";
import { hostOf } from "../../src/mission/deps.ts";
import { mission as missionApp } from "../../src/mission/index.ts";
import type { Host } from "../../src/mission/types.ts";

const dir = mkdtempSync(join(tmpdir(), "levels-")), proj = join(dir, "proj"), ledgers = join(dir, "ledgers"), ph = join(dir, "ph");
const flag = join(dir, "built");
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const cfg = () => loadConfig({ HOME: dir, MISSION_CONFIG: join(dir, "config.json") });

/** The mission command as cmds/mission.ts runs it, in this process so its exits count. */
const app = async (argv: string[], id: string, tty: boolean, tool = false): Promise<{ code: number; err: string }> => {
  const said = { err: "" };
  const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }): Host => ({ ...disk, out: () => {}, say: () => {}, err: (t) => { said.err += t; } }) });
  const none = resource({ label: "test.paseo", factory: (): Opener => ({ open: async () => { throw new Error("no Paseo here"); } }) });
  const a = missionApp({ cfg: { ...cfg(), cacheDir: join(dir, "cache") }, host: hostOf({ backend: host }), paseo: paseoLink({ opener: none }) });
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), a] }).ready;
  try { return { code: await live.run(a.main, { input: { argv, agentId: id, taskActor: "", cwd: proj, tty, tool } }), err: said.err }; } finally { await live.close(); }
};
/** The plugin's core, on the twin mission. */
const core = async (argv: string[], id: string, tty: boolean): Promise<{ code: number; err: string }> => {
  const r = await runCli(argv, { cfg: cfg(), agentId: id, tty, cwd: proj, now: () => Date.now(), paseo: async () => { throw new Error("no Paseo here"); },
    check: async (d, cmd) => { const x = spawnSync("bash", ["-c", cmd], { cwd: d, encoding: "utf8" }); return { rc: x.status ?? 1, out: x.stdout + x.stderr }; } });
  return { code: r.code === 0 ? 0 : 1, err: r.stderr };
};
const twin = (s: string): string => s.replaceAll("proj/one", "proj/two").replaceAll("one-", "two-");
const back = (s: string): string => s.replaceAll("proj/two", "proj/one").replaceAll("two-", "one-");
/** One step, in both cores: the same code and the same line. who: the agent's id on proj/one ("" for none). */
/** the lead runs its steps through the mission tool (the daemon's id); every other caller from a shell */
const both = async (who: string, argv: string[], tty = false): Promise<{ code: number; err: string }> => {
  const a = await app(argv, who, tty, who.endsWith("-lead")), b = await core(argv.map(twin), twin(who), tty);
  const one = { code: a.code === 0 ? 0 : 1, err: a.err };
  expect({ argv, ...one }).toEqual({ argv, code: b.code, err: back(b.err) });
  return one;
};
const said = async (who: string, argv: string[], line: string): Promise<void> => {
  expect(await both(who, argv)).toEqual({ code: 1, err: `mission: ${line}\n` });
};
const ok = async (who: string, argv: string[], tty = false): Promise<void> => { expect(await both(who, argv, tty)).toEqual({ code: 0, err: "" }); };
const agent = (id: string, labels: Record<string, string>, metadata: Record<string, unknown> = {}): void => {
  writeFileSync(join(ph, "agents", "w", id + ".json"), JSON.stringify({ id, labels, metadata, createdAt: "2026-12-22T00:00:00Z", lastStatus: "idle", archivedAt: null }));
};
const lines = (s: string): Record<string, unknown>[] => readFileSync(join(ledgers, "proj", s + ".jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));

let landed = "";
beforeAll(async () => {
  mkdirSync(join(proj, "docs", "handoff"), { recursive: true });
  mkdirSync(join(ph, "agents", "w"), { recursive: true });
  spawnSync("git", ["init", "-q", "-b", "main", proj]);
  const git = (...args: string[]) => {
    const r = spawnSync("git", ["-C", proj, ...args], { encoding: "utf8" });
    expect(r.status).toBe(0);
    return r.stdout.trim();
  };
  git("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-qm", "base", "--allow-empty");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  landed = git("rev-parse", "--short=10", "HEAD");
  writeFileSync(join(dir, "config.json"), JSON.stringify({ projects: { proj }, ledgerDir: ledgers, paseoHome: ph }));
  for (const s of ["one", "two"]) {
    writeFileSync(join(proj, "docs", "handoff", s + ".md"), `# ${s}\n\nDoer: ${s}-doer (2026-12-22).\n`);
    agent(`${s}-lead`, { project: "proj", mission: s, role: "lead", gen: "1" }, { mission: { key: `proj/${s}`, project: "proj", slug: s, gen: "1" } });
    agent(`${s}-doer`, { project: "proj", mission: s, role: "doer", "paseo.parent-agent-id": `${s}-lead` });
    agent(`${s}-help`, { "paseo.parent-agent-id": `${s}-lead` });
  }
  // the road, by the lead: a and d next, b next and waits on an ask, c now (the lead's own)
  for (const [leg, state, more] of [["ask1", "ask", []], ["a", "next", []], ["b", "next", ["--waits", "ask1"]], ["c", "now", []], ["d", "next", []]] as const)
    await ok("one-lead", ["leg", "proj/one", leg, state, `leg ${leg}`, ...more]);
});

test("a doer: a note on any leg; never the road's shape", async () => {
  await ok("one-doer", ["log", "proj/one", "-", "found: the build is slow"]);
  expect((await app(["note", "proj/one", "c", "found: c needs the cache"], "one-doer", false)).code).toBe(0);
  await said("one-doer", ["leg", "proj/one", "c", "cut"], "a doer cannot cut a leg of proj/one. Put it in your report to the lead.");
  await said("one-doer", ["leg", "proj/one", "a", "next"], "a doer cannot move a leg to next of proj/one. Put it in your report to the lead.");
  await said("one-doer", ["leg", "proj/one", "a", "now", "", "--after", "d"], "a doer cannot move a leg of proj/one. Put it in your report to the lead.");
});

test("a doer's now: only a next leg on the road, ready, as it is", async () => {
  await said("one-doer", ["leg", "proj/one", "new1", "now", "a leg of my own"], "a doer cannot add a leg of proj/one. Put it in your report to the lead.");
  await said("one-doer", ["leg", "proj/one", "c", "now"], "c is now. Ask the lead to set it to next with mission leg proj/one c next. Then take it with mission leg proj/one c now.");
  await said("one-doer", ["leg", "proj/one", "b", "now"], "b waits on ask1 (ask): not ready. Take another next leg, or tell the lead.");
  await said("one-doer", ["leg", "proj/one", "a", "now", "a better text"], "a doer takes a leg as it is: give no text. Put a change in your report to the lead.");
  await said("one-doer", ["open", "proj/one", "s1", "the work"], "a doer may open a stream only on a leg it took: add --leg <leg>. Take a next leg first: mission leg proj/one <leg> now");
  await said("one-doer", ["open", "proj/one", "s1", "the work", "--leg", "c"], "c is not yours (its owner: paseo-one-lea): open a stream only on a leg you took with now.");
  await said("one-doer", ["claim", "proj/one", "x.ts"], "a doer may claim files only on a leg it took: add --leg <leg>. Take a next leg first: mission leg proj/one <leg> now");
  await said("one-doer", ["free", "proj/one", "--leg", "c"], "c is not yours (its owner: paseo-one-lea): free files only on a leg you took with now.");
  await ok("one-doer", ["leg", "proj/one", "a", "now"]);
  // a stream on the lead's leg: the doer notes on it, and does not change its check, move it or close it (codex, roles-build.2)
  await ok("one-lead", ["open", "proj/one", "c.1", "the lead's work", "--leg", "c"]);
  await ok("one-doer", ["log", "proj/one", "c.1", "found: a note on the lead's stream"]);
  await said("one-doer", ["log", "proj/one", "c.1", "x", "--check", "true"], "c is not yours (its owner: paseo-one-lea): change a stream's check only on a leg you took with now.");
  await said("one-doer", ["log", "proj/one", "c.1", "x", "--leg", "a"], "c is not yours (its owner: paseo-one-lea): move a stream to a leg only on a leg you took with now.");
  await said("one-doer", ["close", "proj/one", "c.1", "done", "--leg", "a"], "c is not yours (its owner: paseo-one-lea): close a stream only on a leg you took with now.");
  expect(lines("one").filter((l) => l.kind === "leg" && l.leg === "a").map((l) => [l.state, l.by])).toEqual([["next", "paseo-one-lea"], ["now", "paseo-one-doe"]]);
});

test("manager review: only the lead can finish a doer's leg or send mail", async () => {
  for (const id of ["a", "c"]) await said("one-doer", ["leg", "proj/one", id, "done"],
    `a doer does not set a leg done. Say it is ready: mission leg proj/one ${id} now "ready for check <sha>"`);
  await said("one-doer", ["send", "proj/one", "route this"], "a doer sends no mail to another mission. Put it in your report to the lead.");
  await said("one-doer", ["leg", "proj/one", "a", "now", "ready for check " + landed], "a has no passing behavior check since work began. Close a stream that runs tests or the app first.");
  rmSync(flag, { force: true });
  await ok("one-doer", ["open", "proj/one", "a.1", "build it", "--leg", "a", "--check", `curl -sf file://${flag} >/dev/null`]);
  writeFileSync(flag, "built");
  await ok("one-doer", ["close", "proj/one", "a.1", "built"]);
  await ok("one-doer", ["leg", "proj/one", "a", "now", "ready for check " + landed]);
  await said("one-doer", ["leg", "proj/one", "a", "done"], 'a doer does not set a leg done. Say it is ready: mission leg proj/one a now "ready for check <sha>"');
  await said("one-lead", ["leg", "proj/one", "a", "done"], "a: review the current diff and proof. Include its ready SHA in the done text.");
  await said("one-lead", ["leg", "proj/one", "a", "done", "checked 1234567"], "a: review the current diff and proof. Include its ready SHA in the done text.");
  await ok("one-lead", ["leg", "proj/one", "a", "done", "reviewed " + landed]);
  // its verify runs the checks and writes no result: that is the lead's
  const before = lines("one").length;
  expect((await both("one-doer", ["ledger", "proj/one", "--verify"])).code).toBe(0);
  expect(lines("one").length).toBe(before);
});

test("an agent of the mission that is no doer (a helper) logs only; the lead and the human at a terminal do all", async () => {
  await ok("one-help", ["log", "proj/one", "-", "a helper's line"]);
  await said("one-help", ["open", "proj/one", "h1", "x", "--leg", "d"], "only its lead or a doer may open a stream of proj/one; agent one-hel is not the lead or a doer of proj/one: read only. Ask its lead: mission send proj/one \"...\"");
  await said("one-help", ["leg", "proj/one", "d", "cut"], "only its lead may cut a leg of proj/one; agent one-hel is not the lead or a doer of proj/one: read only. Ask its lead: mission send proj/one \"...\"");
  await said("", ["open", "proj/one", "h1", "x"], "only its lead or a doer may open a stream of proj/one; no agent id and no terminal: read only. Run it at a terminal, or as an agent of the mission");
  await ok("", ["leg", "proj/one", "e", "next", "leg e"], true);
  await ok("one-lead", ["leg", "proj/one", "e", "cut"]);
});

test("a returned leg: its doer takes it again, without a new text from the lead", async () => {
  const last = () => lines("one").findLast((l) => l.kind === "leg" && l.leg === "r")!;
  const seen = () => [last().state, last().review, last().text];
  const prove = async (stream: string): Promise<void> => {
    const proof = join(dir, stream);
    await ok("one-doer", ["open", "proj/one", stream, "build it", "--leg", "r", "--check", `curl -sf file://${proof} >/dev/null`]);
    writeFileSync(proof, "built");
    await ok("one-doer", ["close", "proj/one", stream, "built"]);
    await ok("one-doer", ["leg", "proj/one", "r", "now", "ready for check " + landed]);
  };
  await ok("one-lead", ["leg", "proj/one", "r", "next", "leg r"]);
  await ok("one-doer", ["leg", "proj/one", "r", "now"]);
  await prove("r.1");
  await ok("one-lead", ["leg", "proj/one", "r", "next"]);
  expect(seen()).toEqual(["next", "back", "leg r"]);
  await ok("one-doer", ["leg", "proj/one", "r", "now"]);
  expect(seen()).toEqual(["now", "building", "leg r"]);
  await prove("r.2");
  await ok("one-lead", ["leg", "proj/one", "r", "now"]);
  expect(seen()).toEqual(["now", "building", "leg r"]);
  // the last own words come back, not the first ones
  await ok("one-lead", ["leg", "proj/one", "r", "next", "mend r"]);
  await ok("one-doer", ["leg", "proj/one", "r", "now"]);
  await prove("r.3");
  await ok("one-lead", ["leg", "proj/one", "r", "next"]);
  expect(seen()).toEqual(["next", "back", "mend r"]);
  // a ledger that already holds the mark on a returned leg
  await ok("one-lead", ["leg", "proj/one", "r", "next", "ready for check " + landed]);
  await ok("one-doer", ["leg", "proj/one", "r", "now"]);
  expect(seen()).toEqual(["now", "building", "mend r"]);
  // words that start as a mark do not come back: a verdict would read their SHA as the last ready one
  await ok("one-lead", ["leg", "proj/one", "r", "next", "ready for check 1234567 needs fixes"]);
  await ok("one-doer", ["leg", "proj/one", "r", "now"]);
  await prove("r.4");
  await ok("one-lead", ["leg", "proj/one", "r", "next"]);
  expect(seen()).toEqual(["next", "back", "mend r"]);
});

test("a first take of a leg that holds a mark: the doer's task is the leg's words, not the mark", async () => {
  await ok("one-lead", ["leg", "proj/one", "q", "next", "leg q"]);
  await ok("one-lead", ["leg", "proj/one", "q", "next", "ready for check " + landed]);
  await ok("one-doer", ["leg", "proj/one", "q", "now"]);
  expect(lines("one").findLast((l) => l.kind === "leg" && l.leg === "q")).toMatchObject({ text: "leg q", task: "leg q" });
});

test("a returned leg with no words of its own in this life says it was sent back, and its doer takes it", async () => {
  const last = (leg: string) => lines("one").findLast((l) => l.kind === "leg" && l.leg === leg)!;
  const title = "ready for check 1234567 needs fixes";
  const proven = async (leg: string, stream = leg + ".1"): Promise<void> => {
    const proof = join(dir, stream + ".proof");
    await ok("one-doer", ["leg", "proj/one", leg, "now"]);
    await ok("one-doer", ["open", "proj/one", stream, "build it", "--leg", leg, "--check", `curl -sf file://${proof} >/dev/null`]);
    writeFileSync(proof, "built");
    await ok("one-doer", ["close", "proj/one", stream, "built"]);
    await ok("one-doer", ["leg", "proj/one", leg, "now", "ready for check " + landed]);
  };
  const returned = async (leg: string): Promise<void> => {
    await said("one-lead", ["leg", "proj/one", leg, "done"], leg + ": review the current diff and proof. Include its ready SHA in the done text.");
    await ok("one-lead", ["leg", "proj/one", leg, "next"]);
    expect([leg, last(leg).text]).toEqual([leg, "sent back by the lead"]);
    await ok("one-doer", ["leg", "proj/one", leg, "now"]);
    expect([leg, last(leg).review, last(leg).text]).toEqual([leg, "building", "sent back by the lead"]);
  };
  // no earlier life
  await ok("one-lead", ["leg", "proj/one", "v", "next", title]);
  await proven("v");
  await returned("v");
  // the words of a cut life do not come back
  await ok("one-lead", ["leg", "proj/one", "s", "next", "the cancelled work"]);
  await ok("one-lead", ["leg", "proj/one", "s", "cut"]);
  await ok("one-lead", ["leg", "proj/one", "s", "next", title]);
  await proven("s");
  await returned("s");
  // nor those of a life that is done
  await ok("one-lead", ["leg", "proj/one", "u", "next", "the finished work"]);
  await proven("u");
  await ok("one-lead", ["leg", "proj/one", "u", "done", "reviewed " + landed]);
  await ok("one-lead", ["leg", "proj/one", "u", "next", title]);
  await proven("u", "u.2");
  expect(last("u").review).toBe("ready");
  await ok("one-lead", ["leg", "proj/one", "u", "next"]);
  expect(last("u").text).toBe("sent back by the lead");
});

test("a solo lead (no doer, no Doer: line) keeps every work write, from its own shell: open, log, close, claim and free on a leg, note, now and done", async () => {
  // create/gym runs solo with build legs, by the human's word: its lead builds itself (the lead, 12-22 06:2x)
  for (const s of ["one-solo", "two-solo"]) {
    writeFileSync(join(proj, "docs", "handoff", s + ".md"), `# ${s}\n\nNo doer: the lead builds.\n`);
    agent(`${s}-lead`, { project: "proj", mission: s, role: "lead", gen: "1" }, { mission: { key: `proj/${s}`, project: "proj", slug: s, gen: "1" } });
  }
  const K = "proj/one-solo", me = "one-solo-lead", built = join(dir, "solo-built");
  await ok("", ["leg", K, "s1", "next", "leg s1"], true);
  /** one step from the lead's shell (not its mission tool), in both cores */
  const shell = async (argv: string[]): Promise<void> => {
    const a = await app(argv, me, false, false), b = await core(argv.map(twin), twin(me), false);
    expect({ argv, code: a.code === 0 ? 0 : 1, err: a.err }).toEqual({ argv, code: b.code === 0 ? 0 : 1, err: back(b.err) });
    expect({ argv, code: a.code, err: a.err }).toEqual({ argv, code: 0, err: "" });
  };
  await shell(["leg", K, "s1", "now"]);
  rmSync(built, { force: true });
  await shell(["open", K, "s1.1", "build it", "--leg", "s1", "--check", `curl -sf file://${built} >/dev/null`]);
  await shell(["log", K, "s1.1", "a line of the work"]);
  await shell(["log", K, "s1.1", "the check is the test now", "--check", `test -f ${built}`]);
  await shell(["log", K, "s1.1", "on s1", "--leg", "s1"]);
  // a path of its own on each twin (claims are of the project)
  await shell(["claim", K, "src/one-solo.ts", "--leg", "s1"]);
  await shell(["free", K, "--leg", "s1"]);
  // the server core has no note command (src/mission/ledger-cmds.ts cmdNote)
  expect(await app(["note", K, "s1", "found: the lead builds"], me, false, false)).toEqual({ code: 0, err: "" });
  writeFileSync(built, "built");
  await shell(["close", K, "s1.1", "built"]);
  await shell(["leg", K, "s1", "done"]);
  // each write is on the ledger, by the lead, in both cores; the close ran the check the log set (the twin has no note)
  const seen = (s: string): string[][] => lines(s).map((l) => [String(l.by), String(l.kind), String(l.state ?? l.ran ?? (Array.isArray(l.files) ? l.files[0] : l.check ?? l.text))]);
  const want = [["human", "leg", "next"], [me, "leg", "now"], [me, "open", `curl -sf file://${built} >/dev/null`], [me, "step", "a line of the work"], [me, "step", `test -f ${built}`],
    [me, "step", "on s1"], [me, "claim", "src/one-solo.ts"], [me, "free", "src/one-solo.ts"], [me, "note", "found: the lead builds"], [me, "close", "built"], ["mission", "result", `test -f ${built}`], [me, "leg", "done"]]
    .map(([by = "", ...r]) => [by === me ? "paseo-one-sol" : by, ...r]);
  expect(seen("one-solo")).toEqual(want);
  expect(seen("two-solo")).toEqual(want.filter((r) => r[1] !== "note").map((r) => r.map(twin)));
});

test("the doer controls: the lead through its mission tool, never from its shell; its own legs from its shell too; retire is the human's", async () => {
  // a lead's own shell moves its own legs (ask-shell-legs, 12-22): add one, cut it; it reads its inbox
  expect((await app(["leg", "proj/one", "g", "next", "leg g"], "one-lead", false)).code).toBe(0);
  expect((await app(["leg", "proj/one", "g", "cut"], "one-lead", false)).code).toBe(0);
  expect((await app(["inbox", "proj/one"], "one-lead", false)).code).toBe(0);
  // the doer controls stay on the mission tool
  expect(await app(["doer", "start", "proj/one", "brief"], "one-lead", false)).toEqual({ code: 1, err: "mission: an agent's shell cannot start a doer of proj/one: use the mission tool mission_doer.\n" });
  expect(await app(["doer", "stop", "proj/one"], "one-lead", false)).toEqual({ code: 1, err: "mission: an agent's shell cannot stop a doer of proj/one: use the mission tool mission_doer.\n" });
  expect(await app(["doer", "set", "proj/one", "--mode", "auto"], "one-lead", false)).toEqual({ code: 1, err: "mission: an agent's shell cannot set a doer's model, effort or mode of proj/one: use the mission tool mission_doer.\n" });
  expect(await app(["doer", "answer", "proj/one", "allow", "ok"], "one-lead", false)).toEqual({ code: 1, err: "mission: an agent's shell cannot answer a doer's prompt of proj/one: use the mission tool mission_doer.\n" });
  // through the tool, set with no option passes the gate and stops before Paseo (the post-swap check of golive-7b)
  expect(await app(["doer", "set", "proj/one"], "one-lead", false, true)).toEqual({ code: 1, err: "mission: give --model, --effort or --mode: mission doer set proj/one --mode <mode>\n" });
  expect((await app(["inbox", "proj/one"], "one-lead", false, true)).code).toBe(0);
  expect(await app(["inbox", "proj/one"], "one-doer", false, true)).toEqual({ code: 1, err: "mission: a doer cannot read the inbox of proj/one. Put it in your report to the lead.\n" });
  // a doer's own steps go from its shell
  await ok("one-doer", ["leg", "proj/one", "d", "now"]);
  await said("one-lead", ["retire", "proj/one"], "only the human may retire proj/one. Ask the human.");
  await said("one-doer", ["retire", "proj/one"], "only the human may retire proj/one. Ask the human.");
});

test("every lead command has its mission tool: inbox, and a leg under another, run on the app with the daemon's id", async () => {
  const tool = (name: string) => TOOLS.find((t) => t.name === name) ?? (() => { throw new Error(`no tool ${name}`); })();
  const deps = { cfg: { ...cfg(), cacheDir: join(dir, "cache") }, cwd: proj, paseo: async () => { throw new Error("no Paseo here"); }, check: async () => ({ rc: 0, out: "" }) };
  expect(await runTool(tool("mission_leg"), { mission: "proj/one", leg: "f", state: "next", text: "leg f", under: "d" }, "one-lead", deps)).toEqual({ text: "road proj/one: f next, under d\n", isError: false });
  expect((await runTool(tool("mission_inbox"), { mission: "proj/one" }, "one-lead", deps)).text).toBe("inbox proj/one: nothing waits\n");
  expect((await runTool(tool("mission_inbox"), { mission: "proj/one" }, "one-doer", deps)).text).toBe("mission: a doer cannot read the inbox of proj/one. Put it in your report to the lead.\n");
});

test("manager review: a human word on a completed leg invalidates the previous result and its dependent", async () => {
  await ok("one-lead", ["leg", "proj/one", "dep", "done", "passed", "--waits", "a"]);
  for (const s of ["one", "two"]) {
    const r = await app(["note", "proj/" + s, "a", "human: change the target"], s + "-doer", false);
    expect(r.code).toBe(0);
    const rows = lines(s);
    expect(rows.slice(-3).map(l => [l.kind, l.leg, l.review])).toEqual([
      ["note", "a", undefined], ["leg", "a", "building"], ["leg", "dep", "recheck"]]);
  }
  await said("one-doer", ["leg", "proj/one", "a", "now", "ready for check " + landed], "a has no passing behavior check since work began. Close a stream that runs tests or the app first.");
  await said("one-lead", ["leg", "proj/one", "dep", "done"], "dep waits on a. Finish or cut it first.");
  await ok("one-doer", ["leg", "proj/one", "a", "now", "shipping abcdef0"]);
  await ok("one-lead", ["leg", "proj/one", "a", "cut"]);
  await said("one-doer", ["leg", "proj/one", "a", "now", "shipping abcdef0"], "a is no longer yours to ship. Read the road and corrections.");
});

test("shipping retry in both cores retains open stream metadata and requires fresh proof for the latest SHA", async () => {
  const leg = (text: string) => ["leg", "proj/one", "retry", "now", text];
  await ok("one-lead", ["leg", "proj/one", "retry", "next", "test shipping"]);
  await ok("one-doer", leg("test shipping"));
  rmSync(flag, { force: true });
  for (const stream of ["early", "current"]) {
    await ok("one-doer", ["open", "proj/one", stream, "build", "--leg", "retry", "--check", `curl -sf file://${flag} >/dev/null`]);
  }
  writeFileSync(flag, "built");
  await ok("one-doer", leg("shipping aaaaaaa"));
  await ok("one-doer", ["close", "proj/one", "early", "passed on A"]);
  await ok("one-doer", leg("shipping " + landed));
  await said("one-doer", leg("ready for check aaaaaaa"), "retry is no longer yours to ship. Read the road and corrections.");
  await said("one-doer", leg("ready for check " + landed), "retry has no passing behavior check since work began. Close a stream that runs tests or the app first.");
  await ok("one-doer", ["close", "proj/one", "current", "passed on B"]);
  await ok("one-doer", leg("shipping " + landed));
  await ok("one-doer", leg("ready for check " + landed));
  await ok("one-lead", ["leg", "proj/one", "retry", "done", "checked " + landed]);
});
