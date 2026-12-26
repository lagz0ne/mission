// host-ready, the look at one machine: the real scripts of shared/ready.ts in real clones, over a made-up Paseo link
// (server/ready.ts). Nothing at origin and nothing in the clone changes, and no value, address or URL sign-in is ever said.
import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadConfig } from "../server/core/config.ts";
import { leadStateFile } from "../server/lead-mcp.ts";
import { type ReadyLink, readyWords } from "../server/ready.ts";
import { ONLY_THERE, onlyThere } from "../shared/branch.ts";
import { atLeast, leadRow, needsOf, notReady, readyExit, type ReadyRow } from "../shared/ready.ts";
import type { ReadyAsk } from "../src/mission/types.ts";

const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const ID = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@invalid", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };
/** An origin with main, home's clone, a machine's clone, and the folders of the tools that machine has. */
function world(list?: object | string) {
  const dir = mkdtempSync(join(tmpdir(), "ready-")), origin = join(dir, "origin.git"), home = join(dir, "home"), far = join(dir, "far"), bin = join(dir, "bin"), led = join(dir, "led"), cfgFile = join(dir, "config.json");
  dirs.push(dir);
  for (const d of [bin, led, join(dir, "u")]) mkdirSync(d);
  const git = (cwd: string, ...a: string[]) => { const r = spawnSync("git", ["-C", cwd, ...a], { encoding: "utf8", env: { ...process.env, ...ID } }); if (r.status !== 0) throw new Error(a.join(" ") + ": " + r.stderr); return r.stdout.trim(); };
  git(dir, "init", "-q", "--bare", "-b", "main", origin); git(dir, "clone", "-q", origin, home); git(home, "checkout", "-q", "-B", "main");
  writeFileSync(join(home, "a"), "a\n");
  if (list !== undefined) writeFileSync(join(home, "mission-needs.json"), typeof list === "string" ? list : JSON.stringify(list));
  git(home, "add", "-A"); git(home, "commit", "-qm", "one"); git(home, "push", "-q", "origin", "main"); git(dir, "clone", "-q", origin, far);
  writeFileSync(cfgFile, JSON.stringify({ projects: { demo: home }, ledgerDir: led, hosts: { far: { serverId: "srv-far", port: 4567, projects: { demo: far } }, bare: { serverId: "srv-bare", projects: {} } } }));
  writeFileSync(leadStateFile(led), JSON.stringify({ pid: process.pid, port: 1, hosts: { far: { serverId: "srv-far", remotePort: 4567 } } }));
  const env: Record<string, string> = { HOME: join(dir, "u"), PATH: bin + ":/usr/bin:/bin", SHELL: "/bin/sh", ...ID };
  const calls: string[] = [];
  const link: ReadyLink = {
    version: "0.22.3", spaces: async () => [{ id: "w1", dir: far }],
    make: async (d) => { calls.push("make " + (d === far ? "far" : d)); return "w2"; }, drop: async (id) => { calls.push("drop " + id); },
    run: async (at, script, args, input) => { calls.push("run " + at.id); const r = spawnSync("sh", ["-c", script, "mission-term", ...args], { cwd: at.dir, env, input, encoding: "utf8" }); return { code: r.status, out: r.stdout + r.stderr }; },
    providers: async () => [{ id: "claude", status: "ready", error: "", on: true }], usage: async () => [{ id: "claude", status: "available", error: "", windows: [] }], bases: async () => ({}), close: async () => { calls.push("close"); },
  };
  const ask: ReadyAsk = { project: "demo", host: "far", dir: home, wantsRemote: true, list: list === undefined ? "" : typeof list === "string" ? list : JSON.stringify(list), accounts: ["claude"], refused: [], at: "T" };
  const look = (more: Partial<ReadyAsk> = {}, l: Partial<ReadyLink> = {}, open?: () => Promise<ReadyLink>): Promise<ReadyRow[]> =>
    readyWords({ cfg: { ...loadConfig({ HOME: join(dir, "u"), MISSION_CONFIG: cfgFile }), cacheDir: dir }, env: {}, ledgerDir: led, configFile: cfgFile, open: open ?? (async () => ({ ...link, ...l })) }).look({ ...ask, ...more });
  const tool = (name: string, body: string): void => { writeFileSync(join(bin, name), "#!/bin/sh\n" + body + "\n"); chmodSync(join(bin, name), 0o755); };
  return { dir, origin, home, far, git, env, calls, look, tool, cfgFile, led };
}
const state = (rows: readonly ReadyRow[], name: string): string => rows.find((x) => x.kind + " " + x.name === name)?.state ?? "none";
const says = (rows: readonly ReadyRow[], name: string): string => rows.find((x) => x.kind + " " + x.name === name)?.says ?? "none";

test("a machine that is ready: every general line, nothing changed there or at origin", async () => {
  const w = world(), before = [w.git(w.far, "for-each-ref"), w.git(w.far, "status", "--porcelain"), w.git(w.origin, "for-each-ref")];
  // git asks nothing on the terminal there: what the other end is started with says so
  w.git(w.far, "config", "remote.origin.uploadpack", `echo "prompt $GIT_TERMINAL_PROMPT" >"${w.dir}/prompt"; git-upload-pack`);
  const rows = await w.look();
  expect(readFileSync(join(w.dir, "prompt"), "utf8")).toBe("prompt 0\n");
  expect(rows.map((x) => x.kind + " " + x.name)).toEqual(["paseo answers", "git clone", "room disk", "git remote", "git fetch", "git push", "signin lead", "git list"]);
  expect(rows.filter((x) => x.name !== "disk" && x.state !== "ready")).toEqual([]);
  expect(rows[0]).toEqual({ project: "demo", machine: "far", kind: "paseo", name: "answers", state: "ready", says: "Mission's Paseo 0.22.3 answers.", at: "T" });
  expect(says(rows, "git list")).toContain("has no mission-needs.json");
  expect([w.git(w.far, "for-each-ref"), w.git(w.far, "status", "--porcelain"), w.git(w.origin, "for-each-ref")]).toEqual(before);
  expect(w.calls).toEqual(["run w1", "close"]);
});

test("no remote is not ready when home has one, and is as before when no machine has one", async () => {
  const w = world(); w.git(w.far, "remote", "remove", "origin");
  const rows = await w.look();
  expect(state(rows, "git remote")).toBe("missing");
  expect(says(rows, "git remote")).toContain("git remote add origin");
  expect(readyExit(rows)).toBe(1);
  expect(state(await w.look({ wantsRemote: false, list: null }), "git remote")).toBe("ready");
});

test("a push that origin refuses, and an origin that does not answer, with git's reason and no sign-in or address in it", async () => {
  const w = world();
  // a server that lets it read and not write, as GitHub does
  w.git(w.far, "config", "remote.origin.receivepack", "echo 'ERROR: Permission to demo denied to me@example.com at https://me:geheim@host/x' >&2; exit 1; :");
  const rows = await w.look();
  expect(state(rows, "git fetch")).toBe("ready");
  expect(state(rows, "git push")).toBe("missing");
  expect(says(rows, "git push")).toContain("Permission to demo denied to ...");
  expect(JSON.stringify(rows)).not.toMatch(/geheim|me@example/);
  w.git(w.far, "remote", "set-url", "origin", join(w.dir, "gone.git"));
  const none = await w.look();
  expect([state(none, "git fetch"), state(none, "git push")]).toEqual(["missing", "missing"]);
});

test("no account for a lead that is signed in; one that works is enough; one that cannot be looked at is said", async () => {
  const w = world(), have = (id: string, status = "ready", error = "", on = true) => ({ id, status, error, on });
  const out = await w.look({ accounts: ["claude", "codex", "omp"] }, { providers: async () => [have("claude"), have("codex", "error", "Authentication required: not logged in")], usage: async () => [{ id: "claude", status: "error", error: "token of me@example.com expired", windows: [] }] });
  expect(state(out, "signin lead")).toBe("missing");
  expect(says(out, "signin lead")).toBe("No account for a lead is signed in: claude: token of ... expired; codex: Authentication required: not logged in; omp: its Paseo does not have it.");
  // the controller's own last try there says more than a stored sign-in
  expect(state(await w.look({ refused: [{ id: "claude", why: "heartbeat failed: login refused" }] }), "signin lead")).toBe("missing");
  expect(state(await w.look({ accounts: ["codex", "claude"] }), "signin lead")).toBe("ready");
  const blind = await w.look({ accounts: ["proof"] }, { providers: async () => [have("proof")], usage: async () => [] });
  expect(state(blind, "signin lead")).toBe("ready");
  expect(says(blind, "signin lead")).toContain("Mission cannot look at that sign-in");
  // its Paseo keeps what it saw at its start: one with no usage to ask is tried anew, and no other one
  const tried: string[][] = [], late = await w.look({ accounts: ["claude", "proof"] }, { providers: async (again) => { if (again) tried.push(again); return [have("claude"), again ? have("proof", "error", "Authentication required") : have("proof")]; }, usage: async () => [{ id: "claude", status: "error", error: "signed out", windows: [] }] });
  expect([state(late, "signin lead"), tried]).toEqual(["missing", [["proof"]]]);
  expect(state(await w.look({}, { providers: async () => { throw new Error("no"); } }), "signin lead")).toBe("unknown");
  expect(leadRow([]).state).toBe("missing");
});

test("a Paseo that is not there, a host with no clone or no link, a clone whose folder is gone", async () => {
  const w = world();
  const off = await w.look({}, {}, async () => { throw new Error("the enabled route is offline"); });
  expect(off.map((x) => [x.kind, x.state, x.says])).toEqual([["paseo", "missing", "Mission's Paseo there gives no answer: the enabled route is offline."]]);
  const bare = await w.look({ host: "bare" });
  expect(bare.map((x) => [x.kind, x.name, x.state])).toEqual([["git", "clone", "missing"]]);
  expect(bare[0]?.says).toContain("hosts.bare.projects.demo");
  expect((await w.look({ host: "nobody" })).map((x) => x.kind + x.state)).toEqual(["paseomissing"]);
  writeFileSync(leadStateFile(w.led), JSON.stringify({ pid: process.pid, port: 1, hosts: {} }));
  expect(says(await w.look(), "paseo answers")).toContain("the link to far is down");
  writeFileSync(leadStateFile(w.led), JSON.stringify({ pid: process.pid, port: 1, hosts: { far: { serverId: "srv-far", remotePort: 4567 } } }));
  rmSync(w.far, { recursive: true });
  expect(state(await w.look({}, { spaces: async () => [{ id: "w1", dir: w.dir }] }), "git clone")).toBe("missing");
});

test("the terminal: the clone's own workspace, else one that is there, else a hidden one that goes again", async () => {
  const w = world(), real = async (at: { id: string; dir: string }): Promise<{ code: number; out: string }> => { w.calls.push("run " + at.id); if (at.id === "dead") throw new Error("the host made no terminal"); return { code: 0, out: "mission-ready|git|clone|ready|Its clone is there.\n" }; };
  await w.look({}, { spaces: async () => [{ id: "x", dir: "/x" }, { id: "w1", dir: w.far }], run: real });
  await w.look({}, { spaces: async () => [{ id: "dead", dir: "/gone" }], run: real });
  await w.look({}, { spaces: async () => [], run: real });
  expect(w.calls).toEqual(["run w1", "close", "run dead", "make far", "run w2", "drop w2", "close", "make far", "run w2", "drop w2", "close"]);
  w.calls.length = 0;
  const no = await w.look({}, { spaces: async () => [], make: async () => { throw new Error("no room"); } });
  expect([state(no, "git clone"), state(no, "signin lead"), readyExit(no)]).toEqual(["unknown", "ready", 2]);
});

const LIST = { tools: { one: "1.5", two: "2.0", three: "", four: "1", five: "3.1", go: "1.20" }, env: ["IN_ENV", "IN_FILE", "IN_LOGIN", "NOT_THERE"], secrets: ["S_SENT", "S_NONE"], signins: ["github", "claude or codex", "codex"], setup: "true" };
test("the project's list: each tool, value, secret and sign-in by its name, and never what is in it", async () => {
  const w = world(LIST);
  w.tool("one", "echo 'one v1.12.0 (build 9)'"); w.tool("two", "echo two 1.9.9"); w.tool("three", "exit 1"); w.tool("four", `echo "$1" >>"${w.dir}/four"; echo hello`); w.tool("go", '[ "$1" = version ] && echo go version go1.22.3 linux/amd64'); w.tool("gh", '[ "$1 $2" = "auth token" ] && echo gho_geheim'); w.tool("codex", "exit 1");
  w.tool("mission-values", "echo S_SENT");
  w.env.IN_ENV = "geheim-1"; writeFileSync(join(w.far, ".env"), "export IN_FILE=geheim-2\nNOT_THERE=\n");
  writeFileSync(join(w.dir, "u", ".profile"), "export IN_LOGIN=geheim-3\n");
  const rows = await w.look(), of = (n: string) => says(rows, n);
  expect(Object.fromEntries(rows.slice(7).map((x) => [x.kind + " " + x.name, x.state]))).toEqual({
    "tool one": "ready", "tool two": "missing", "tool three": "ready", "tool four": "unknown", "tool five": "missing", "tool go": "ready",
    "env IN_ENV": "ready", "env IN_FILE": "ready", "env IN_LOGIN": "ready", "env NOT_THERE": "missing", "secret S_SENT": "ready", "secret S_NONE": "missing",
    "signin github": "ready", "signin claude or codex": "ready", "signin codex": "missing",
  });
  expect(of("tool two")).toBe("two 2.0 is needed, 1.9.9 is there.");
  // a tool is asked for its version and for nothing else
  expect(readFileSync(join(w.dir, "four"), "utf8")).toBe("--version\n");
  expect(of("tool five")).toBe("five 3.1 is needed, it is not there.");
  expect(of("signin codex")).toBe("Not signed in: codex has no sign-in.");
  expect(JSON.stringify(rows)).not.toContain("geheim");
  expect(readyExit(rows)).toBe(1);
  expect(notReady(rows).map((x) => x.name)).toContain("four");
});

test("the list comes from home's clone, or from the machine's own when home has none", async () => {
  const w = world({ tools: { nowhere: "" } });
  expect(state(await w.look({ list: "" }), "tool nowhere")).toBe("none");
  expect(state(await w.look({ list: null }), "tool nowhere")).toBe("missing");
});

test("a list that does not read holds a start back, and what is wrong in it is never repeated", async () => {
  const w = world('{"secrets":["TOKEN=geheim"]}'), rows = await w.look();
  expect([state(rows, "git list"), readyExit(rows)]).toEqual(["unknown", 2]);
  expect(says(rows, "git list")).toBe("mission-needs.json on origin/main does not read: entry 1 of secrets is not a name.");
  for (const bad of ["x", "[]", '{"tools":["bun"]}', '{"tools":{"bun":"new"}}', '{"tools":{"a;b":""}}', '{"env":{}}', '{"signins":["mail"]}', '{"setup":1}']) expect(() => needsOf(bad), bad).toThrow();
  expect(needsOf("{}")).toEqual({ tools: [], env: [], secrets: [], signins: [], setup: "" });
});

test("a script that ends early leaves its lines unknown, never ready", async () => {
  const w = world(LIST);
  const rows = await w.look({}, { run: async (_at, script) => ({ code: 0, out: script.includes("ls-remote") ? "" : "mission-ready|tool|one|there|9" }) });
  expect([state(rows, "git clone"), state(rows, "tool one"), state(rows, "tool two"), state(rows, "env IN_ENV"), state(rows, "signin github")]).toEqual(["unknown", "ready", "unknown", "unknown", "unknown"]);
});

test("versions are read as numbers", () => {
  expect([atLeast("1.10", "1.9"), atLeast("1.4.4", "1.5"), atLeast("2", "2.0.0"), atLeast("22.1", "22")]).toEqual([true, false, true, true]);
});

test("what is only in a worktree there: its commits by name and its files; nothing when origin has all", () => {
  const w = world(), at = { dir: "/w", host: "far", key: "demo/a" };
  const look = (): string => onlyThere(spawnSync("sh", ["-c", ONLY_THERE], { cwd: w.far, encoding: "utf8", env: { ...process.env, ...ID } }).stdout, at);
  expect(look()).toBe("");
  w.git(w.far, "checkout", "-qb", "m-a");
  for (const n of ["1", "2"]) w.git(w.far, "commit", "-q", "--allow-empty", "-m", "far-" + n);
  writeFileSync(join(w.far, "new"), "x");
  expect(look()).toMatch(/^only in \/w on host far, not at origin: 2 commits \([0-9a-f]+ far-2; [0-9a-f]+ far-1\) and 1 uncommitted file\. They stay there: /);
  w.git(w.far, "push", "-q", "origin", "m-a"); rmSync(join(w.far, "new"));
  expect(look()).toBe("");
  w.git(w.far, "remote", "remove", "origin");
  expect(look()).toContain("not at origin: its commits (that clone has no remote)");
  expect(onlyThere("", at)).toContain("could not look");
  // a git that does not answer is not "nothing"
  w.git(w.dir, "init", "-q", "bare-one");
  expect(onlyThere(spawnSync("sh", ["-c", ONLY_THERE], { cwd: join(w.dir, "bare-one"), encoding: "utf8" }).stdout, at)).toContain("could not look");
  expect(existsSync(w.far)).toBe(true);
});
