// Mission's guard of a Pi doer (server/pi-guard.ts), with a made-up Pi around it: which models it offers, what it starts, what asks
// the lead, and that no key comes into a text. The box itself has its own test (doer-box.test.ts).
import { afterEach, expect, mock, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";

const ran: string[] = [];
let longs = Date.now();
let gate: (name: string) => unknown = () => {};
const tool = (name: string) => (_: string, o: any = {}) => ({ name, description: name + ".", parameters: { type: "object", properties: {} }, execute: async (_id: string, x: any) => {
  const how = o.operations ? "box" : o.spawnHook ? "box" : "free";
  await gate(name);
  if (x.command === "fail") throw new Error("it ended with 1");
  if (x.command === "long") { const f = join(tmpdir(), "pi-bash-" + ++longs + ".log"); writeFileSync(f, "all of it"); return { content: [{ type: "text", text: `...\n[Showing the last lines. Full output: ${f}]` }, { type: "image", data: "x" }], details: { fullOutputPath: f }, structuredContent: { full_output_path: f }, isError: true }; }
  ran.push(`${name} ${how} ${x.path ?? (o.spawnHook ? o.spawnHook({ command: x.command, cwd: "/", env: { SECRET: "1" } }).command.slice(0, 40) : x.command)}`);
  return { content: [] };
} });
await mock.module("@earendil-works/pi-coding-agent", () => ({ createReadTool: tool("read"), createEditTool: tool("edit"), createWriteTool: tool("write"), createBashTool: tool("bash") }));
const { default: guard, clean } = await import("../server/pi-guard.ts");
const { missionTools } = await import("../server/pi-mission.ts");
const { GUARDED } = await import("../shared/provider-mode.ts");
const { BWRAP_ENV } = await import("../server/doer-box.ts");
const { MOST } = await import("../server/doer-git.ts");
const inBox = spawnSync("bwrap", ["--unshare-all", "--ro-bind", "/", "/", "true"], { env: BWRAP_ENV }).status === 0 ? test : test.skip;

const roots: string[] = [];
afterEach(() => { ran.length = 0; gate = () => {}; for (const r of roots.splice(0)) { spawnSync("chmod", ["-R", "u+rwx", r]); rmSync(r, { recursive: true, force: true }); } });
const GO = "opencode-go/deepseek-v4.1-flash", VC = "vercel-ai-gateway/deepseek/deepseek-v4.1-flash", KEYS = { "opencode-go": { type: "api_key", key: "oc_sk_made$up-0001" }, "vercel-ai-gateway": { type: "api_key", key: "!made-up-0002" } };

const ID = "bbbbbbbb-1111-4111-8111-111111111111", place = (more: object = { runs: "pi" }, agentId = ID) => ({ request: "r", agentId, state: "starting", serverId: "", workspaceId: "ws", dir: "", branch: "", reason: "", how: "start", by: "", at: "", ...more });

/** The folders of boxes that are there, and the /tmp of the one that is not among had. */
const boxes = (): string[] => readdirSync(tmpdir()).filter((n) => n.startsWith("mission-box-")).sort(), newBox = (had: string[]): string => join(tmpdir(), boxes().find((n) => !had.includes(n))!, "tmp");

/** plugin: the doer's Paseo has the plugin of Mission on, with its tools. */
function world(o: { keys?: unknown; models?: string[]; doerOnly?: unknown; plugin?: boolean } = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "pi-guard-"))), repo = join(home, "repo"), tree = join(home, "x"), g = (d: string, ...a: string[]) => execFileSync("git", ["-C", d, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { stdio: "ignore" });
  roots.push(home);
  mkdirSync(repo); g(repo, "init", "-q", "-b", "main"); g(repo, "commit", "-q", "--allow-empty", "-m", "a"); g(repo, "worktree", "add", "-q", "-b", "x", tree);
  if (o.keys !== null) writeFileSync(join(home, "auth.json"), typeof o.keys === "string" ? o.keys : JSON.stringify(o.keys ?? KEYS));
  writeFileSync(join(home, "config.json"), JSON.stringify({ projects: {}, ledgerDir: join(home, "led"), doerOnly: "doerOnly" in o ? o.doerOnly : { pi: { models: o.models ?? [GO, VC], effort: "high" } } }));
  mkdirSync(join(home, "led", "p"), { recursive: true });
  const crew = (...places: object[]) => writeFileSync(join(home, "led", "p", ".x.crew"), JSON.stringify({ version: 1, mission: "p/x", places }));
  crew(place());
  // "mission" of the release: it answers each call with what it was given, and says when it ends
  const program = join(home, "mission");
  writeFileSync(program, `#!/usr/bin/env bun
const fs = require("node:fs"), end = () => { fs.writeFileSync(${JSON.stringify(join(home, "ended"))}, ""); process.exit(0); };
process.on("SIGTERM", end);
let had = ""; process.stdin.on("data", (d) => { const l = (had + d).split("\\n"); had = l.pop(); for (const x of l) { const m = JSON.parse(x); if (m.id === undefined) continue;
  const text = JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), env: process.env, call: m.params }); process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text }], isError: m.params.arguments.leg === "bad" } }) + "\\n"); } });
`, { mode: 0o755 });
  const providers: Record<string, any> = {}, tools: Record<string, any> = {}, on: Record<string, any> = {}, asked: string[][] = [];
  const env: Record<string, string | undefined> = { PATH: process.env.PATH, PASEO_AGENT_ID: ID, MISSION_LEDGER_DIR: undefined, HOME: home, MISSION_CONFIG: join(home, "config.json"), MISSION_PI_KEYS: join(home, "auth.json") };
  let level = "high", shown: string[] = [], yes = true;
  const pi = { registerProvider: (n: string, p: any) => { providers[n] = p; }, registerTool: (t: any) => { tools[t.name] = t; }, on: (n: string, f: any) => { on[n] = f; }, getThinkingLevel: () => level,
    getAllTools: () => [...new Set([...Object.keys(tools), "create_agent", "grep", ...(o.plugin === false ? [] : ["mission_road"])])].map((name) => ({ name })), setActiveTools: (x: string[]) => { shown = x; } };
  const ctx = { hasUI: true, ui: { confirm: async (a: string, b: string) => { asked.push([a, b]); return yes; } }, model: { provider: "opencode-go", id: "deepseek-v4.1-flash" } };
  return { home, repo, tree, crew, g, env: () => env, providers, tools, on, asked, ctx, shown: () => shown, no: () => { yes = false; }, level: (l: string) => { level = l; },
    open: (...argv: string[]) => guard(pi, argv, env, tree, program) };
}

test("asked for its models it offers only a route of the config that has a key, each with the guard's words in its name, and gives no key away", () => {
  const routes = (o: Parameters<typeof world>[0]): string[] => { const w = world(o); w.open("--mode", "rpc"); expect(JSON.stringify(w.providers)).not.toContain("made"); expect(Object.keys(w.tools)).toEqual([]); return Object.values(w.providers).flatMap((p) => p.models.map((m: any) => m.name)); };
  expect(routes({})).toEqual(["DeepSeek V4.1 Flash (Go) " + GUARDED, "DeepSeek V4.1 Flash (Vercel) " + GUARDED]);
  for (const o of [{ keys: { "opencode-go": KEYS["opencode-go"] } }, { models: [GO] }, { models: [GO, "vercel-ai-gateway/another"] }]) expect(routes(o)).toHaveLength(1);
  for (const o of [{ keys: null }, { keys: {} }, { models: [] }]) expect(routes(o)).toEqual([]);
  expect(() => world({ keys: "{" }).open()).toThrow("mission guard: the file of the keys does not read");
  expect(() => world({ doerOnly: undefined }).open()).toThrow('mission guard: the config has no "doerOnly" for pi');
});

test("an agent of Paseo's own, for a title or a branch, starts nothing here, whatever it names: Paseo goes on to its next provider", () => {
  for (const argv of [["--no-session"], ["--model", GO, "--thinking", "high", "--no-session"], ["--mode", "rpc", "--model", VC, "--no-session"]]) {
    const w = world();
    expect(() => w.open(...argv)).toThrow("mission guard: no doer");
    expect([w.providers, w.tools]).toEqual([{}, {}]);
  }
});

test("only a doer that Mission started on Pi opens: not without an id, nor one of another provider, nor when a list does not read; a first doer too", () => {
  const open = (f: (w: ReturnType<typeof world>) => void) => { const w = world(); f(w); w.open("--model", GO, "--thinking", "high"); w.on.session_shutdown?.({}); return w.providers["opencode-go"].apiKey; };
  const no = (f: (w: ReturnType<typeof world>) => void) => expect(() => open(f)), led = (w: ReturnType<typeof world>, f: string, s: string) => writeFileSync(join(w.home, "led", "p", f), s);
  expect(open(() => {})).toBe("oc_sk_made$$up-0001");
  no((w) => { delete w.env().PASEO_AGENT_ID; }).toThrow("mission guard: no doer: Paseo names no agent");
  no((w) => { w.env().PASEO_AGENT_ID = "../../x"; }).toThrow("mission guard: no doer: Paseo names no agent");
  no((w) => { w.crew(place({})); }).toThrow("mission guard: no doer: Mission did not start this agent here");
  no((w) => { w.crew(place({ runs: "claude" })); }).toThrow("Mission did not start this agent here");
  no((w) => { w.crew(place({ runs: "pi" }, "cccccccc-1111")); }).toThrow("Mission did not start this agent here");
  no((w) => { led(w, ".x.crew", "{"); }).toThrow("mission guard: no doer that is known: the places of p/x do not read");
  no((w) => { rmSync(join(w.home, "led"), { recursive: true }); }).toThrow("mission guard: ENOENT");
  const first = (model: string, end: string | null) => JSON.stringify({ version: 1, mission: "p/y", requestId: "q", revision: 1, state: "pending", reason: null, since: "2026-12-28T07:00:00Z", leadId: null, doerId: null, serverId: null, workspaceId: null, launch: null, notified: false, noticeId: "n", goal: "g", model, effort: null, mode: null, attempts: [{ id: "a", agentId: ID, at: "2026-12-28T07:00:00Z", requestId: "q", serverId: null, workspaceId: "ws", end }], seen: null });
  for (const end of [null, "confirmed"]) expect(open((w) => { w.crew(); led(w, ".y.first-doer", first("pi/" + GO, end)); })).toBe("oc_sk_made$$up-0001");
  for (const [model, end] of [["claude/opus", null], ["pi/" + GO, "stopped"]] as const) no((w) => { w.crew(); led(w, ".y.first-doer", first(model, end)); }).toThrow("Mission did not start this agent here");
});

test("a doer whose place is given back opens to be read: no key, no tool, no word to its model; so does one that is stopped while it runs", async () => {
  const w = world(), line = (id: string, model: string) => writeFileSync(join(w.home, "led", "p", "x.jsonl"), JSON.stringify({ stream: "-", text: `decided: doer ${id} start: model ${model}, effort high, mode none` }) + "\n");
  w.crew(); line(ID, "claude/opus");
  expect(() => w.open("--session", "s")).toThrow("Mission did not start this agent here");
  line(ID, "pi/" + GO); w.open("--session", "s");
  expect([w.providers["opencode-go"].apiKey, w.tools, w.on.input(), w.on.tool_call({ toolName: "bash" }).block]).toEqual(["none", {}, { action: "handled" }, true]);
  const v = world();
  v.open("--model", GO, "--thinking", "high");
  expect(v.on.input()).toBeUndefined();
  v.crew();
  expect(v.on.input()).toEqual({ action: "handled" });
  v.on.session_shutdown({});
});

test("the mission tools: the guard brings a doer's own when nobody else does; outside the box, as this agent, with no key and no file of the worktree", async () => {
  const w = world({ plugin: false });
  Object.assign(w.env(), { MISSION_LEAD: "x", TOKEN: "made-up", ANTHROPIC_API_KEY: "made-up" });
  writeFileSync(join(w.tree, ".env"), "MISSION_CONFIG=/x\n");
  w.open("--model", GO, "--thinking", "high"); w.on.session_start(); w.on.before_agent_start();
  const mission = w.shown().filter((n) => n.startsWith("mission_"));
  expect(mission).toEqual(["mission_road", "mission_leg", "mission_open", "mission_log", "mission_close", "mission_note", "mission_rules"]);
  const say = async (x: object) => (await w.tools.mission_leg.execute("1", x)).content[0].text, got = JSON.parse(await say({ mission: "p/x", leg: "a", state: "now" }));
  expect([got.argv, got.cwd, got.call]).toEqual([["mcp"], "/", { name: "leg", arguments: { mission: "p/x", leg: "a", state: "now" } }]);
  expect(Object.keys(got.env).filter((k) => !["PWD", "SHLVL", "_", "LANG", "TZ", "USER"].includes(k) && !k.startsWith("XDG_")).sort()).toEqual(["HOME", "MISSION_CONFIG", "MISSION_DOER_BOX", "MISSION_LEDGER_DIR", "PASEO_AGENT_ID", "PATH"]);
  expect([got.env.PASEO_AGENT_ID, got.env.MISSION_DOER_BOX, got.env.MISSION_CONFIG, got.env.MISSION_LEDGER_DIR]).toEqual([ID, "pi", w.env().MISSION_CONFIG!, join(w.home, "led")]);
  await expect(say({ mission: "p/x", leg: "bad", state: "now" })).rejects.toThrow("argv");
  w.on.session_shutdown({ reason: "quit" });
  for (let i = 0; i < 40 && !existsSync(join(w.home, "ended")); i++) await Bun.sleep(50);
  expect(existsSync(join(w.home, "ended"))).toBe(true);
  await expect(say({ mission: "p/x", leg: "a", state: "now" })).rejects.toThrow("the session is over");
  // the plugin has them: nothing twice
  const v = world();
  v.open("--model", GO, "--thinking", "high"); v.on.session_start(); v.on.before_agent_start();
  expect([v.shown().filter((n) => n.startsWith("mission_")), Object.keys(v.tools).sort()]).toEqual([["mission_road"], ["bash", "edit", "read", "write"]]);
  v.on.session_shutdown({});
});

test("the mission tools write where the guard found its doer, also when a word of its own names that folder", async () => {
  const w = world({ plugin: false }), other = join(w.home, "other");
  renameSync(join(w.home, "led"), other);
  // from the folder the guard is in: the tools are started in another
  Object.assign(w.env(), { MISSION_LEDGER_DIR: relative(process.cwd(), other) });
  w.open("--model", GO, "--thinking", "high"); w.on.session_start(); w.on.before_agent_start();
  const got = JSON.parse((await w.tools.mission_rules.execute("1", {})).content[0].text);
  expect(got.env.MISSION_LEDGER_DIR).toBe(other);
  w.on.session_shutdown({});
});

test("the mission tools: the end of one that did not start takes no answer from the next; a call that is cancelled already is not made", async () => {
  const kids: any[] = [], start = () => { const c: any = Object.assign(new EventEmitter(), { stdin: Object.assign(new EventEmitter(), { said: [] as any[], write: (s: string) => { c.stdin.said.push(JSON.parse(s)); } }), stdout: Object.assign(new EventEmitter(), { setEncoding: () => c.stdout }), kill: () => {} }); kids.push(c); return c; };
  const m = missionTools("x", {}, "pi", "/led", start as never), rules = m.tools.find((t) => t.name === "mission_rules")!;
  const first = rules.execute("1", {}).catch((e: Error) => e.message);
  kids[0].emit("error", new Error("no such file"));
  expect(await first).toBe("mission mcp does not start");
  const second = rules.execute("2", {});
  kids[0].emit("close");
  kids[1].stdout.emit("data", JSON.stringify({ jsonrpc: "2.0", id: kids[1].stdin.said[0].id, result: { content: [{ type: "text", text: "yes" }] } }) + "\n");
  expect((await second).content).toEqual([{ type: "text", text: "yes" }]);
  await expect(rules.execute("3", {}, AbortSignal.abort())).rejects.toThrow("cancelled");
  expect([kids.length, kids[1].stdin.said.length]).toEqual([2, 1]);
  m.end();
});

test("a start: only a model of the config, at high; the keys go to their own route", () => {
  for (const argv of [["--model", "openai/gpt", "--thinking", "high"], ["--model", GO, "--thinking", "medium"], ["--session", "s", "--thinking", "low"]]) expect(() => world().open(...argv)).toThrow("mission guard: only ");
  expect(() => world({ models: [VC] }).open("--model", GO, "--thinking", "high")).toThrow(`only ${VC} at high, not ${GO} at high`);
  for (const model of [GO, VC]) {
    const w = world();
    w.open("--model", model, "--thinking", "high");
    // "$" and "!" mean something to Pi in this word: written so that it reads the key itself
    expect([w.providers["opencode-go"].apiKey, w.providers["vercel-ai-gateway"].apiKey]).toEqual(["oc_sk_made$$up-0001", "$!made-up-0002"]);
  }
});

inBox("each tool runs in the box; a write outside, a push and a command that says why it must go outside ask the lead", async () => {
  const w = world(), run = (t: string, x: object) => w.tools[t].execute("1", x, undefined, undefined, w.ctx);
  w.open("--model", GO, "--thinking", "high");
  await run("read", { path: "a" }); await run("edit", { path: "a" }); await run("write", { path: join(w.tree, "b") }); await run("bash", { command: "ls" });
  expect(w.asked).toEqual([]);
  expect(ran).toEqual(["read box a", "edit box a", "write box " + join(w.tree, "b"), "bash box exec '/usr/bin/env' 'PATH=/usr/bin:/bin'"]);
  ran.length = 0;
  const out: [string, Record<string, string>, string[]][] = [["write", { path: "../y" }, ["A write outside the worktree", "../y"]], ["edit", { path: w.tree + "y" }, ["A write outside the worktree", w.tree + "y"]],
    ["bash", { command: "git -C . push origin x" }, ["Run this outside the box?", "git -C . push origin x"]], ["bash", { command: "bun install", outside: "a new package" }, ["Run this outside the box? Why: a new package", "bun install"]]];
  for (const [t, x, want] of out) { await run(t, x); expect(w.asked.at(-1)).toEqual(want); expect(ran.at(-1)).toBe(`${t} free ${x.path ?? x.command}`); }
  w.no();
  const had = ran.length;
  for (const [t, x] of out) await expect(run(t, x)).rejects.toThrow("The lead said no to this. Do not try it another way: go on without it, or say in your last message what you need.");
  w.ctx.hasUI = false;
  await expect(run("write", { path: "../y" })).rejects.toThrow("mission guard: no one to ask");
  expect(ran).toHaveLength(had);
});

inBox("a model that fills in outside with a word for nothing gets the box, and nobody is asked; a reason that only begins with one asks, and so does a push", async () => {
  const w = world(), run = (x: object) => w.tools.bash.execute("1", x, undefined, undefined, w.ctx);
  w.open("--model", GO, "--thinking", "high");
  for (const outside of ["none", "null", "no", "n/a", "false", "-", "undefined", "", "  ", " None\n", "NULL", "N/A", null, false]) {
    await run({ command: "ls", outside });
    expect([outside, w.asked, ran.at(-1)?.slice(0, 9)]).toEqual([outside, [], "bash box "]);
  }
  for (const outside of ["no network in the box", "none of the packages is here", "null-check needs the network", "--"]) {
    await run({ command: "ls", outside });
    expect([w.asked.at(-1), ran.at(-1)]).toEqual([["Run this outside the box? Why: " + outside, "ls"], "bash free ls"]);
  }
  await run({ command: "git push", outside: "none" });
  expect([w.asked.at(-1), ran.at(-1)]).toEqual([["Run this outside the box?", "git push"], "bash free git push"]);
  expect(w.tools.bash.parameters.properties.outside.description).toContain("Leave it out when the box is enough");
});

inBox("a long output: Pi's file of it goes to the box's /tmp, and the model reads that name; a file in /tmp is the box's own", async () => {
  const w = world(), run = (t: string, x: object) => w.tools[t].execute("1", x, undefined, undefined, w.ctx), before = boxes(), tmp = () => newBox(before);
  w.open("--model", GO, "--thinking", "high");
  // Pi's loader keeps the code of this file, compiled, where TMPDIR says: never in a folder that the doer can write
  expect(w.env().TMPDIR).toBeUndefined();
  for (const x of [{ command: "long" }, { command: "long", outside: "it is long" }]) {
    const out = await run("bash", x), at = "/tmp/pi-bash-" + longs + ".log";
    expect(out).toEqual({ content: [{ type: "text", text: `...\n[Showing the last lines. Full output: ${at}]` }, { type: "image", data: "x" }], details: { fullOutputPath: at }, structuredContent: { full_output_path: at }, isError: true });
    expect([readFileSync(join(tmp(), at.slice(5)), "utf8"), existsSync(join(tmpdir(), at.slice(5)))]).toEqual(["all of it", false]);
  }
  // a file that the doer put there before under that name is not written through
  symlinkSync(join(w.home, "elsewhere"), join(tmp(), "pi-bash-" + (longs + 1) + ".log"));
  await run("bash", { command: "long" });
  expect(existsSync(join(w.home, "elsewhere"))).toBe(false);
  rmSync(join(tmpdir(), "pi-bash-" + longs + ".log"));
  w.asked.length = 0;
  await run("write", { path: "/tmp/notes.txt" });
  expect([w.asked, ran.at(-1)]).toEqual([[], "write box /tmp/notes.txt"]);
  w.on.session_shutdown({ reason: "quit" });
});

inBox("commands run one after the other; what the step after one has to say stands under its output, also of one that failed", async () => {
  const w = world(), run = (command: string) => w.tools.bash.execute("1", { command }, undefined, undefined, w.ctx);
  w.open("--model", GO, "--thinking", "high");
  let now = 0, most = 0;
  gate = async () => { now++; most = Math.max(most, now); await Bun.sleep(60); now--; };
  await Promise.all([run("a"), run("b"), run("c")]);
  expect([most, ran.length]).toEqual([1, 3]);
  // the worktree stands on a branch of nobody's: the fake shell does what a command in the box would have done
  gate = () => { w.g(w.repo, "branch", "-f", "taken"); w.g(w.tree, "symbolic-ref", "HEAD", "refs/heads/gone"); };
  expect((await run("d")).content).toEqual([]);
  gate = () => { writeFileSync(join(w.home, "repo", ".git", "worktrees", "x", "HEAD"), "no head"); };
  await expect(run("fail")).rejects.toThrow(/^it ended with 1\n\nMission: what git did here is not outside yet: /);
  w.on.session_shutdown({});
});

inBox("a second session of the same worktree waits for a command of the first; one that waited too long did not run, and what the layer has to say stands under the next", async () => {
  const w = world(), wait = MOST.wait, run = (t: any, command: string) => t.execute("1", { command }, undefined, undefined, w.ctx);
  w.open("--model", GO, "--thinking", "high"); const first = w.tools.bash, end = w.on.session_shutdown;
  w.open("--model", GO, "--thinking", "high"); const second = w.tools.bash;
  try {
    MOST.wait = 0.3;
    let go = (): void => {}; const there = new Promise<void>((ok) => { gate = () => { ok(); return new Promise<void>((done) => { go = done; }); }; });
    const one = run(first, "one"); await there; gate = () => {};
    await expect(run(second, "two")).rejects.toThrow("Mission: another session works in this worktree, and its command has not ended for 0.3 seconds. This command did not run");
    expect(ran).toEqual([]);
    go(); await one; MOST.wait = 20;
    // its branch goes away outside: the command does not run, the one after it does
    w.g(w.tree, "checkout", "-q", "--detach"); w.g(w.repo, "branch", "-D", "x"); w.g(w.tree, "symbolic-ref", "HEAD", "refs/heads/x");
    await expect(run(second, "two")).rejects.toThrow(/^Mission: there is no branch x outside any more[^]*\nThis command did not run\.$/);
    expect(ran).toHaveLength(1);
    expect((await run(first, "three")).content).toEqual([]);
    expect(ran).toHaveLength(2);
  } finally { MOST.wait = wait; end({}); w.on.session_shutdown({}); }
});

inBox("a command that waits when the session ends does not start; the one that runs goes to its end", async () => {
  const w = world(), run = (command: string) => w.tools.bash.execute("1", { command }, undefined, undefined, w.ctx);
  w.open("--model", GO, "--thinking", "high");
  let go = (): void => {}; const there = new Promise<void>((ok) => { gate = () => { ok(); return new Promise<void>((done) => { go = done; }); }; });
  const one = run("one"), two = run("two");
  await there; gate = () => {}; w.on.session_shutdown({ reason: "quit" }); go();
  expect((await one).content).toEqual([]);
  await expect(two).rejects.toThrow("mission guard: the session ended, so this command did not run");
  expect(ran).toHaveLength(1);
  // while its folder is made ready
  w.open("--model", GO, "--thinking", "high");
  const layers = join(w.home, ".local/state/mission/doer-git"), state = join(layers, readdirSync(layers)[0]!, "state.json"), three = run("three");
  while (!readFileSync(state, "utf8").includes("importing")) await Bun.sleep(1);
  w.on.session_shutdown({ reason: "quit" });
  await expect(three).rejects.toThrow("mission guard: the session ended, so this command did not run");
  expect(ran).toHaveLength(1);
});

test("a tool that runs when the session ends keeps its folder until it is done", async () => {
  const w = world(), before = boxes();
  w.open("--model", GO, "--thinking", "high");
  const tmp = newBox(before);
  let go = (): void => {};
  gate = () => new Promise<void>((ok) => { go = ok; });
  const reading = w.tools.read.execute("1", { path: "a" }, undefined, undefined, w.ctx);
  await Bun.sleep(10);
  w.on.session_shutdown({ reason: "quit" });
  expect(existsSync(join(tmp, "home"))).toBe(true);
  go(); await reading;
  expect(existsSync(dirname(tmp))).toBe(false);
});

test("the box's /tmp goes with the session, and at once when no box can be made; a session that is opened again gets a new one", () => {
  const before = boxes(), w = world();
  const open = () => { const had = boxes(); w.open("--model", GO, "--thinking", "high"); return newBox(had); }, first = open(), end = w.on.session_shutdown;
  writeFileSync(join(first, "long.log"), "x");
  const second = open();
  expect(second).not.toBe(first);
  end({ reason: "resume" }); end({ reason: "quit" });
  expect([existsSync(dirname(first)), existsSync(join(second, "home"))]).toEqual([false, true]);
  w.on.session_shutdown({ reason: "quit" });
  expect(boxes()).toEqual(before);
  // and one that ended before the next opens
  open(); w.on.session_shutdown({ reason: "quit" });
  expect(boxes()).toEqual(before);
  execFileSync("git", ["-C", w.tree, "config", "extensions.worktreeConfig", "true"]);
  expect(open).toThrow("extensions.worktreeConfig is on");
  expect(boxes()).toEqual(before);
});

test("no other tool, model or level; Paseo's own tools are not shown", () => {
  const w = world(), call = (toolName: string, model = w.ctx.model) => w.on.tool_call({ toolName, input: {} }, { ...w.ctx, model })?.reason ?? "";
  w.open("--model", GO, "--thinking", "high");
  w.on.session_start();
  expect(w.shown()).toEqual(["read", "edit", "write", "bash", "mission_road"]);
  expect([call("bash"), call("mission_open")]).toEqual(["", ""]);
  expect(call("create_agent")).toBe("mission guard: create_agent is not a tool of a Pi doer");
  expect(call("bash", { provider: "openai", id: "gpt" })).toContain("not openai/gpt at high");
  w.level("low");
  expect(call("bash")).toContain(`not ${GO} at low`);
  expect(() => w.on.user_bash()).toThrow("no command outside the tools");
});

test("what a provider says of a failed call holds no key: not the keys themselves, nor what has the form of one", () => {
  const w = world();
  w.open("--model", GO, "--thinking", "high");
  const said = (errorMessage?: string) => w.on.message_end({ message: { role: "assistant", content: [], errorMessage } })?.message.errorMessage;
  expect(said("401: the key oc_sk_made$up-0001 is not known, nor !made-up-0002")).toBe("401: the key [key] is not known, nor [key]");
  expect(said("bad oc_sk_another_9999 and vck_abcdef123456")).toBe("bad [key] and [key]");
  // Go's own words when the workspace has none of it: shown as they are
  const none = "403: This workspace doesn't have OpenCode Go";
  expect([said(none), said(undefined), clean(none, [""])]).toEqual([undefined, undefined, none]);
});
