// mission fill, and mission ready on a machine that gets its values by a fill (host-fill): the command, the look (server/ready.ts), the real sender
// and the real receiver, over made-up Paseo links and a made-up ssh (test/fill-machine.ts). Only names go through home, in every way out of it.
import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { createScope, resource } from "@tinkered/core";
import { makeTestClock } from "@tinkered/core/testing";

import { paseoLink } from "../../cmds/link.ts";
import { loadConfig } from "../../server/core/config.ts";
import { disk } from "../../server/disk.ts";
import { leadStateFile } from "../../server/lead-mcp.ts";
import { type ReadyLink, readyWords } from "../../server/ready.ts";
import { spaceKey } from "../../shared/far-lead.ts";
import { fillNames, fillRows, fillSaid } from "../../shared/fill.ts";
import { pinsOf, standing } from "../../shared/pins.ts";
import { needsOf } from "../../shared/ready.ts";
import { hostOf } from "../../src/mission/deps.ts";
import { mission } from "../../src/mission/index.ts";
import type { Host } from "../../src/mission/types.ts";
import { fakePort } from "../fake-paseo.ts";
import { API, C, C2, ends, G, G2, home, IMAGE, KEY, memory, OTHER, POD2, ROW, script, SECRET, sum, VALUE } from "../fill-machine";

afterEach(() => { for (const e of ends.splice(0)) e(); });
const NOW = Date.parse("2026-12-27T10:00:00Z"), LIST = { env: ["DB_URL"], keys: ["api.example.com"] };
const ID = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@invalid", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };

/** the tags of a workspace on that machine: a lead's, and the one of a doer or a reviewer with a worktree */
const lead = (key: string) => ({ "mission.host": "srv-2", "mission.onHost": key }), doer = (key: string) => ({ doerTree: { key, branch: "mission/b-d2" } });

/** home with the project demo; "vibea" has the sender, "vibea2" the container */
function world(list: object | string | undefined = LIST) {
  const s = home(), dir = mkdtempSync(join(tmpdir(), "fill-")), led = join(dir, "led"), user = join(dir, "vibea"), far = join(dir, "far"), at = join(dir, "home"), origin = join(dir, "origin.git"), cfgFile = join(dir, "config.json"), state = join(dir, "paseo.json");
  ends.push(() => rmSync(dir, { recursive: true, force: true })); for (const d of [join(led, "demo"), join(user, ".local/bin"), join(dir, "u")]) mkdirSync(d, { recursive: true });
  const git = (cwd: string, ...a: string[]): void => { const r = spawnSync("git", ["-C", cwd, ...a], { encoding: "utf8", env: { ...process.env, ...ID } }); if (r.status !== 0) throw new Error(a.join(" ") + ": " + r.stderr); };
  git(dir, "init", "-q", "--bare", "-b", "main", origin); git(dir, "clone", "-q", origin, at); git(at, "checkout", "-q", "-B", "main"); writeFileSync(join(at, "a"), "a\n"); git(at, "add", "-A"); git(at, "commit", "-qm", "one");
  /** what main at origin has now; undefined: no list */
  const push = (l: object | string | undefined): void => { if (l === undefined) rmSync(join(at, "mission-needs.json"), { force: true }); else writeFileSync(join(at, "mission-needs.json"), typeof l === "string" ? l : JSON.stringify(l)); git(at, "add", "-A"); git(at, "commit", "-q", "--allow-empty", "-m", "list"); git(at, "push", "-q", "origin", "main"); };
  push(list); git(dir, "clone", "-q", origin, far); script(join(user, ".local/bin/mission-send"), `exec bash "${s.file}" "${s.place}"\n`);
  const conf = (fill: unknown = "vibea"): void => writeFileSync(cfgFile, JSON.stringify({ projects: { demo: at }, ledgerDir: led, hosts: { vibea: { serverId: "srv-v", projects: {} }, vibea2: { serverId: "srv-2", projects: { demo: far }, ...(fill === null ? {} : { fill }) } } }));
  conf(); writeFileSync(leadStateFile(led), JSON.stringify({ pid: process.pid, port: 1, hosts: { vibea2: { serverId: "srv-2", remotePort: 4567 } } })); writeFileSync(state, JSON.stringify({ agents: [], workspaces: [], schedules: [], seq: 0, calls: [] }));
  // all that goes to the sender's machine and comes from it
  const wire: string[] = [], off = new Set<string>(), spaces: Record<string, { id: string; dir: string; metadata?: Record<string, unknown> }[]> = { "srv-v": [{ id: "v1", dir: user }], "srv-2": [{ id: "w1", dir: far, metadata: lead("demo/a") }] };
  const open = async (sid: string): Promise<ReadyLink> => {
    if (off.has(sid)) throw new Error("the enabled route is offline");
    return {
      version: "0.22.3", spaces: async () => (spaces[sid] ?? []).map((w) => ({ id: w.id, dir: w.dir, key: spaceKey(w) })), may: async () => true, make: async () => ({ id: "", error: "no" }), drop: async () => {}, close: async () => {},
      run: async (w, text, args, input) => {
        if (w.id === "dead") throw new Error("the host made no terminal: its folder is gone");
        const r = spawnSync("sh", ["-c", text, "mission-term", ...args], { cwd: w.dir, input, encoding: "utf8", env: { HOME: sid === "srv-v" ? user : join(dir, "u"), PATH: "/usr/bin:/bin", SHELL: "/bin/sh", ...ID } }), out = r.stdout + r.stderr;
        if (sid === "srv-v") wire.push(input, out); if (w.id === "cut") throw new Error("no end in 1 s"); return { code: r.status, out };
      },
      providers: async () => [{ id: "claude", status: "ready", error: "", on: true }], usage: async () => [{ id: "claude", status: "available", error: "", windows: [] }], bases: async () => ({}), folders: async () => ({}),
    };
  };
  let said = "";
  const cfg = { ...loadConfig({ HOME: join(dir, "u"), MISSION_CONFIG: cfgFile }), cacheDir: join(dir, "cache"), configFile: cfgFile };
  const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }): Host => ({ ...disk, out: (x) => { said += x; }, say: (l) => { said += l + "\n"; }, err: (x) => { said += x; }, ready: readyWords({ cfg, env: {}, ledgerDir: led, configFile: cfgFile, open }) }) });
  const app = mission({ cfg, host: hostOf({ backend: host }), paseo: paseoLink({ opener: resource({ label: "test.paseo", factory: () => ({ open: async () => ({ port: fakePort(state, NOW), close: async () => {} }) }) }) }) });
  const run = async (...argv: string[]): Promise<[number, string]> => {
    said = ""; let code = -1; const live = await createScope({ clock: makeTestClock({ now: NOW }), capsules: [exits({ file: process.env.TINKER_EXITS }), app] }).ready;
    try { code = await live.run(app.main, { input: { argv, agentId: "", taskActor: "", cwd: dir } }); } catch (e) { said += String(e); }
    await live.close(); return [code, said];
  };
  const chat = join(led, "demo/reporter.jsonl");
  return { s, dir, far, at, git, push, conf, off, spaces, wire, run, user, origin, fill: (...a: string[]) => run("fill", "demo", "--host", "vibea2", ...a), ready: () => run("ready", "demo", "--host", "vibea2"),
    /** the pins of the project chat */
    chat: (open?: true) => { if (open) writeFileSync(chat, ""); return existsSync(chat) ? standing(pinsOf(readFileSync(chat, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)))).map((p) => p.pin + ": " + p.text) : null; } };
}
const rows = (...l: [string, string][]): string => l.map(([s, n]) => s.padEnd(24) + n + "\n").join(""), GO = rows(["would go", "key api.example.com"], ["would go", "value DB_URL"]), THERE = rows(["there", "key api.example.com"], ["there", "value DB_URL"]);

test.skipIf(!memory)("a fill by the whole way: names go out, states come back; ready goes by the sender's word and not by a file there; nothing fills by itself", async () => {
  const w = world(); writeFileSync(join(w.far, ".env"), "DB_URL=an-old-one\n");
  expect(await w.fill("--check")).toEqual([1, GO]); const [no, held] = await w.ready(); expect(no).toBe(1);
  expect(held).toContain("  ready   fill sender      The human's table gives this machine to demo.\n  missing env DB_URL       The env value DB_URL: would go. Run: mission fill demo --host vibea2\n  missing key api.example.com The key for api.example.com: would go. Run: mission fill demo --host vibea2\n"); expect(w.s.asks()).toEqual(["look", "look"]);
  expect(await w.fill()).toEqual([0, THERE]); expect(w.s.m.c(C).get("DB_URL")).toBe(SECRET); expect(w.s.asks().length).toBe(3);
  const [yes, all] = await w.ready(); expect(yes, all).toBe(0); expect(all).toContain("ready   env DB_URL       The env value DB_URL is there, by a fill.\n"); expect(await w.fill("--check")).toEqual([0, THERE]); expect(w.s.asks()).toEqual(["look", "look"]);
  // a new container has none, and a start does not put them there
  w.s.m.c(C).gone(); w.s.m.c(G).gone(); w.s.m.make(C2, G2, POD2); expect((await w.ready())[0]).toBe(1); expect(w.s.m.c(C2).values()).toEqual([]); expect(await w.fill()).toEqual([0, THERE]);
  expect(await w.fill("--forget")).toEqual([0, GO + "The next mission fill demo --host vibea2 brings back what would go.\n"]); expect([w.s.m.c(C2).values(), w.s.m.c(G2).values()]).toEqual([[], []]);
  for (const x of [SECRET, KEY, "an-old-one", sum(`DB_URL=${SECRET}\n`), sum(KEY + "\n")]) expect([x, w.wire.join("").includes(x)]).toEqual([x, false]);
}, 120_000);

test.skipIf(!memory)("the list is the one at origin now: no answer, no list, one that does not read or has a name that cannot go: no fill, and nothing is taken away; an empty one takes all", async () => {
  const w = world(); await w.fill(); w.s.asks(); const kept = async (why: string): Promise<void> => { for (const a of [[], ["--check"]]) { const [code, out] = await w.fill(...a); expect([why, code, out.includes(why), out.includes("nothing was taken away")]).toEqual([why, 1, true, true]); } expect([w.s.asks(), w.s.m.c(C).values()]).toEqual([[], ["DB_URL"]]); };
  w.git(w.at, "remote", "set-url", "origin", w.origin + "-gone"); await kept("origin did not answer"); expect((await w.fill("--forget"))[0]).toBe(0); expect(w.s.m.c(C).values()).toEqual([]); w.git(w.at, "remote", "set-url", "origin", w.origin); await w.fill(); w.s.asks();
  w.push(undefined); await kept("demo has no mission-needs.json on origin/main"); w.push(""); await kept("does not read (it is not JSON)"); w.push({ keys: ["x"] }); await kept("entry 1 of keys is not the name of a service"); w.push({ env: ["DB_URL", "lower"] }); await kept("no fill can bring lower, as a name there begins with a letter A-Z, then has A-Z, 0-9 and _ only, up to 255 in all"); w.push({ env: ["DB_URL"], "secre ts": ["KEPT"] }); await kept("does not read (it has a field that is none of tools,"); w.push({ env: null }); await kept("does not read (env is null)");
  w.push({}); expect(await w.fill()).toEqual([0, rows(["not allowed", "key api.example.com"], ["not allowed", "value DB_URL"])]); expect([w.s.m.c(C).values(), w.s.m.c(G).values()]).toEqual([[], []]);
  rmSync(join(w.at, ".git"), { recursive: true }); expect(await w.fill()).toEqual([1, expect.stringContaining("home has no clone of demo")]);
}, 120_000);

test.skipIf(!memory)("a machine that the table gives to another project, or whose table or sender says nothing, is not ready, and that row is firm", async () => {
  const w = world(), firm = async (why: string, state = "missing"): Promise<void> => { const [code, out] = await w.ready(); expect(code).toBe(state === "missing" ? 1 : 2); expect(out).toContain(`  ${state} fill sender      Nothing says that this machine is for demo: ${why}`); expect((await w.fill())[0]).toBe(1); expect(w.s.m.c(C).values()).toEqual([]); };
  w.s.table(ROW.replace(/demo$/, "other"), VALUE, API); await firm("the table has no container for demo on vibea2."); w.s.table(ROW, VALUE, VALUE); await firm("line 3 of the table has a name that stands there already"); w.s.table(ROW.replace(IMAGE, OTHER), VALUE, API);
  // the human needs both ids whole
  await firm(`one on vibea2 is of another image: the table has sha256:${OTHER}, there run sha256:${IMAGE} and its gate sha256:${IMAGE}.`); w.s.table(ROW, VALUE, API);
  // also a project that asks for nothing
  w.push(undefined); w.s.table(ROW.replace(/demo$/, "other")); const [, none] = await w.ready(); expect(none).toContain("missing fill sender"); w.push(LIST); w.s.table(ROW, VALUE, API);
  // what starts the sender can end with 0 or 1 too: without the sender's own line it is no answer, also for a project that asks for nothing
  const own = readFileSync(join(w.user, ".local/bin/mission-send"), "utf8"), say = (t: string): void => script(join(w.user, ".local/bin/mission-send"), t), no = "the sender did not say that the table gives vibea2 to demo";
  for (const list of [LIST, {}]) { w.push(list); say('echo "sudo: a password is required" >&2; exit 1\n'); await firm("sudo: a password is required. " + no, "unknown"); for (const t of ["exit 0\n", "echo table other vibea2\n", "echo table demo vibea\n", "echo value DB_URL there\n"]) { say(t); await firm(t.startsWith("echo table") ? t.slice(5, -1) + ". " + no : no, "unknown"); } }
  w.push(LIST); say(own.replace("#!/bin/bash\n", "")); rmSync(join(w.user, ".local/bin/mission-send")); await firm("~/.local/bin/mission-send is not there.", "unknown"); w.spaces["srv-v"] = []; await firm("the sender on vibea gives no answer: its Paseo has no workspace to ask from.", "unknown"); w.off.add("srv-v"); await firm("the sender on vibea gives no answer: the enabled route is offline.", "unknown");
  for (const word of ["nobody", 7]) { w.conf(word); expect((await w.ready())[1]).toContain("  unknown fill sender      Nothing says that this machine is for demo: the sender on " + (word === 7 ? "?" : word) + " gives no answer: no host "); }
  // and where the machine itself cannot be looked at, or does not answer: the word on whose it is still comes
  w.conf(); const was = w.spaces["srv-2"]!; w.spaces["srv-2"] = [{ id: "dead", dir: "/gone" }]; expect((await w.ready())[1]).toMatch(/unknown git clone[^]*unknown fill sender/); w.spaces["srv-2"] = was; w.off.add("srv-2"); expect((await w.ready())[1]).toContain("unknown fill sender");
}, 120_000);

test.skipIf(!memory)("no fill beside the work of another project, nor when nothing says whose work is there; to take away goes", async () => {
  const w = world(); await w.fill(); w.s.asks(); w.spaces["srv-2"]!.push({ id: "d2", dir: w.far, metadata: doer("demo/a") }); expect((await w.fill())[0]).toBe(0); w.s.asks(); w.spaces["srv-2"]!.push({ id: "w2", dir: w.far });
  for (const metadata of [lead("other/b"), doer("other/b"), { ...doer("other/b"), "mission.host": "srv-2" }]) { w.spaces["srv-2"]![2] = { id: "w2", dir: w.far, metadata }; expect(await w.fill()).toEqual([1, expect.stringContaining("other/b has a workspace on host vibea2, so nothing was sent")]); expect(w.s.asks()).toEqual([]); } expect(await w.fill("--check")).toEqual([0, THERE]);
  w.spaces["srv-2"]!.pop(); w.off.add("srv-2"); expect(await w.fill()).toEqual([1, expect.stringContaining("whose work is on host vibea2 is not known, so nothing was sent: the enabled route is offline")]); expect((await w.fill("--forget"))[0]).toBe(0); expect(w.s.m.c(C).values()).toEqual([]);
}, 60_000);

test.skipIf(!memory)("what waits is told by the command and stands in the project chat until it went through", async () => {
  const w = world(), wait = rows(["pending", "key api.example.com"], ["pending", "value DB_URL"]), pin = (more = "") => ["fill-vibea2: Pending on vibea2, it did not go through: mission fill demo --host vibea2" + more]; w.s.put("down", "");
  // a project with no chat gets none
  expect((await w.fill())[0]).toBe(1); expect(w.chat()).toBeNull(); expect(w.chat(true)).toEqual([]);
  expect(await w.fill("--check")).toEqual([1, wait + "no route\nvibea2 does not answer, or not as it should\n"]); expect(w.chat()).toEqual([]); for (let i = 0; i < 2; i++) { expect((await w.fill())[1]).toStartWith(wait); expect(w.chat()).toEqual(pin()); }
  rmSync(join(w.s.d, "down")); expect((await w.fill())[0]).toBe(0); expect(w.chat()).toEqual([]);
  w.off.add("srv-v"); expect(await w.fill("--forget")).toEqual([1, "the sender on vibea gives no answer: the enabled route is offline\n"]); expect(w.chat()).toEqual(pin(" --forget")); w.off.delete("srv-v"); w.s.put("down", ""); expect((await w.fill("--forget"))[0]).toBe(1); expect(w.chat()).toEqual(pin(" --forget"));
  // by the server's id it is the same machine: the same words and the same pin
  expect((await w.run("fill", "demo", "--host", "srv-2"))[0]).toBe(1); expect(w.chat()).toEqual(pin()); expect((await w.run("fill", "demo", "--host", "srv-2", "--forget"))[0]).toBe(1); expect(w.chat()).toEqual(pin(" --forget"));
  // the workspace that is asked from can have lost its folder
  rmSync(join(w.s.d, "down")); w.spaces["srv-v"]!.unshift({ id: "dead", dir: "/gone" }); expect((await w.fill("--forget"))[0]).toBe(0); expect(w.chat()).toEqual([]);
  // one whose end was not seen may have gone on: it is not asked a second time
  w.s.asks(); const plain = w.spaces["srv-v"]!; w.spaces["srv-v"] = [{ id: "cut", dir: w.user }, ...plain]; expect((await w.fill())[1]).toContain("the sender on vibea gives no answer: no end in 1 s"); expect(w.s.asks().length).toBe(3); w.spaces["srv-v"] = plain; expect((await w.fill())[0]).toBe(0);
  // so is the last name, when the machine is gone in the middle of it
  await w.fill("--forget"); w.push({ env: ["DB_URL"] }); w.s.put("cut", "put after"); expect(await w.fill()).toEqual([1, rows(["may be there", "value DB_URL"]) + "vibea2 does not answer any more\n"]); expect(w.chat()).toEqual(pin()); w.s.put("cut", ""); expect((await w.fill())[0]).toBe(0); expect(w.chat()).toEqual([]);
  // an older value is not the one that was asked for: that waits for the human's folder
  rmSync(join(w.s.d, "place/folder/demo/env")); expect(await w.fill()).toEqual([1, rows(["there", "value DB_URL"]) + "not sent now, the older one is still there: value DB_URL\n"]); expect(w.chat()).toEqual([]); expect(w.s.m.c(C).get("DB_URL")).toBe(SECRET);
  // a table that refuses waits for the human and not for the machine
  w.s.table(ROW); w.s.put("place/table", "x\n"); expect((await w.fill())[0]).toBe(1); expect(w.chat()).toEqual([]);
}, 120_000);

test("a host with no such word takes no fill, and is looked at as before; the words of the command", async () => {
  const w = world(); w.conf(null); writeFileSync(join(w.far, ".env"), "DB_URL=x\n"); const [code, out] = await w.ready(); expect(code, out).toBe(0); expect(out).not.toContain("fill sender"); expect(out).toContain("ready   env DB_URL"); expect(out).toContain("The key for api.example.com was not looked at: only a machine with a fill gets it from Mission.\n");
  for (const a of [[], ["--check"], ["--forget"]]) expect(await w.fill(...a)).toEqual([1, "mission: host vibea2 takes no fill: the config has no hosts.vibea2.fill\n"]);
  for (const a of [[], ["demo"], ["demo", "vibea2"], ["demo", "--host"], ["demo", "--host", "--check"], ["demo", "--host", "vibea2", "--check", "--forget"], ["demo", "--host", "vibea2", "--anyway"], ["--host", "vibea2", "demo"]]) expect([a, await w.run("fill", ...a)]).toEqual([a, [1, "mission: fill takes <project> --host <name> [--check | --forget]\n"]]);
  expect(await w.run("fill", "nope", "--host", "vibea2")).toEqual([1, "mission: no project nope in the config\n"]); expect((await w.run("fill", "demo", "--host", "nobody"))[1]).toContain("no host nobody"); expect(w.wire).toEqual([]);
}, 60_000);

test("an answer that is cut or is none gives no yes", () => {
  const to = { project: "p", host: "h" }, needs = needsOf('{"env":["A","B"],"secrets":["B","low"],"keys":["a.example.com"]}'), state = (o: { code: number | null; out: string }) => fillRows({ project: "p", host: "h", needs, said: fillSaid({ code: o.code, out: "table p h\n" + o.out }, to) }).map((r) => r.name + " " + r.state + (r.firm ? " firm" : ""));
  expect(fillNames(needs)).toEqual({ names: ["value A", "value B", "key a.example.com"], odd: ["low"] });
  expect(state({ code: 0, out: "value A there\n" })).toEqual(["sender ready", "A ready", "B unknown", "B unknown", "low missing", "a.example.com unknown"]); expect(state({ code: 1, out: "value A may be there\nvalue B not allowed\nkey a.example.com there it is\n" })).toEqual(["sender ready", "A unknown", "B missing", "B missing", "low missing", "a.example.com unknown"]);
  for (const code of [2, 3, 90, 124, 137, 255, null]) expect(state({ code, out: "value A there\n" })).toEqual(["sender " + (code === 2 ? "missing" : "unknown") + " firm"]);
  expect(fillSaid({ code: 2, out: "table p h\nvalue A there\n" }, to).states.size).toBe(0);
  // what it says beside the names is fit to show
  expect(fillSaid({ code: 1, out: "table p h\nmission-send: denied for me@example.com, token=geheim\n" }, to).why).toEqual(["denied for ... token=..."]);
});
