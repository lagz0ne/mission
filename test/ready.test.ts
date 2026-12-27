// host-ready, the look at one machine: the real scripts of shared/ready.ts in real clones, over a made-up Paseo link
// (server/ready.ts). Nothing at origin and nothing in the clone changes, and no value, address or URL sign-in is ever said.
import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadConfig } from "../server/core/config.ts";
import { leadStateFile } from "../server/lead-mcp.ts";
import { settingsScript } from "../server/lead-shim.ts";
import { mayHold, type ReadyLink, readyWords } from "../server/ready.ts";
import { ONLY_THERE, onlyThere } from "../shared/branch.ts";
import { atLeast, chatRow, fits, hooksRow, leadRow, needsOf, notReady, readyExit, type ReadyRow, tidy } from "../shared/ready.ts";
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
    may: async () => true, make: async (d) => { calls.push("make " + (d === far ? "far" : d)); return { id: "w2", error: "" }; }, drop: async (id) => { calls.push("drop " + id); },
    run: async (at, script, args, input) => { calls.push("run " + at.id); const r = spawnSync("sh", ["-c", script, "mission-term", ...args], { cwd: at.dir, env, input, encoding: "utf8" }); return { code: r.status, out: r.stdout + r.stderr }; },
    providers: async () => [{ id: "claude", status: "ready", error: "", on: true }], usage: async () => [{ id: "claude", status: "available", error: "", windows: [] }], bases: async () => ({}), folders: async () => ({}), close: async () => { calls.push("close"); },
  };
  const ask: ReadyAsk = { project: "demo", host: "far", dir: home, wantsRemote: true, list: { text: list === undefined ? null : typeof list === "string" ? list : JSON.stringify(list), doubt: "" }, accounts: ["claude"], refused: [], at: "T" };
  const look = (more: Partial<ReadyAsk> = {}, l: Partial<ReadyLink> = {}, open?: () => Promise<ReadyLink>, waits: { open?: number; list?: number; late?: number; hooks?: number } = {}): Promise<ReadyRow[]> =>
    readyWords({ cfg: { ...loadConfig({ HOME: join(dir, "u"), MISSION_CONFIG: cfgFile }), cacheDir: dir }, env: {}, ledgerDir: led, configFile: cfgFile, open: open ?? (async () => ({ ...link, ...l })), waits }).look({ ...ask, ...more });
  const tool = (name: string, body: string): void => { writeFileSync(join(bin, name), "#!/bin/sh\n" + body + "\n"); chmodSync(join(bin, name), 0o755); };
  return { dir, origin, home, far, git, env, calls, link, look, tool, cfgFile, led };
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
  expect([state(rows, "git list"), says(rows, "git list")]).toEqual(["ready", "The project has no mission-needs.json, so only the general part above was looked at: not its tools, values, secrets and sign-ins."]);
  expect([w.git(w.far, "for-each-ref"), w.git(w.far, "status", "--porcelain"), w.git(w.origin, "for-each-ref")]).toEqual(before);
  expect(w.calls).toEqual(["run w1", "close"]);
});

test("no remote is not ready when home has one, and is as before when no machine has one", async () => {
  const w = world(); w.git(w.far, "remote", "remove", "origin");
  const rows = await w.look();
  expect(state(rows, "git remote")).toBe("missing");
  expect(says(rows, "git remote")).toContain("git remote add origin");
  expect(readyExit(rows)).toBe(1);
  expect(state(await w.look({ wantsRemote: false, list: "there" }), "git remote")).toBe("ready");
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

test("the project chat's account, where the config gives it one of its own: a row of its own that stops no start", async () => {
  const w = world(), have = (id: string, status = "ready", error = "") => ({ id, status, error, on: true });
  const signed = { providers: async () => [have("claude"), have("codex")], usage: async () => ["claude", "codex"].map((id) => ({ id, status: "available", error: "", windows: [] })) };
  const both = await w.look({ chat: ["codex", "claude"] }, signed);
  expect([says(both, "signin lead"), says(both, "signin reporter")]).toEqual(["A lead can run on claude (a stored sign-in; it can be out of date).", "The project chat can run on codex, claude (a stored sign-in; it can be out of date)."]);
  // the lead's account is signed in, the chat's own is not
  const other = await w.look({ chat: ["codex", "claude"] });
  expect(says(other, "signin reporter")).toBe("The project chat can run on claude (a stored sign-in; it can be out of date). Not on codex, which the config names for it: its Paseo does not have it.");
  const none = await w.look({ chat: ["codex"] });
  expect([state(none, "signin reporter"), says(none, "signin reporter"), readyExit(none)]).toEqual(["ready", "The project chat has no account there that is signed in: codex: its Paseo does not have it.", 0]);
  // a question that failed says nothing of the account
  expect(chatRow([{ id: "codex", good: "failed", why: "no answer" }, { id: "claude", good: false, why: "signed out" }]).says).toBe("Whether the project chat has an account there is not known: codex: no answer.");
  expect(chatRow([{ id: "codex", good: "failed", why: "no answer" }, { id: "claude", good: true, why: "" }]).says).toBe("The project chat can run on claude (a stored sign-in; it can be out of date). Whether it can on codex, which the config names for it, is not known: no answer.");
  // the chat's accounts are tried apart: one that fails there leaves the lead's row as it is
  const tried: string[][] = [], split = await w.look({ chat: ["codex", "claude"] }, { providers: async (again) => { if (again) { tried.push(again); if (again.includes("codex")) throw new Error("no answer"); } return [have("claude"), have("codex")]; }, usage: async () => [] });
  expect([state(split, "signin lead"), says(split, "signin lead").startsWith("A lead can run on claude"), says(split, "signin reporter"), tried.toSorted()]).toEqual(["ready", true, "The project chat can run on claude; Mission cannot look at that sign-in, only its first turn tells. Whether it can on codex, which the config names for it, is not known: its Paseo could not try it: no answer.", [["claude"], ["codex"]]]);
  expect(state(await w.look(), "signin reporter")).toBe("none");
});

test("the hooks of the Claude accounts a lead can run on: said by name with the command, never a start's matter, nothing written", async () => {
  const w = world(), u = join(w.dir, "u"), say = (rows: readonly ReadyRow[]): string => says(rows, "paseo hooks");
  // node is what the program asks for; this bun is it
  w.tool("node", 'exec "' + process.execPath + '" "$@"');
  const mine = { hooks: true as const, accounts: ["claude", "claude-b", "claude-c", "codex"] }, dirs = { "claude-b": join(u, ".claude-b"), "claude-c": "~/.claude-c" };
  const l = { providers: async () => ["claude", "claude-b", "claude-c", "codex"].map((id) => ({ id, status: "ready", error: "", on: true })), usage: async () => ["claude", "claude-b", "claude-c", "codex"].map((id) => ({ id, status: "available", error: "", windows: [] })), bases: async () => ({ "claude-b": "claude", "claude-c": "claude-b" }), folders: async () => dirs };
  for (const d of [".claude", ".claude-b", ".claude-c", ".paseo"]) mkdirSync(join(u, d));
  writeFileSync(join(u, ".paseo", "config.json"), JSON.stringify({ version: 1, agents: { providers: Object.fromEntries(Object.entries(dirs).map(([id, dir]) => [id, { extends: "claude", env: { CLAUDE_CONFIG_DIR: dir } }])) } }));
  const secret = { env: { SOME_KEY: "geheim" } };
  writeFileSync(join(u, ".claude", "settings.json"), JSON.stringify(secret)); writeFileSync(join(u, ".claude-b", "settings.json"), JSON.stringify(secret));
  const add = spawnSync("sh", ["-c", settingsScript(), "x", "add"], { env: w.env, encoding: "utf8" });
  expect(add.stdout).toContain("mission-settings-ok 0");
  expect(say(await w.look(mine, l))).toBe("Mission's hooks are in the settings of claude, claude-b, claude-c.");
  // one had one of them taken out by hand, one is no JSON
  const tree = (): string => spawnSync("sh", ["-c", "find . -type f | sort | while read -r f; do echo \"$f\"; cat \"$f\"; done; find . | sort"], { cwd: u, encoding: "utf8" }).stdout;
  const file = join(u, ".claude", "settings.json"), one = JSON.parse(readFileSync(file, "utf8")); delete one.hooks.Stop;
  writeFileSync(file, JSON.stringify(one)); writeFileSync(join(u, ".claude-c", "settings.json"), "{ geheim");
  const was = tree(), rows = await w.look(mine, l);
  expect(say(rows)).toBe("Mission's hooks are in the settings of claude-b. Taken out by hand for claude, and they stay out. To put them back: mission-setup --host far --hooks-again. Not known for claude-c (its settings do not read).");
  expect([state(rows, "paseo hooks"), readyExit(rows), tree() === was, JSON.stringify(rows).includes("geheim"), JSON.stringify(rows).includes(".claude")]).toEqual(["ready", 0, true, false, false]);
  // a machine that never had them
  rmSync(join(u, ".local"), { recursive: true }); writeFileSync(file, JSON.stringify(secret)); writeFileSync(join(u, ".claude-b", "settings.json"), "{}");
  expect(say(await w.look(mine, l))).toBe("Mission's hooks are not all in the settings of claude, claude-b: a lead runs without them. To put them there: mission-setup --host far. Not known for claude-c (its settings do not read).");
  // a start does not ask it; nor is it asked where no Claude account is signed in, or of this machine
  const codex = { ...mine, accounts: ["codex"] };
  for (const [a, more] of [[{ ...mine, hooks: undefined }, l], [codex, l], [{ ...mine, host: "here" }, l]] as const) expect(state(await w.look(a as Partial<ReadyAsk>, more), "paseo hooks")).toBe("none");
  // no answer is said, and holds nothing back
  const no = await w.look(mine, { ...l, folders: async () => { throw new Error("the line is down at /home/geheim"); } });
  expect([say(no), readyExit(no)]).toEqual([UNKNOWN + "its answer did not read.", 0]);
});

const UNKNOWN = "Whether Mission's hooks are in the settings there is not known: ";
test("the hooks row says only what it knows, in its own words: no text of the terminal and no path", () => {
  const row = (lines: string[], accounts = ["claude"], dirs: Record<string, string> = {}, code: number | null = 0, end = "mission-settings-ok 1") => hooksRow({ host: "far", accounts, dirs, code, out: [...lines, ...(end ? [end] : [])].join("\n") }).says;
  const P = "/home/geheim/x", mine = "~/.claude/settings.json: ";
  // a whole answer: a line that is not known, with a path in it
  expect(row([mine + "cannot be opened at " + P])).toBe("Not known for claude (its answer did not read).");
  expect(row([mine + "as is " + P, "node: warning " + P])).toBe("Not known for claude (its answer did not read).");
  expect(row(["something else " + P])).toBe("Not known for claude (its settings were not looked at).");
  // one that was cut, that failed, or that had more after its end
  for (const bad of [row([mine + "as is"], undefined, undefined, 0, ""), row([mine + "as is", P + mine + "as is"], undefined, undefined, 0, ""), row([mine + "as is"], undefined, undefined, 1), row([mine + "as is"], undefined, undefined, null), row([], undefined, undefined, 0, "mission-settings-ok 0\n" + P), row([], undefined, undefined, 127, "this host needs node or bun " + P)]) expect(bad).toBe(UNKNOWN + "its answer did not read.");
  expect(hooksRow({ host: "far", accounts: ["claude"], dirs: {}, code: null, out: null, late: true }).says).toBe(UNKNOWN + "no answer in time.");
  // each word it knows
  const each = { "read-only, left alone": "its settings are read-only", "no such folder, left alone": "its folder is not there", "not a JSON object, left alone": "its settings do not read", "hooks is not an object, left alone": "its settings do not read", "hooks.Stop is not a list of hook groups, left alone": "its settings do not read" };
  for (const [line, says] of Object.entries(each)) expect(row([mine + line])).toBe("Not known for claude (" + says + ").");
  // a checkout's hook is not all of Mission's hooks, and setup leaves such a file alone
  expect(row([mine + "it has the mission-hook of a checkout; that one stays, left alone"])).toBe("The settings of claude have the hook of a checkout of Mission, and mission-setup leaves them alone: whether all of the hooks are there is not known.");
  // a folder that ends like another one: the longest that fits, in any order
  const two = [mine + "as is", "~/work/.claude/settings.json: would have put in the mission hooks (a copy first)"], dirs = { near: "/h/u/.claude", work: "/h/u/work/.claude" };
  for (const lines of [two, two.toReversed()]) expect(row(lines, ["near", "work"], dirs)).toBe("Mission's hooks are in the settings of near. Mission's hooks are not all in the settings of work: a lead runs without them. To put them there: mission-setup --host far.");
});

test("the question for the hooks has a short time of its own, and the look goes on", async () => {
  const w = world(LIST), stands = () => new Promise<never>(() => {}), run = w.link.run, limits: (number | undefined)[] = [];
  const slow: Partial<ReadyLink> = { run: async (...x) => { if (!x[1].includes("mission-settings")) return run(...x); limits.push(x[4]); return stands(); } };
  for (const [l, lims] of [[slow, [150]], [{ folders: stands }, []]] as [Partial<ReadyLink>, number[]][]) {
    limits.length = 0;
    const from = Date.now(), rows = await w.look({ hooks: true }, l, undefined, { hooks: 300 });
    expect([says(rows, "paseo hooks"), limits, state(rows, "tool five"), Date.now() - from < 20_000]).toEqual([UNKNOWN + "no answer in time.", lims, "missing", true]);
  }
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
  const w = world(), real = async (at: { id: string; dir: string }): Promise<{ code: number; out: string }> => { w.calls.push("run " + at.id); if (at.id === "dead") throw new Error("the host made no terminal"); return { code: 0, out: "mission-ready|git|clone|ready|Its clone is there.\nmission-ready-end\n" }; };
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
  expect(state(await w.look({ list: { text: null, doubt: "" } }), "tool nowhere")).toBe("none");
  expect(state(await w.look({ list: "there" }), "tool nowhere")).toBe("missing");
  // home's list can be old: the look goes by it, and says so
  const old = await w.look({ list: { text: '{"tools":{"nowhere":""}}', doubt: "Origin did not answer, so its list may be old." } });
  expect([state(old, "tool nowhere"), state(old, "git list"), says(old, "git list")]).toEqual(["missing", "unknown", "Origin did not answer, so its list may be old."]);
  expect(readyExit(await w.look({ list: { text: null, doubt: "Origin did not answer, so its list may be old." } }))).toBe(2);
});

test("a list that is there and empty does not read; it is not no list, at home and on the machine", async () => {
  const w = world("");
  for (const list of [{ text: "", doubt: "" }, "there"] as const) {
    const rows = await w.look({ list });
    expect([says(rows, "git list"), readyExit(rows)]).toEqual(["mission-needs.json on origin/main does not read: it is not JSON.", 2]);
  }
});

test("a list that does not read holds a start back, and what is wrong in it is never repeated", async () => {
  const w = world('{"secrets":["TOKEN=geheim"]}'), rows = await w.look();
  expect([state(rows, "git list"), readyExit(rows)]).toEqual(["unknown", 2]);
  expect(says(rows, "git list")).toBe("mission-needs.json on origin/main does not read: entry 1 of secrets is not a name.");
  for (const bad of ["x", "[]", '{"tools":["bun"]}', '{"tools":{"bun":"new"}}', '{"tools":{"a;b":""}}', '{"env":{}}', '{"signins":["mail"]}', '{"setup":1}']) expect(() => needsOf(bad), bad).toThrow();
  // a key in the place of a name, by its number
  for (const key of ["ghp_geheim", "github_pat_geheim", "sk-geheim", "g".repeat(65)]) for (const [k, v] of [["tools", { bun: "", [key]: "" }], ["env", ["OK", key]], ["secrets", ["OK", key]]] as const) {
    let said = "";
    try { needsOf(JSON.stringify({ [k]: v })); } catch (e) { said = String(e); }
    expect(said).toContain("entry 2 of " + k + " is not a name");
    expect(said).not.toMatch(/geheim|ggg/);
  }
  // for a fill also a field that is not known, or is null, is no list; for the look they are as before
  for (const [k, v] of [["secre ts", ["GEHEIM"]], ["geheim", 1], ["env", null], ["tools", null], ["setup", null]] as const) {
    const list = JSON.stringify({ secrets: ["A"], [k]: v }); expect(needsOf(list).secrets).toEqual(["A"]);
    let said = ""; try { needsOf(list, true); } catch (e) { said = String(e); }
    expect(said).toContain(v === null ? k + " is null" : "it has a field that is none of tools, env, secrets, keys, signins, setup"); expect(said).not.toMatch(/geheim|secre ts/i);
  }
  expect(needsOf("{}", true)).toEqual(needsOf("{}"));
  const text = await w.look({ list: { text: "geheim: 1", doubt: "" } });
  expect(says(text, "git list")).toBe("mission-needs.json on origin/main does not read: it is not JSON.");
  expect(needsOf("{}")).toEqual({ tools: [], env: [], secrets: [], keys: [], signins: [], setup: "" });
});

test("a script that ends early leaves its lines unknown, never ready", async () => {
  const w = world(LIST);
  const rows = await w.look({}, { run: async (_at, script) => ({ code: 0, out: script.includes("ls-remote") ? "" : "mission-ready|tool|one|there|9\nmission-ready|tool|two|there|1" }) });
  expect([state(rows, "git clone"), state(rows, "tool one"), state(rows, "tool two"), state(rows, "env IN_ENV"), state(rows, "signin github")]).toEqual(["unknown", "ready", "unknown", "unknown", "unknown"]);
  // cut after the clone line, or ended by a signal there: every other general line is there, as unknown
  const v = world(), full = v.link.run;
  for (const code of [0, 137]) {
    const cut = await v.look({}, { run: async (...a) => ({ code, out: ((await full(...a)).out.split("\n")[0] ?? "") + "\n" }) });
    expect(cut.filter((x) => x.kind === "git" || x.kind === "room").map((x) => x.name + " " + x.state)).toEqual(["clone ready", "disk unknown", "remote unknown", "fetch unknown", "push unknown", "list ready"]);
    expect(readyExit(cut)).toBe(2);
  }
  // every line but the last one, and every line with an exit that is not 0: the list of the machine did not come whole
  for (const bad of [async (o: { code: number | null; out: string }) => ({ code: 0, out: o.out.replace("mission-ready-end\n", "") }), async (o: { code: number | null; out: string }) => ({ ...o, code: 1 })]) {
    const cut = await v.look({ list: "there" }, { run: async (...a) => bad(await full(...a)) });
    expect([state(cut, "git push"), state(cut, "git list"), readyExit(cut)]).toEqual(["ready", "unknown", 2]);
  }
});

test("a question about an account that fails is unknown and holds a start; no usage to ask is not a failure", async () => {
  const w = world();
  const failed = await w.look({}, { usage: async () => { throw new Error("socket closed, token=geheim"); } });
  expect([state(failed, "signin lead"), says(failed, "signin lead"), readyExit(failed)]).toEqual(["unknown", "Whether a lead is signed in could not be asked: claude: its usage does not read: socket closed, token=....", 2]);
  const untried = await w.look({}, { usage: async () => [], providers: async (again) => { if (again) throw new Error("no answer"); return [{ id: "claude", status: "ready", error: "", on: true }]; } });
  expect([state(untried, "signin lead"), readyExit(untried)]).toEqual(["unknown", 2]);
  // what is known of it still counts
  expect(state(await w.look({ refused: [{ id: "claude", why: "login refused" }] }, { usage: async () => { throw new Error("no"); } }), "signin lead")).toBe("missing");
});

test("a reason goes out without addresses, sign-ins and keys, and still reads as the reason", async () => {
  const long = "a1".repeat(12);
  expect(tidy("fatal: cannot read https://me:geheim@host/x: Permission denied (publickey)")).toBe("fatal: cannot read ... Permission denied (publickey)");
  expect(tidy("login refused for me@example.com, token=geheim1 key: 'geheim 2' SECRET=geheim3 password: geheim4")).toBe("login refused for ... token=... key: ... SECRET=... password: ...");
  expect(tidy("401 Authorization: Bearer geheim5\nnext " + long + " internationalizationrequirement")).toBe("401 Authorization: Bearer ... next ... internationalizationrequirement");
  // one that is cut inside a key: the half of it is too short to be known as one
  expect(tidy("x@" + "y".repeat(380) + " ghp_geheim" + long + long)).toBe("... ...");
  // each way in: git there, its Paseo, a heartbeat, a Paseo that does not open
  const w = world();
  w.git(w.far, "config", "remote.origin.receivepack", "echo 'ERROR: denied, token=geheim " + long + "' >&2; exit 1; :");
  const rows = [
    ...await w.look({ refused: [{ id: "claude", why: "heartbeat failed: bearer geheim" }] }),
    ...await w.look({}, { usage: async () => [{ id: "claude", status: "error", error: "expired, secret=geheim " + long, windows: [] }] }),
    ...await w.look({}, {}, async () => { throw new Error("route closed, password: geheim " + long); }),
  ], text = rows.map((x) => x.says).join("\n");
  expect(text).not.toMatch(new RegExp("geheim|" + long));
  for (const said of ["ERROR: denied, token=...", "heartbeat failed: bearer ...", "expired, secret=...", "route closed, password: ..."]) expect(text).toContain(said);
});

test("a tool with no lowest version is looked for and never run; no word of the shell or of the script is a tool", async () => {
  const w = world({ tools: { three: "", why: "", t: "", fact: "", version: "", path: "", export: "", read: "" } });
  w.tool("three", `echo ran >"${w.dir}/ran"`);
  const rows = (await w.look()).filter((x) => x.kind === "tool");
  expect(rows.map((x) => x.name + " " + x.state)).toEqual(["three ready", ...["why", "t", "fact", "version", "path", "export", "read"].map((x) => x + " missing")]);
  expect(rows[0]?.says).toBe("three is there.");
  expect(existsSync(join(w.dir, "ran"))).toBe(false);
});

test("less than 5 GB free is not ready", async () => {
  const w = world();
  w.tool("df", "echo 'Filesystem 1024-blocks Used Available Capacity Mounted'; echo '/dev/x 9 9 4194304 9% /'");
  const rows = await w.look();
  expect([state(rows, "room disk"), says(rows, "room disk"), readyExit(rows)]).toEqual(["missing", "4.0 GB free, 5 GB is needed.", 1]);
});

test("a Paseo that never opens ends the look in time", async () => {
  const rows = await world().look({}, {}, () => new Promise(() => {}), { open: 30 });
  expect(rows.map((x) => [x.kind, x.state, x.says])).toEqual([["paseo", "missing", "Mission's Paseo there gives no answer: no answer in 0.03 s."]]);
});

test("the hidden workspace: one that comes late goes again, one that stays is said with its id, none where its end could take the folder", async () => {
  const w = world(), none = { spaces: async () => [] };
  const late = await w.look({}, { ...none, make: async () => { await Bun.sleep(150); return { id: "w9", error: "" }; } }, undefined, { list: 40, late: 5000 });
  expect([state(late, "git clone"), w.calls]).toEqual(["unknown", ["drop w9", "close"]]);
  const stays = await w.look({}, { ...none, drop: async () => { throw new Error("busy"); } });
  expect(says(stays, "paseo workspace")).toBe("The hidden workspace w2 of this look could not be taken away (busy): archive it in that Paseo.");
  const never = await w.look({}, { ...none, make: () => new Promise(() => {}) }, undefined, { list: 40, late: 40 });
  expect(says(never, "paseo workspace")).toContain("was asked for and did not come");
  w.calls.length = 0;
  const no = await w.look({}, { ...none, may: async () => false });
  expect([state(no, "git clone"), readyExit(no), w.calls]).toEqual(["unknown", 2, ["close"]]);
  expect(says(no, "git clone")).toContain("could take the folder with it");
  // a clone or a worktree of git alone may; what its Paseo made, or does not say, may not
  const paseo = "wks_0123456789abcdef";
  expect([mayHold("/w", { error: null, isPaseoOwnedWorktree: false }), mayHold("/w", { error: null, isPaseoOwnedWorktree: true }), mayHold("/w", { error: "no" , isPaseoOwnedWorktree: false }), mayHold("/w", null), mayHold("/h/workspaces/" + paseo, { isPaseoOwnedWorktree: false })]).toEqual([true, false, false, false, false]);
});

test("a tool at one version: =1.5.0 is that one, =1.5 each 1.5.x; the row says what is there and what is asked", async () => {
  const list = { tools: { one: "=1.5.0", two: "=1.5", three: "=1.5", four: "=1.5.0", five: "=2", six: "=1.5" } }, w = world(list);
  for (const [name, says] of [["one", "1.5.0"], ["two", "v1.5.12 (build 9)"], ["three", "1.50.1"], ["four", "1.5.1"], ["six", "hello"]] as const) w.tool(name, "echo " + JSON.stringify(says));
  const rows = (await w.look()).filter((x) => x.kind === "tool");
  expect(rows.map((x) => [x.name, x.state, x.says])).toEqual([
    ["one", "ready", "one 1.5.0 is there, the list asks for =1.5.0."],
    ["two", "ready", "two 1.5.12 is there, the list asks for =1.5."],
    ["three", "missing", "three 1.5 is needed, 1.50.1 is there."],
    ["four", "missing", "four 1.5.0 is needed, 1.5.1 is there."],
    ["five", "missing", "five 2 is needed, it is not there."],
    ["six", "unknown", "six 1.5 is needed, and the one there does not say its version."],
  ]);
  expect([fits("1.5", "=1.5.0"), fits("1.5.0", "=1.5.0.0"), fits("1.6", "1.5"), fits("1.4", "1.5"), fits("1.6", "=1.5")]).toEqual([true, true, true, false, false]);
  for (const bad of ["=", "==1", "= 1.5", "=1.5.x", ">=1.5", "=v1", "1.5="]) expect(() => needsOf(JSON.stringify({ tools: { bun: bad } })), bad).toThrow("entry 1 of tools is not a name and a lowest version");
  // the same for a fill
  expect(needsOf(JSON.stringify(list), true).tools[0]).toEqual({ name: "one", lowest: "=1.5.0" });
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
