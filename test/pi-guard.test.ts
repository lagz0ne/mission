// Mission's guard of a Pi doer (server/pi-guard.ts), with a made-up Pi around it: which models it offers, what it starts, what asks
// the lead, and that no key comes into a text. The box itself has its own test (doer-box.test.ts).
import { afterEach, expect, mock, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const ran: string[] = [];
const tool = (name: string) => (_: string, o: any = {}) => ({ name, description: name + ".", parameters: { type: "object", properties: {} }, execute: async (_id: string, x: any) => {
  const how = o.operations ? "box" : o.spawnHook ? "box" : "free";
  ran.push(`${name} ${how} ${x.path ?? (o.spawnHook ? o.spawnHook({ command: x.command, cwd: "/", env: { SECRET: "1" } }).command.slice(0, 40) : x.command)}`);
  return { content: [] };
} });
mock.module("@earendil-works/pi-coding-agent", () => ({ createReadTool: tool("read"), createEditTool: tool("edit"), createWriteTool: tool("write"), createBashTool: tool("bash") }));
const { default: guard, clean } = await import("../server/pi-guard.ts");
const { GUARDED } = await import("../shared/provider-mode.ts");

const roots: string[] = [];
afterEach(() => { ran.length = 0; for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const GO = "opencode-go/deepseek-v4.1-flash", VC = "vercel-ai-gateway/deepseek/deepseek-v4.1-flash", KEYS = { "opencode-go": { type: "api_key", key: "oc_sk_made$up-0001" }, "vercel-ai-gateway": { type: "api_key", key: "!made-up-0002" } };

function world(o: { keys?: unknown; models?: string[]; doerOnly?: unknown } = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "pi-guard-"))), repo = join(home, "repo"), tree = join(home, "x"), g = (d: string, ...a: string[]) => execFileSync("git", ["-C", d, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { stdio: "ignore" });
  roots.push(home);
  mkdirSync(repo); g(repo, "init", "-q", "-b", "main"); g(repo, "commit", "-q", "--allow-empty", "-m", "a"); g(repo, "worktree", "add", "-q", "-b", "x", tree);
  if (o.keys !== null) writeFileSync(join(home, "auth.json"), typeof o.keys === "string" ? o.keys : JSON.stringify(o.keys ?? KEYS));
  writeFileSync(join(home, "config.json"), JSON.stringify({ projects: {}, doerOnly: "doerOnly" in o ? o.doerOnly : { pi: { models: o.models ?? [GO, VC], effort: "high" } } }));
  const providers: Record<string, any> = {}, tools: Record<string, any> = {}, on: Record<string, any> = {}, asked: string[][] = [];
  const env: Record<string, string | undefined> = { HOME: home, MISSION_CONFIG: join(home, "config.json"), MISSION_PI_KEYS: join(home, "auth.json") };
  let level = "high", shown: string[] = [], yes = true;
  const pi = { registerProvider: (n: string, p: any) => { providers[n] = p; }, registerTool: (t: any) => { tools[t.name] = t; }, on: (n: string, f: any) => { on[n] = f; }, getThinkingLevel: () => level,
    getAllTools: () => ["read", "bash", "edit", "write", "create_agent", "grep", "mission_road"].map((name) => ({ name })), setActiveTools: (x: string[]) => { shown = x; } };
  const ctx = { hasUI: true, ui: { confirm: async (a: string, b: string) => { asked.push([a, b]); return yes; } }, model: { provider: "opencode-go", id: "deepseek-v4.1-flash" } };
  return { home, tree, env: () => env, providers, tools, on, asked, ctx, shown: () => shown, no: () => { yes = false; }, level: (l: string) => { level = l; },
    open: (...argv: string[]) => guard(pi, argv, env, tree) };
}

test("asked for its models it offers only a route of the config that has a key, each with the guard's words in its name, and gives no key away", () => {
  const routes = (o: Parameters<typeof world>[0]): string[] => { const w = world(o); w.open("--mode", "rpc"); expect(JSON.stringify(w.providers)).not.toContain("made"); expect(Object.keys(w.tools)).toEqual([]); return Object.values(w.providers).flatMap((p) => p.models.map((m: any) => m.name)); };
  expect(routes({})).toEqual(["DeepSeek V4.1 Flash (Go) " + GUARDED, "DeepSeek V4.1 Flash (Vercel) " + GUARDED]);
  for (const o of [{ keys: { "opencode-go": KEYS["opencode-go"] } }, { models: [GO] }, { models: [GO, "vercel-ai-gateway/another"] }]) expect(routes(o)).toHaveLength(1);
  for (const o of [{ keys: null }, { keys: {} }, { models: [] }]) expect(routes(o)).toEqual([]);
  expect(() => world({ keys: "{" }).open()).toThrow("mission guard: the file of the keys does not read");
  expect(() => world({ doerOnly: undefined }).open()).toThrow('mission guard: the config has no "doerOnly" for pi');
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

test("each tool runs in the box; a write outside, a push and a command that says why it must go outside ask the lead", async () => {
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

test("a long output: Pi's file of it lies in the box's /tmp, and the model reads that name; a file in /tmp is the box's own", async () => {
  const w = world();
  w.open("--model", GO, "--thinking", "high");
  const tmp = w.env().TMPDIR!;
  expect(existsSync(join(tmp, "home"))).toBe(true);
  const image = { type: "image", data: "x" }, of = (text: string) => w.on.tool_result({ toolName: "bash", content: [{ type: "text", text }, image] });
  expect(of(`...\n[Showing the last lines. Full output: ${tmp}/pi-bash-01.log]`)).toEqual({ content: [{ type: "text", text: "...\n[Showing the last lines. Full output: /tmp/pi-bash-01.log]" }, image] });
  expect([of("no such name"), w.on.tool_result({ toolName: "bash" })]).toEqual([undefined, undefined]);
  await w.tools.write.execute("1", { path: "/tmp/notes.txt" }, undefined, undefined, w.ctx);
  expect([w.asked, ran.at(-1)]).toEqual([[], "write box /tmp/notes.txt"]);
  w.on.session_shutdown({ reason: "quit" });
});

test("the box's /tmp goes with the session, and at once when no box can be made; a session that is opened again gets a new one", () => {
  const boxes = () => readdirSync(tmpdir()).filter((n) => n.startsWith("mission-box-")).sort(), before = boxes(), w = world();
  const open = () => { w.open("--model", GO, "--thinking", "high"); return w.env().TMPDIR!; }, first = open(), end = w.on.session_shutdown;
  writeFileSync(join(first, "long.log"), "x");
  const second = open();
  expect(second).not.toBe(first);
  end({ reason: "resume" }); end({ reason: "quit" });
  expect([existsSync(dirname(first)), existsSync(join(second, "home"))]).toEqual([false, true]);
  w.on.session_shutdown({ reason: "quit" });
  expect(boxes()).toEqual(before);
  execFileSync("git", ["-C", w.tree, "config", "extensions.worktreeConfig", "true"]);
  expect(open).toThrow("extensions.worktreeConfig is on");
  expect(boxes()).toEqual(before);
});

test("no other tool, model or level; Paseo's own tools are not shown", () => {
  const w = world(), call = (toolName: string, model = w.ctx.model) => w.on.tool_call({ toolName, input: {} }, { ...w.ctx, model })?.reason ?? "";
  w.open("--model", GO, "--thinking", "high");
  w.on.session_start();
  expect(w.shown()).toEqual(["read", "bash", "edit", "write", "mission_road"]);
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
