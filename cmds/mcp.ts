// mission mcp: the mission tools as an MCP server on stdio (the human's pick, docs/research/embed.md: the way Paseo brings
// its own tools to a session, and stdio, so it reaches every harness, the ACP ones too). JSON-RPC 2.0, one message a
// line (the MCP stdio transport). Each tool runs this same program once with the words the command line takes, so a
// tool gives the output the command gives; the caller's environment (PASEO_AGENT_ID) says who asks, as for the command.
import { spawn, spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";

import pkg from "../package.json" with { type: "json" };

/** The versions of the protocol this server speaks, the newest first; a client that asks another gets the newest. */
export const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
/** A tool's run ends here at the latest (MISSION_MCP_CALL_MS sets it): a check that leaves a process behind (bun run dev
 *  &) holds the command until that process ends, as the bash CLI's command substitution does. */
export const CALL_MS = 600_000;

/** What the server says it is for; a client may put it in the agent's prompt. */
export const INSTRUCTIONS = "The mission tools: the road, the ledger and the claims of a mission (<project>/<slug>). Start with road. "
  + "Claim a file before you change it. Keep the ledger current: open a stream with a check, log its state, close it with the sha. "
  + "A fact you learn goes on its leg with note. Talk to another lead with send. The lead rules of a mission: rules.";

type Prop = { type: "string" | "boolean" | "array"; description: string; enum?: string[]; items?: { type: "string" } };
interface Tool { name: string; description: string; props: Record<string, Prop>; required: string[]; writes: boolean; argv: (a: Record<string, unknown>) => string[]; check?: (a: Record<string, unknown>) => string }

const mission: Prop = { type: "string", description: "the mission, <project>/<slug>" };
const s = (description: string): Prop => ({ type: "string", description });
const strs = (description: string): Prop => ({ type: "array", items: { type: "string" }, description });
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(str) : []);
/** a flag when its value is given and not empty */
const opt = (flag: string, v: unknown): string[] => (str(v) === "" ? [] : [flag, str(v)]);
/** a flag when it is given at all: "" clears (leg --under "", --waits "") */
const given = (a: Record<string, unknown>, k: string, flag: string, v: string): string[] => (k in a ? [flag, v] : []);

export const TOOLS: Tool[] = [
  { name: "road", description: "The road of a mission: its legs, done, now, next, ask or cut. Every report to the human starts with it.",
    props: { mission, all: { type: "boolean", description: "every done leg too" } }, required: ["mission"], writes: false,
    argv: (a) => ["road", str(a.mission), ...(a.all === true ? ["--all"] : [])] },
  { name: "leg", description: "Set a leg of the road: done (with the sha), now, next, ask (waits on the human: your pick, one reason, by when) or cut.",
    props: { mission, leg: s("the leg's name"), state: { type: "string", description: "the new state", enum: ["done", "now", "next", "ask", "cut"] },
      what: s("what the leg is, short; with the sha when done; empty keeps the leg's text"), after: s("put a new leg after this leg"),
      under: s("a step of this leg; empty takes it out"), waits: strs("legs that must be done first; empty clears") },
    required: ["mission", "leg", "state"], writes: true,
    argv: (a) => ["leg", str(a.mission), str(a.leg), str(a.state), str(a.what), ...given(a, "after", "--after", str(a.after)), ...given(a, "under", "--under", str(a.under)), ...given(a, "waits", "--waits", list(a.waits).join(","))] },
  { name: "open", description: "Open a stream in the ledger: a task, a slice, a ship or a design round, with a check: a shell command that fails now and passes when the work is done (best: one that runs the tests or the app). A stream named <leg>.x or ask-<leg> goes on that leg.",
    props: { mission, stream: s("the stream's name"), text: s("what the work is"), check: s("the shell command that proves it done"),
      leg: s("the leg it is on"), baseline_ok: s("why a check that passes already is fine (a state you only track)") },
    required: ["mission", "stream", "text"], writes: true,
    argv: (a) => ["open", str(a.mission), str(a.stream), str(a.text), ...opt("--check", a.check), ...opt("--leg", a.leg), ...opt("--baseline-ok", a.baseline_ok)] },
  { name: "log", description: "Log the state of a stream and its next step (job started, ship queued, waiting on the human). The stream \"-\" is a note of the mission.",
    props: { mission, stream: s("the stream, or - for a note"), text: s("\"<state> next: <step>\"") }, required: ["mission", "stream", "text"], writes: true,
    argv: (a) => ["log", str(a.mission), str(a.stream), str(a.text)] },
  { name: "close", description: "Close a stream, with the reason and the sha or task id. Its check runs again.",
    props: { mission, stream: s("the stream"), text: s("the reason, with the sha or task id") }, required: ["mission", "stream", "text"], writes: true,
    argv: (a) => ["close", str(a.mission), str(a.stream), str(a.text)] },
  { name: "note", description: "Put a fact on a leg, \"<kind>: <fact>\", at most 1000 signs. Kinds: human, decided, dead end, found, how, evidence. No secrets, hosts or emails.",
    props: { mission, leg: s("the leg"), text: s("\"<kind>: <fact>\"") }, required: ["mission", "leg", "text"], writes: true,
    argv: (a) => ["note", str(a.mission), str(a.leg), str(a.text)] },
  { name: "claim", description: "Claim files or folders for a mission before you change them. In a shared checkout a live lead of another mission that claims one refuses it, with whom to ask; in a worktree a claim is a notice, with whom to agree.",
    props: { mission, paths: strs("files or folders") }, required: ["mission", "paths"], writes: true,
    argv: (a) => ["claim", str(a.mission), ...list(a.paths)] },
  { name: "free", description: "Free the claims of a mission when its work there is shipped: these files or folders, or all of them.",
    props: { mission, paths: strs("files or folders"), all: { type: "boolean", description: "every claim of the mission" } }, required: ["mission"], writes: true,
    // a word the command reads as its flag would free them all
    check: (a) => (a.all === true && list(a.paths).length > 0 ? "give paths or all, not both" : list(a.paths).some((p) => p.startsWith("--")) ? "a path does not start with --" : ""),
    argv: (a) => ["free", str(a.mission), ...(a.all === true ? ["--all"] : list(a.paths))] },
  { name: "who", description: "Who claims a file or folder, and if that lead is live; with no paths, all claims.",
    props: { paths: strs("files or folders, or @paseo-<id>") }, required: [], writes: false,
    argv: (a) => ["who", ...list(a.paths)] },
  { name: "rules", description: "The lead rules of a mission: how a lead plans, claims, keeps the ledger, asks the human and reports. Read them when you take a mission.",
    props: { mission }, required: ["mission"], writes: false,
    argv: (a) => ["rules", str(a.mission)] },
  { name: "send", description: "Send a message to the lead of another mission (the only way to talk to another lead; never an agent id from a file). It returns at once: the message is queued until that lead's turn ends, and its answer comes later as a message. "
      + "From a reporter: without ask the message goes as the human's word; send only what the human said or agreed, else set ask.",
    props: { mission: s("the mission whose lead gets it, <project>/<slug>"), text: s("the message"), ask: { type: "boolean", description: "a reporter's own question, not the human's word" } },
    required: ["mission", "text"], writes: true,
    // the command reads this word as its flag
    check: (a) => (str(a.text) === "--ask" ? "the text cannot be --ask" : ""),
    argv: (a) => ["send", str(a.mission), str(a.text), ...(a.ask === true ? ["--ask"] : [])] },
];

export const toolList = () => TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: { type: "object", properties: t.props, required: t.required } }));

/** What is wrong with these arguments for this tool, or "" */
const wrong = (t: Tool, a: Record<string, unknown>): string => {
  for (const [k, v] of Object.entries(a)) {
    const p = Object.hasOwn(t.props, k) ? t.props[k] : undefined;
    if (!p) return `no argument ${k}`;
    const ok = p.type === "array" ? Array.isArray(v) && v.every((x) => typeof x === "string") : typeof v === p.type;
    if (!ok) return `${k} must be ${p.type === "array" ? "a list of strings" : `a ${p.type}`}`;
    if (p.enum && (typeof v !== "string" || !p.enum.includes(v))) return `${k}: one of ${p.enum.join(", ")}`;
  }
  const miss = t.required.filter((k) => { const v = a[k]; return v === undefined || v === "" || (Array.isArray(v) && v.length === 0); });
  return miss.length > 0 ? `missing: ${miss.join(", ")}` : t.check?.(a) ?? "";
};

export interface Ran { code: number | null; out: string; err: string }
/** Runs this program with these words; the signal ends it. */
export type Run = (argv: string[], signal?: AbortSignal) => Promise<Ran>;

type Id = string | number | null;
export type Msg = { jsonrpc?: string; id?: Id; method?: string; params?: Record<string, unknown>; result?: unknown; error?: unknown };
const reply = (id: Id | undefined, result: unknown) => ({ jsonrpc: "2.0", id: id ?? null, result });
const error = (id: Id | undefined, code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
const said = (text: string, isError: boolean) => ({ content: [{ type: "text", text }], isError });
const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

/** One request in (it has an id), its answer out. env is this server's: who asks. */
export async function handle(m: Msg, run: Run, env: Record<string, string | undefined>, signal?: AbortSignal): Promise<object> {
  switch (m.method) {
    case "initialize": {
      const asked = str(m.params?.protocolVersion);
      return reply(m.id, { protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0], capabilities: { tools: {} }, serverInfo: { name: "mission", version: pkg.version }, instructions: INSTRUCTIONS });
    }
    case "ping": return reply(m.id, {});
    case "tools/list": return reply(m.id, { tools: toolList() });
    case "tools/call": {
      const t = TOOLS.find((x) => x.name === m.params?.name);
      if (!t) return error(m.id, -32602, `no tool ${String(m.params?.name)}`);
      const raw = m.params?.arguments ?? {};
      if (!isRecord(raw)) return error(m.id, -32602, "arguments must be an object");
      const a = raw, w = wrong(t, a);
      if (w !== "") return reply(m.id, said(w, true));
      // the command takes a caller with no agent id for the human: here the caller is always an agent, so a tool that
      // writes needs the harness to pass who it is (Claude Code passes its environment; others take an env list)
      if (t.writes && !env.PASEO_AGENT_ID) return reply(m.id, said("mission mcp: no PASEO_AGENT_ID in this server's environment, so it cannot tell whose mission this is. The harness must pass it to the MCP server (its env). Read with road and who.", true));
      const r = await run(t.argv(a), signal);
      const text = [r.out.replace(/\n+$/, ""), r.err.replace(/\n+$/, "")].filter((x) => x !== "").join("\n");
      return reply(m.id, said(text === "" ? `exit ${r.code}` : text, r.code !== 0));
    }
    case undefined:
    default: return error(m.id, -32601, `no method ${String(m.method)}`);
  }
}

/** This program, as it was started: the compiled bin, or bun with the script. */
const self = (): string[] => {
  const a1 = process.argv[1] ?? "";
  return a1 !== "" && !a1.startsWith("/$bunfs/") && /\.[cm]?[jt]s$/.test(a1) ? [process.execPath, a1] : [process.execPath];
};
/** The processes of a session: a check runs under timeout, which makes a process group of its own, but it stays in the
 *  session of the run. /proc on Linux; ps elsewhere. */
const inSession = (sid: number): number[] => {
  try {
    return readdirSync("/proc").filter((d) => /^\d+$/.test(d)).flatMap((d) => {
      try { const st = readFileSync(`/proc/${d}/stat`, "utf8"); return Number(st.slice(st.lastIndexOf(")") + 2).split(" ")[3]) === sid ? [Number(d)] : []; } catch { return []; }
    });
  } catch {
    const r = spawnSync("ps", ["-A", "-o", "pid=,sess="], { encoding: "utf8" });
    return (r.stdout ?? "").split("\n").map((l) => l.trim().split(/\s+/).map(Number)).flatMap(([p, s]) => (s === sid && p !== undefined ? [p] : []));
  }
};
/** Signal a session. Once its leader has exited (gone: true), its pid may be another process's: only the members then,
 *  whose being there keeps the number taken. The group too, for a ps that does not give the session. */
const killSession = (sid: number, sig: NodeJS.Signals, gone: boolean): void => {
  for (const p of new Set([...(gone ? [] : [sid]), ...inSession(sid)])) { try { process.kill(p, sig); } catch { /* gone */ } }
  if (!gone) { try { process.kill(-sid, sig); } catch { /* none */ } }
};

/** The run in a session of its own (detached), so its end takes the checks it started too: when the time is up, when
 *  the client cancels, and when it exits and a check left a process behind (bun run dev &), which would hold its output
 *  open, and with it the calls after it. */
export const runSelf = (ms = CALL_MS): Run => (argv, signal) => new Promise((done) => {
  const [cmd = "", ...pre] = self();
  const p = spawn(cmd, [...pre, ...argv], { env: { ...process.env, MISSION_VIA: "mcp" }, stdio: ["ignore", "pipe", "pipe"], detached: true }), o: Buffer[] = [], e: Buffer[] = [];
  let why = "", code: number | null = null, over = false, exited = false;
  const timers: ReturnType<typeof setTimeout>[] = [];
  const finish = () => {
    if (over) return;
    over = true;
    for (const t of timers) clearTimeout(t);
    p.stdout.destroy(); p.stderr.destroy();
    if (p.pid !== undefined) killSession(p.pid, "SIGKILL", exited);
    done({ code: why === "" ? code : 1, out: Buffer.concat(o).toString("utf8"), err: [Buffer.concat(e).toString("utf8").replace(/\n+$/, ""), why].filter((x) => x !== "").join("\n") });
  };
  const end = (w: string) => {
    // a command that is done stays done: what it left goes in finish
    if (why !== "" || over || exited || p.pid === undefined) return;
    why = w;
    killSession(p.pid, "SIGTERM", false);
    timers.push(setTimeout(finish, 2000));
  };
  timers.push(setTimeout(() => end(`mission mcp: ended after ${Math.round(ms / 1000)}s`), ms));
  signal?.addEventListener("abort", () => end("mission mcp: cancelled"));
  p.stdout.on("data", (b: Buffer) => o.push(b));
  p.stderr.on("data", (b: Buffer) => e.push(b));
  p.on("error", (err) => { why = why || err.message; finish(); });
  // a second for the last of its output, then what it left behind goes
  p.on("exit", (c) => { code = c; exited = true; timers.push(setTimeout(finish, 1000)); });
  p.on("close", () => finish());
});

const isId = (v: unknown): v is string | number => typeof v === "string" || (typeof v === "number" && Number.isInteger(v));

/** Serve on these streams until the input ends. The tool calls run one at a time, in the order they came; the rest
 *  (initialize, ping, tools/list) are answered at once. A cancelled call gets no answer, as the spec says. A batch
 *  (2025-03-26) gets one array back. A signal to the server ends the running call first: no orphan writes the ledger. */
export interface Serve {
  input?: AsyncIterable<Buffer | string>;
  /** where the answers go; process.stdout when not given */
  write?: (s: string) => void;
  run?: Run;
  env?: Record<string, string | undefined>;
  /** the server is the process: a signal ends the running call, then the process (only the real entry sets it) */
  signals?: boolean;
}
export async function serveMcp(o: Serve = {}): Promise<number> {
  const input = o.input ?? process.stdin, write = o.write, env = o.env ?? process.env;
  const run = o.run ?? runSelf(Number(process.env.MISSION_MCP_CALL_MS) || CALL_MS);
  let last: Promise<void> = Promise.resolve();
  const out = write ?? ((s: string) => { last = new Promise<void>((done) => process.stdout.write(s, () => done())); });
  const send = (v: unknown) => { out(`${JSON.stringify(v)}\n`); };
  let chain: Promise<void> = Promise.resolve();
  const pending = new Set<string | number>(), cancelled = new Set<string | number>();
  let now: { id: string | number; stop: AbortController } | null = null, quitting = false;
  /** one message: its answer, or null (a notification, a cancelled call, an answer from the client) */
  const answer = (m: unknown): Promise<object | null> => {
    if (!isRecord(m)) return Promise.resolve(error(null, -32600, "invalid request"));
    const x = m;
    if (typeof x.method !== "string") return Promise.resolve("result" in x || "error" in x ? null : error(isId(x.id) ? x.id : null, -32600, "invalid request"));
    if (x.id === undefined) {
      // a notification: nothing runs, nothing is answered; a cancel ends its call
      if (x.method === "notifications/cancelled") {
        const rid = isRecord(x.params) ? x.params.requestId : undefined;
        if (isId(rid) && pending.has(rid)) { cancelled.add(rid); if (now !== null && now.id === rid) now.stop.abort(); }
      }
      return Promise.resolve(null);
    }
    const id = x.id;
    if (!isId(id) || x.jsonrpc !== "2.0") return Promise.resolve(error(null, -32600, "invalid request"));
    const msg: Msg = { jsonrpc: "2.0", id, method: x.method, params: isRecord(x.params) ? x.params : undefined };
    if (msg.method !== "tools/call") return handle(msg, run, env);
    // an id that is still pending would share its cancel with the other call
    if (pending.has(id)) return Promise.resolve(error(id, -32600, `id ${JSON.stringify(id)} is pending already`));
    pending.add(id);
    const res = chain.then(async (): Promise<object | null> => {
      if (cancelled.has(id) || quitting) return null;
      const stop = new AbortController();
      now = { id, stop };
      const a = await handle(msg, run, env, stop.signal).catch((err) => error(id, -32603, String(err)));
      now = null;
      return cancelled.has(id) ? null : a;
    }).finally(() => { pending.delete(id); cancelled.delete(id); });
    chain = res.then(() => {}, () => {});
    return res;
  };
  const one = (line: string) => {
    if (line.trim() === "") return;
    let m: unknown;
    try { m = JSON.parse(line); } catch { send(error(null, -32700, "parse error")); return; }
    if (!Array.isArray(m)) { void answer(m).then((a) => { if (a !== null) send(a); }); return; }
    if (m.length === 0) { send(error(null, -32600, "an empty batch")); return; }
    void Promise.all(m.map(answer)).then((all) => { const got = all.filter((a) => a !== null); if (got.length > 0) send(got); });
  };
  const sigs: [NodeJS.Signals, number][] = [["SIGTERM", 15], ["SIGINT", 2], ["SIGHUP", 1]];
  const ons = sigs.map(([s, n]) => [s, () => {
    quitting = true;
    if (now !== null) now.stop.abort();
    void chain.then(() => last).then(() => process.exit(128 + n));
  }] as const);
  if (o.signals) for (const [s, f] of ons) process.on(s, f);
  try {
    const dec = new StringDecoder("utf8");
    let buf = "";
    for await (const chunk of input) {
      buf += typeof chunk === "string" ? chunk : dec.write(chunk);
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) { one(buf.slice(0, i).replace(/\r$/, "")); buf = buf.slice(i + 1); }
    }
    one((buf + dec.end()).replace(/\r$/, ""));
    await chain;
    // the answers that are not tool calls are out after a turn of the loop
    await new Promise((done) => setTimeout(done, 0));
    // the answers out before the process ends: the callback of the last write comes when it is out
    await last;
  } finally { for (const [s, f] of ons) process.off(s, f); }
  return 0;
}
