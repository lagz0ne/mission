// Mission's guard of a Pi doer: the one extension its Pi loads (docs/handoff/mediator-2.md has the entry for Paseo's config). Pi has no
// limits of its own: here bash, read, edit and write run in a box (server/doer-box.ts), what must go outside asks the lead, only the
// models of the config start, at the one level, and only this file has the keys. Without it Pi has no key and no model to ask.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";
import { createBashTool, createEditTool, createReadTool, createWriteTool, type Tool } from "@earendil-works/pi-coding-agent";
import { doerOnlyOf, GUARDED } from "../shared/provider-mode.ts";
import { configPath } from "./core/config.ts";
import { boxAt, boxLine, boxTmp, BWRAP_ENV, endTmp } from "./doer-box.ts";

const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, only = { off: null, minimal: null, low: null, medium: null, high: "high", xhigh: null, max: null };
/** The routes, each with its one model. Pi offers no other: Paseo picks a cheap model of any provider for its titles, and would spend these keys on it. */
export const ROUTES: Record<string, any> = {
  "opencode-go": { baseUrl: "https://opencode.ai/inference/go/openai/v1", api: "openai-completions", models: [{ id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash (Go) " + GUARDED, reasoning: true, input: ["text"], cost, contextWindow: 1000000, maxTokens: 384000, thinkingLevelMap: only, compat: { supportsStore: false, supportsStrictMode: true, maxTokensField: "max_tokens", requiresReasoningContentOnAssistantMessages: true, thinkingFormat: "deepseek" } }] },
  "vercel-ai-gateway": { baseUrl: "https://ai-gateway.vercel.sh", api: "anthropic-messages", models: [{ id: "deepseek/deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash (Vercel) " + GUARDED, reasoning: true, input: ["text"], cost, contextWindow: 1048576, maxTokens: 32768, thinkingLevelMap: only, compat: { allowEmptySignature: true } }] },
};
const TOOLS = new Set(["bash", "read", "edit", "write"]), LEVEL = "high";
const NO = "The lead said no to this. Do not try it another way: go on without it, or say in your last message what you need.";
/** A text with no key in it: the keys themselves, and what has the form of one. */
export const clean = (text: string, keys: readonly string[]): string =>
  keys.reduce((s, k) => (k === "" ? s : s.replaceAll(k, "[key]")), text).replace(/\b(?:oc_sk_|vck_|sk-|sk_)[A-Za-z0-9_-]{6,}/g, "[key]");

const arg = (argv: readonly string[], n: string): string => { const i = argv.indexOf(n); return i < 0 ? "" : argv[i + 1] ?? ""; };
const run = (args: readonly string[], cmd: readonly string[], input?: string): Promise<{ code: number | null; out: Buffer; err: string }> => new Promise((ok, no) => {
  const c = spawn("bwrap", [...args, "--", ...cmd], { stdio: ["pipe", "pipe", "pipe"], env: BWRAP_ENV }), out: Buffer[] = [], err: Buffer[] = [];
  c.on("error", no); c.stdout.on("data", (d: Buffer) => out.push(d)); c.stderr.on("data", (d: Buffer) => err.push(d)); c.stdin.on("error", () => { /* it ended before it read all */ }); c.stdin.end(input);
  c.on("close", (code) => ok({ code, out: Buffer.concat(out), err: Buffer.concat(err).toString() }));
});

export default function guard(pi: any, argv: readonly string[] = process.argv, env: NodeJS.ProcessEnv = process.env, at = process.cwd()): void {
  const stop = (why: string): never => { throw new Error("mission guard: " + why); };
  const home = env.HOME || homedir(), keysFile = env.MISSION_PI_KEYS || stop("MISSION_PI_KEYS does not name the file of the keys");
  const key = (p: string): string => { const k: unknown = keys[p]?.key; return typeof k === "string" ? k : ""; };
  let keys: Record<string, { key?: unknown } | undefined> = {};
  if (existsSync(keysFile)) try { keys = JSON.parse(readFileSync(keysFile, "utf8")) ?? {}; } catch { stop("the file of the keys does not read"); }
  // the models and the box are the config's word, so Mission and this guard go by the same one
  const words = doerOnlyOf(JSON.parse(readFileSync(configPath(env), "utf8")).doerOnly).doerOnly?.pi ?? stop('the config has no "doerOnly" for pi');
  const models = words.models.filter((m) => ROUTES[m.slice(0, m.indexOf("/"))]?.models.some((x: { id: string }) => x.id === m.slice(m.indexOf("/") + 1)));
  const routes = Object.keys(ROUTES).filter((p) => key(p) !== "" && models.some((m) => m.startsWith(p + "/")));

  // Paseo names the model and the level on the command line: another one does not start. With no model it only asks for the list
  const model = arg(argv, "--model"), level = arg(argv, "--thinking"), list = model === "" && !argv.includes("--session");
  if (list) {
    for (const p of routes) pi.registerProvider(p, { ...ROUTES[p], apiKey: "none" });
    pi.on("tool_call", () => ({ block: true, reason: "mission guard: no doer" }));
    pi.on("input", () => ({ action: "handled" }));
    return;
  }
  if ((model !== "" && !models.includes(model)) || (level !== "" && level !== LEVEL)) stop(`only ${models.join(" or ") || "a model the config names"} at ${LEVEL}, not ${model} at ${level}`);
  const cwd = realpathSync(at), tmp = boxTmp();
  const { args, top } = (() => { try { const box = boxAt(cwd, words, tmp, [keysFile], home); box.args(); return box; } catch (e) { endTmp(tmp); throw e; } })();
  // Pi says this once for each session it ends, also when it goes on with another: that one loads this file anew and gets a folder of its own
  pi.on("session_shutdown", () => { endTmp(tmp); });
  // Pi keeps the whole of a long output in a file and names it to the model: it lies where the box has its /tmp, and is named as the box sees it
  env.TMPDIR = tmp;
  pi.on("tool_result", (event: any) => {
    const seen = (event.content ?? []).map((c: any) => (c?.type === "text" && String(c.text).includes(tmp + "/") ? { ...c, text: c.text.replaceAll(tmp + "/", () => "/tmp/") } : c));
    return seen.some((c: unknown, i: number) => c !== event.content[i]) ? { content: seen } : undefined;
  });
  // "$" and a first "!" have a meaning for Pi in this word
  for (const p of routes) pi.registerProvider(p, { ...ROUTES[p], apiKey: key(p).replaceAll("$", () => "$$").replace(/^!/, () => "$!") });
  const secret = Object.keys(keys).map(key);

  // the box has a /tmp of its own: a file there is no write outside
  const inside = (p: string): boolean => { const a = isAbsolute(p) ? resolve(p) : resolve(cwd, p); return a === top || a.startsWith(top + sep) || (a.startsWith("/tmp" + sep) && !a.startsWith(home + sep)); };
  const ask = async (ctx: any, what: string, text: string): Promise<void> => {
    if (!ctx?.hasUI) stop("no one to ask");
    if (!await ctx.ui.confirm(what, text)) throw new Error(NO);
  };
  const need = (r: { code: number | null; err: string }, p: string): void => {
    if (r.code === 0) return;
    throw Object.assign(new Error((r.code === 44 ? "ENOENT: no such file in the box: " : "the box does not allow it: ") + p + (r.err ? " (" + r.err.trim().slice(0, 200) + ")" : "")), r.code === 44 ? { code: "ENOENT" } : {});
  };
  const operations = {
    readFile: async (p: string) => { const r = await run(args(), ["cat", "--", p]); need(r, p); return r.out; },
    access: async (p: string) => { need(await run(args(), ["sh", "-c", 'test -e "$1" || exit 44; test -r "$1"', "sh", p]), p); },
    writeFile: async (p: string, s: string) => { need(await run(args(), ["sh", "-c", 'cat > "$1"', "sh", p], s), p); },
    mkdir: async (p: string) => { need(await run(args(), ["mkdir", "-p", "--", p]), p); },
  };
  pi.registerTool(createReadTool(cwd, { operations }));
  const files: [Tool, Tool][] = [[createEditTool(cwd, { operations }), createEditTool(cwd)], [createWriteTool(cwd, { operations }), createWriteTool(cwd)]];
  for (const [boxed, free] of files) pi.registerTool({ ...boxed, execute: async (id: string, x: any, signal: any, up: any, ctx: any) => {
    if (inside(String(x.path))) return boxed.execute(id, x, signal, up, ctx);
    await ask(ctx, "A write outside the worktree", String(x.path));
    return free.execute(id, x, signal, up, ctx);
  } });
  const free = createBashTool(cwd), shut = createBashTool(cwd, { exposeSessionEnvironment: false, spawnHook: (c) => ({ command: boxLine(args(), c.command), cwd: c.cwd, env: BWRAP_ENV }) });
  const parameters = structuredClone(free.parameters);
  parameters.properties.outside = { type: "string", description: "Why this command must run outside the box. The lead is asked first." };
  pi.registerTool({ ...free, parameters, description: free.description + " Commands run in a box: the worktree can be written, there is no network and no login. For a push, an install or a write elsewhere give outside: <why>; your lead is asked.",
    execute: async (id: string, x: any, signal: any, up: any, ctx: any) => {
      const { outside, ...rest } = x;
      if (!outside && !/\bgit\b[^|;&\n]*\bpush\b/.test(String(x.command))) return shut.execute(id, rest, signal, up, ctx);
      await ask(ctx, "Run this outside the box?" + (outside ? " Why: " + outside : ""), String(x.command));
      return free.execute(id, rest, signal, up, ctx);
    } });
  pi.on("tool_call", (event: any, ctx: any) => {
    // a check that a mission tool brings runs in Mission's own box (shared/boxed-check.ts)
    if (!TOOLS.has(event.toolName) && !event.toolName.startsWith("mission_")) return { block: true, reason: `mission guard: ${event.toolName} is not a tool of a Pi doer` };
    const m = ctx.model, on = m ? m.provider + "/" + m.id : "", now = pi.getThinkingLevel();
    return models.includes(on) && now === LEVEL ? undefined : { block: true, reason: `mission guard: only ${models.join(" or ")} at ${LEVEL}, not ${on} at ${now}` };
  });
  // what a provider says of a failed call can hold the key: it never comes into the chat, the session file or Paseo's log
  pi.on("message_end", (event: any) => {
    const m = event.message, said: unknown = m?.errorMessage, now = typeof said === "string" ? clean(said, secret) : said;
    return now === said ? undefined : { message: { ...m, errorMessage: now } };
  });
  // Paseo's own tools could start agents and terminals outside the box: they are not even shown
  const mine = (): void => { pi.setActiveTools(pi.getAllTools().map((t: { name: string }) => t.name).filter((n: string) => TOOLS.has(n) || n.startsWith("mission_"))); };
  pi.on("session_start", mine);
  pi.on("before_agent_start", mine);
  pi.on("user_bash", () => stop("no command outside the tools"));
}
