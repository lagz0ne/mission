// Mission's guard of a Pi doer: the one extension its Pi loads (docs/handoff/mediator-2.md has the entry for Paseo's config). Pi has no
// limits of its own: here bash, read, edit and write run in a box (server/doer-box.ts), what must go outside asks the lead, only the
// models of the config start, at the one level, only for a doer that Mission started, and only this file has the keys. Without it Pi has no key
// and no model to ask.
import { constants, copyFileSync, existsSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createBashTool, createEditTool, createReadTool, createWriteTool, type Tool } from "@earendil-works/pi-coding-agent";
import { GUARDED } from "../shared/provider-mode.ts";
import { loadConfig } from "./core/config.ts";
import { boxAt, boxLine, boxTmp, BWRAP_ENV, endTmp } from "./doer-box.ts";
import { layerOf, layersIn, type Ran, ranIn } from "./doer-git.ts";
import { doerOf, missionTools } from "./pi-mission.ts";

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

/** Why a command must go outside; "" for none. Seen in 4 of 32 runs: the model fills the word in with "none" or "null" when it means nothing. */
const reason = (said: unknown): string => { const s = String(said ?? "").trim(); return /^(none|null|no|n\/a|false|-|undefined)$/i.test(s) ? "" : s; };
const arg = (argv: readonly string[], n: string): string => { const i = argv.indexOf(n); return i < 0 ? "" : argv[i + 1] ?? ""; };
/** "mission" of the release this file is in. */
const PROGRAM = join(dirname(fileURLToPath(import.meta.url)), "../dist/mission");

export default function guard(pi: any, argv: readonly string[] = process.argv, env: NodeJS.ProcessEnv = process.env, at = process.cwd(), program = PROGRAM): void {
  const stop = (why: string): never => { throw new Error("mission guard: " + why); };
  const home = env.HOME || homedir(), keysFile = env.MISSION_PI_KEYS || stop("MISSION_PI_KEYS does not name the file of the keys");
  const key = (p: string): string => { const k: unknown = keys[p]?.key; return typeof k === "string" ? k : ""; };
  let keys: Record<string, { key?: unknown } | undefined> = {};
  if (existsSync(keysFile)) try { keys = JSON.parse(readFileSync(keysFile, "utf8")) ?? {}; } catch { stop("the file of the keys does not read"); }
  // the models and the box are the config's word, so Mission and this guard go by the same one
  const cfg = loadConfig(env), words = cfg.doerOnly?.pi ?? stop('the config has no "doerOnly" for pi');
  const models = words.models.filter((m) => ROUTES[m.slice(0, m.indexOf("/"))]?.models.some((x: { id: string }) => x.id === m.slice(m.indexOf("/") + 1)));
  const routes = Object.keys(ROUTES).filter((p) => key(p) !== "" && models.some((m) => m.startsWith(p + "/")));

  // an agent of Paseo's own, such as for a title or the name of a branch: it asks no model here, and Paseo goes on to its next provider
  if (argv.includes("--no-session")) stop("no doer");
  // Paseo names the model and the level on the command line: another one does not start. With no model it only asks for the list
  const model = arg(argv, "--model"), level = arg(argv, "--thinking"), list = model === "" && !argv.includes("--session");
  const quiet = (): void => {
    for (const p of routes) pi.registerProvider(p, { ...ROUTES[p], apiKey: "none" });
    pi.on("tool_call", () => ({ block: true, reason: "mission guard: no doer" }));
    pi.on("input", () => ({ action: "handled" }));
  };
  if (list) return quiet();
  if ((model !== "" && !models.includes(model)) || (level !== "" && level !== LEVEL)) stop(`only ${models.join(" or ") || "a model the config names"} at ${LEVEL}, not ${model} at ${level}`);
  const doer = (() => { try { return doerOf(cfg.ledgerDir, env.PASEO_AGENT_ID ?? "", "pi"); } catch (e) { return stop(e instanceof Error ? e.message : String(e)); } })();
  // its place is given back: its chat can be read, and it does no more
  if (!doer.works()) return quiet();
  pi.on("input", () => (doer.works() ? undefined : { action: "handled" }));
  const cwd = realpathSync(at), tmp = boxTmp(), layers = layersIn({ ...env, HOME: home });
  const { box, layer } = (() => { try { const box = boxAt(cwd, words, tmp, [keysFile, layers], home), layer = layerOf(box.at, layers, box.args); return { box, layer }; } catch (e) { endTmp(tmp); throw e; } })();
  const top = box.at.top, mission = missionTools(program, env, "pi", cfg.ledgerDir);
  // Pi says this once for each session it ends, also when it goes on with another: that one loads this file anew. A tool that still runs has its folder until it ends
  let busy = 0, over = false;
  const end = (): void => { if (!over || busy > 0) return; endTmp(tmp); };
  const during = async <T>(f: () => Promise<T>): Promise<T> => { busy++; try { return await f(); } finally { busy--; end(); } };
  pi.on("session_shutdown", () => { over = true; mission.end(); end(); });
  // The commands go one after the other, as only one box at a time may have the layer of git. A session that was cut left a step to do
  let told = "", last: Promise<unknown> = layer.open() ? during(() => layer.hold(async () => { if (layer.open()) told = await layer.after(); })).catch(() => { /* the next command does it */ }) : Promise.resolve();
  const lives = (): void => { if (over) throw new Error("mission guard: the session ended, so this command did not run"); };
  const inRow = <T>(f: () => Promise<T>): Promise<T> => { const r = during(() => last.then(() => { lives(); return layer.hold(() => { lives(); return f(); }); })); last = r.catch(() => { /* it said so itself */ }); return r; };
  // Pi keeps the whole of a long output in a file and names it to the model: it is moved to where the box has its /tmp, and named as the box sees it.
  // TMPDIR stays as it was: Pi's loader keeps the code of this file, compiled, in that folder, and takes it from there again
  const moved = (out: any): any => {
    const at: unknown = out?.details?.fullOutputPath, name = typeof at === "string" ? "/tmp/" + basename(at) : "";
    if (typeof at !== "string") return out;
    try { copyFileSync(at, join(dirname(tmp), name), constants.COPYFILE_EXCL); rmSync(at); } catch { return out; }
    return JSON.parse(JSON.stringify(out).replaceAll(JSON.stringify(at).slice(1, -1), () => name));
  };
  // "$" and a first "!" have a meaning for Pi in this word
  for (const p of routes) pi.registerProvider(p, { ...ROUTES[p], apiKey: key(p).replaceAll("$", () => "$$").replace(/^!/, () => "$!") });
  const secret = Object.keys(keys).map(key);

  // the box has a /tmp of its own: a file there is no write outside
  const inside = (p: string): boolean => { const a = isAbsolute(p) ? resolve(p) : resolve(cwd, p); return a === top || a.startsWith(top + sep) || (a.startsWith("/tmp" + sep) && !a.startsWith(home + sep)); };
  const ask = async (ctx: any, what: string, text: string): Promise<void> => {
    if (!ctx?.hasUI) stop("no one to ask");
    if (!await ctx.ui.confirm(what, text)) throw new Error(NO);
  };
  // the file tools see the repository's git folder as it is, and wait for no command
  const run = (cmd: readonly string[], input?: string): Promise<Ran> => ranIn(BWRAP_ENV, ["bwrap", ...box.args("read"), "--", ...cmd], input);
  const need = (r: { code: number | null; err: string }, p: string): void => {
    if (r.code === 0) return;
    throw Object.assign(new Error((r.code === 44 ? "ENOENT: no such file in the box: " : "the box does not allow it: ") + p + (r.err ? " (" + r.err.trim().slice(0, 200) + ")" : "")), r.code === 44 ? { code: "ENOENT" } : {});
  };
  const operations = {
    readFile: async (p: string) => { const r = await run(["cat", "--", p]); need(r, p); return r.out; },
    access: async (p: string) => { need(await run(["sh", "-c", 'test -e "$1" || exit 44; test -r "$1"', "sh", p]), p); },
    writeFile: async (p: string, s: string) => { need(await run(["sh", "-c", 'cat > "$1"', "sh", p], s), p); },
    mkdir: async (p: string) => { need(await run(["mkdir", "-p", "--", p]), p); },
  };
  const reads = createReadTool(cwd, { operations });
  pi.registerTool({ ...reads, execute: (id: string, x: any, signal: any, up: any, ctx: any) => during(() => reads.execute(id, x, signal, up, ctx)) });
  const files: [Tool, Tool][] = [[createEditTool(cwd, { operations }), createEditTool(cwd)], [createWriteTool(cwd, { operations }), createWriteTool(cwd)]];
  for (const [boxed, free] of files) pi.registerTool({ ...boxed, execute: async (id: string, x: any, signal: any, up: any, ctx: any) => {
    if (inside(String(x.path))) return during(() => boxed.execute(id, x, signal, up, ctx));
    await ask(ctx, "A write outside the worktree", String(x.path));
    return free.execute(id, x, signal, up, ctx);
  } });
  const free = createBashTool(cwd), shut = createBashTool(cwd, { exposeSessionEnvironment: false, spawnHook: (c) => ({ command: boxLine(box.args(layer.args()), c.command, layer.lock), cwd: c.cwd, env: BWRAP_ENV }) });
  const parameters = structuredClone(free.parameters);
  parameters.properties.outside = { type: "string", description: "Why this command must run outside the box. The lead is asked first. Leave it out when the box is enough." };
  pi.registerTool({ ...free, parameters, description: free.description + " Commands run in a box: the worktree can be written, there is no network and no login. Of what git changes there, only the commits on your branch go outside. At each command the other branches, the tags and the config are again as they are outside; your stash stays. For a push, an install or a write elsewhere give outside: <why>; your lead is asked.",
    execute: async (id: string, x: any, signal: any, up: any, ctx: any) => {
      const { outside, ...rest } = x, why = reason(outside);
      if (why === "" && !/\bgit\b[^|;&\n]*\bpush\b/.test(String(x.command))) return inRow(async () => {
        told = [told, await layer.before()].filter((s) => s !== "").join("\n");
        let out: any, failed: unknown;
        try { lives(); out = moved(await shut.execute(id, rest, signal, up, ctx)); } catch (e) { failed = e ?? new Error("it failed"); }
        const say = [told, await layer.after()].filter((s) => s !== "").join("\n");
        told = "";
        if (failed !== undefined) { if (say !== "" && failed instanceof Error) failed.message += "\n\n" + say; throw failed; }
        return say === "" ? out : { ...out, content: [...(out?.content ?? []), { type: "text", text: say }] };
      });
      await ask(ctx, "Run this outside the box?" + (why === "" ? "" : " Why: " + why), String(x.command));
      return inRow(async () => moved(await free.execute(id, rest, signal, up, ctx)));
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
  let brought = false;
  const mine = (): void => {
    // the plugin of Mission brings its own when the doer's Paseo has it on
    if (!brought && !pi.getAllTools().some((t: { name: string }) => t.name.startsWith("mission_"))) { brought = true; for (const t of mission.tools) pi.registerTool({ ...t, execute: (id: string, x: unknown, signal?: AbortSignal) => during(() => t.execute(id, x, signal)) }); }
    pi.setActiveTools(pi.getAllTools().map((t: { name: string }) => t.name).filter((n: string) => TOOLS.has(n) || n.startsWith("mission_")));
  };
  pi.on("session_start", mine);
  pi.on("before_agent_start", mine);
  pi.on("user_bash", () => stop("no command outside the tools"));
}
