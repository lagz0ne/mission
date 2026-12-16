// mission mcp: the mission tools as an MCP server on stdio (the human's pick, docs/research/embed.md: the way Paseo brings
// its own tools to a session, and stdio, so it reaches every harness, the ACP ones too). JSON-RPC 2.0, one message a
// line (the MCP stdio transport). Each tool runs this same program once with the words the command line takes, so a
// tool gives the output the command gives; the caller's environment (PASEO_AGENT_ID) says who asks, as for the command.
// Its operations run in a scope of their own (cmds/mission.ts), made before the app's: it needs no app.
import { spawn, spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";

import { capsule, type Operation, operation, resource } from "@tinkered/core";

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
/** A tool: its name, what it does and its arguments, as MCP lists them; writes: it changes a mission. Its words for the
 *  command line are in mcp.argv, its own checks in mcp.wrong. */
interface Tool { name: string; description: string; props: Record<string, Prop>; required: string[]; writes: boolean }

const mission: Prop = { type: "string", description: "the mission, <project>/<slug>" };

export const TOOLS: Tool[] = [
  { name: "road", description: "The road of a mission: its legs, done, now, next, ask or cut. Every report to the human starts with it.",
    props: { mission, all: { type: "boolean", description: "every done leg too" } }, required: ["mission"], writes: false },
  { name: "leg", description: "Set a leg of the road: done (with the sha), now, next, ask (waits on the human: your pick, one reason, by when) or cut.",
    props: { mission, leg: { type: "string", description: "the leg's name" }, state: { type: "string", description: "the new state", enum: ["done", "now", "next", "ask", "cut"] },
      what: { type: "string", description: "what the leg is, short; with the sha when done; empty keeps the leg's text" }, after: { type: "string", description: "put a new leg after this leg" },
      under: { type: "string", description: "a step of this leg; empty takes it out" }, waits: { type: "array", items: { type: "string" }, description: "legs that must be done first; empty clears" } },
    required: ["mission", "leg", "state"], writes: true },
  { name: "open", description: "Open a stream in the ledger: a task, a slice, a ship or a design round, with a check: a shell command that fails now and passes when the work is done (best: one that runs the tests or the app). A stream named <leg>.x or ask-<leg> goes on that leg.",
    props: { mission, stream: { type: "string", description: "the stream's name" }, text: { type: "string", description: "what the work is" }, check: { type: "string", description: "the shell command that proves it done" },
      leg: { type: "string", description: "the leg it is on" }, baseline_ok: { type: "string", description: "why a check that passes already is fine (a state you only track)" } },
    required: ["mission", "stream", "text"], writes: true },
  { name: "log", description: "Log the state of a stream and its next step (job started, ship queued, waiting on the human). The stream \"-\" is a note of the mission.",
    props: { mission, stream: { type: "string", description: "the stream, or - for a note" }, text: { type: "string", description: "\"<state> next: <step>\"" } }, required: ["mission", "stream", "text"], writes: true },
  { name: "close", description: "Close a stream, with the reason and the sha or task id. Its check runs again.",
    props: { mission, stream: { type: "string", description: "the stream" }, text: { type: "string", description: "the reason, with the sha or task id" } }, required: ["mission", "stream", "text"], writes: true },
  { name: "note", description: "Put a fact on a leg, \"<kind>: <fact>\", at most 1000 signs. Kinds: human, decided, dead end, found, how, evidence. No secrets, hosts or emails.",
    props: { mission, leg: { type: "string", description: "the leg" }, text: { type: "string", description: "\"<kind>: <fact>\"" } }, required: ["mission", "leg", "text"], writes: true },
  { name: "claim", description: "Claim files or folders for a mission before you change them. In a shared checkout a live lead of another mission that claims one refuses it, with whom to ask; in a worktree a claim is optional: a notice of what you plan to change, with no need to ask anyone.",
    props: { mission, paths: { type: "array", items: { type: "string" }, description: "files or folders" } }, required: ["mission", "paths"], writes: true },
  { name: "free", description: "Free the claims of a mission when its work there is shipped: these files or folders, or all of them.",
    props: { mission, paths: { type: "array", items: { type: "string" }, description: "files or folders" }, all: { type: "boolean", description: "every claim of the mission" } }, required: ["mission"], writes: true },
  { name: "who", description: "Who claims a file or folder, and if that lead is live; with no paths, all claims.",
    props: { paths: { type: "array", items: { type: "string" }, description: "files or folders, or @paseo-<id>" } }, required: [], writes: false },
  { name: "rules", description: "The lead rules of a mission: how a lead plans, claims, keeps the ledger, asks the human and reports. Read them when you take a mission.",
    props: { mission }, required: ["mission"], writes: false },
  { name: "send", description: "Send a message to the lead of another mission (the only way to talk to another lead; never an agent id from a file). It returns at once: the message is queued until that lead's turn ends, and its answer comes later as a message. "
      + "From a reporter: without ask the message goes as the human's word; send only what the human said or agreed, else set ask.",
    props: { mission: { type: "string", description: "the mission whose lead gets it, <project>/<slug>" }, text: { type: "string", description: "the message" }, ask: { type: "boolean", description: "a reporter's own question, not the human's word" } },
    required: ["mission", "text"], writes: true },
  { name: "term", description: "Ask the human to type in a terminal: it opens one in your workspace that runs the command (sudo, a sign-in, a yes), tells the human, waits, and gives the screen and the exit code. You never see the keys the human types (a password stays theirs). 124: the human did not come in time.",
    props: { command: { type: "array", items: { type: "string" }, description: "the command and its arguments, such as [\"sudo\", \"dnf\", \"install\", \"-y\", \"jq\"]" }, name: { type: "string", description: "a title for the terminal, what the human sees" }, wait: { type: "string", description: "minutes to wait for the human, at most 9 (the call ends at 10); 9 when left out" } },
    required: ["command"], writes: true },
  { name: "terms", description: "The terminals your mission may use: the ones it opened with term and the ones the human handed to it (a lead types into a terminal of the human only after the human hands it over). read: what one shows. keys: type into one (enter: and Enter). Use this, not Paseo's terminal tools, for a terminal of the human.",
    props: { read: { type: "string", description: "a terminal id: print what it shows" }, keys: { type: "string", description: "a terminal id: type text into it" }, text: { type: "string", description: "the text to type, with keys" }, enter: { type: "boolean", description: "press Enter after the text" } },
    required: [], writes: true },
];

/** The tools as tools/list gives them. A loop, not TOOLS.map: a function at the top of a cmds file is a plain function
 *  to tinker check. */
const listed: { name: string; description: string; inputSchema: { type: "object"; properties: Tool["props"]; required: string[] } }[] = [];
for (const t of TOOLS) listed.push({ name: t.name, description: t.description, inputSchema: { type: "object", properties: t.props, required: t.required } });
export const toolList: readonly (typeof listed)[number][] = listed;

export interface Ran { code: number | null; out: string; err: string }
/** Runs this program with these words; the signal ends it. env: who asks, over this process's own (the HTTP server of
 *  remote leads gives each call the lead its token names, server/lead-mcp.ts); stdio gives its own environment. */
export type Run = (argv: string[], signal?: AbortSignal, env?: Record<string, string | undefined>) => Promise<Ran>;

type Id = string | number | null;
export type Msg = { jsonrpc?: string; id?: Id; method?: string; params?: Record<string, unknown>; result?: unknown; error?: unknown };

/** The helpers of the server: pure functions, no state, no input or output (a library, as src/mission/text.ts). */
const words = resource({
  label: "mcp.words",
  factory: () => ({
    str: (v: unknown): string => (typeof v === "string" ? v : ""),
    list: (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => (typeof x === "string" ? x : "")) : []),
    /** a flag when its value is given and not empty */
    opt: (flag: string, v: unknown): string[] => (typeof v === "string" && v !== "" ? [flag, v] : []),
    /** a flag when it is given at all: "" clears (leg --under "", --waits "") */
    given: (a: Record<string, unknown>, k: string, flag: string, v: string): string[] => (k in a ? [flag, v] : []),
    reply: (id: Id | undefined, result: unknown) => ({ jsonrpc: "2.0", id: id ?? null, result }),
    error: (id: Id | undefined, code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } }),
    said: (text: string, isError: boolean) => ({ content: [{ type: "text", text }], isError }),
    isRecord: (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v),
    isId: (v: unknown): v is string | number => typeof v === "string" || (typeof v === "number" && Number.isInteger(v)),
  }),
});

/** The words of the command line for a tool's arguments. */
const argv = operation({
  label: "mcp.argv",
  depends: { words },
  run: (d, { input }: Operation.Ctx<{ name: string; a: Record<string, unknown> }>): string[] => {
    const { str, list, opt, given } = d.words, a = input.a;
    switch (input.name) {
      case "road": return ["road", str(a.mission), ...(a.all === true ? ["--all"] : [])];
      case "leg": return ["leg", str(a.mission), str(a.leg), str(a.state), str(a.what), ...given(a, "after", "--after", str(a.after)), ...given(a, "under", "--under", str(a.under)), ...given(a, "waits", "--waits", list(a.waits).join(","))];
      case "open": return ["open", str(a.mission), str(a.stream), str(a.text), ...opt("--check", a.check), ...opt("--leg", a.leg), ...opt("--baseline-ok", a.baseline_ok)];
      case "log": return ["log", str(a.mission), str(a.stream), str(a.text)];
      case "close": return ["close", str(a.mission), str(a.stream), str(a.text)];
      case "note": return ["note", str(a.mission), str(a.leg), str(a.text)];
      case "claim": return ["claim", str(a.mission), ...list(a.paths)];
      case "free": return ["free", str(a.mission), ...(a.all === true ? ["--all"] : list(a.paths))];
      case "who": return ["who", ...list(a.paths)];
      case "rules": return ["rules", str(a.mission)];
      case "send": return ["send", str(a.mission), str(a.text), ...(a.ask === true ? ["--ask"] : [])];
      case "term": return ["term", ...opt("--name", a.name), "--wait", str(a.wait) || "9", "--", ...list(a.command)];
      case "terms": return ["terms", ...(str(a.read) !== "" ? ["--read", str(a.read)] : str(a.keys) !== "" ? ["--keys", str(a.keys), str(a.text), ...(a.enter === true ? ["--enter"] : [])] : [])];
      default: return [];
    }
  },
});

/** What is wrong with these arguments for this tool, or "" */
const wrong = operation({
  label: "mcp.wrong",
  depends: { words },
  run: (d, { input }: Operation.Ctx<{ t: Tool; a: Record<string, unknown> }>): string => {
    const { t, a } = input, { str, list } = d.words;
    for (const [k, v] of Object.entries(a)) {
      const p = Object.hasOwn(t.props, k) ? t.props[k] : undefined;
      if (!p) return `no argument ${k}`;
      const ok = p.type === "array" ? Array.isArray(v) && v.every((x) => typeof x === "string") : typeof v === p.type;
      if (!ok) return `${k} must be ${p.type === "array" ? "a list of strings" : `a ${p.type}`}`;
      if (p.enum && (typeof v !== "string" || !p.enum.includes(v))) return `${k}: one of ${p.enum.join(", ")}`;
    }
    const miss = t.required.filter((k) => { const v = a[k]; return v === undefined || v === "" || (Array.isArray(v) && v.length === 0); });
    if (miss.length > 0) return `missing: ${miss.join(", ")}`;
    switch (t.name) {
      // a word the command reads as its flag would free them all
      case "free": return a.all === true && list(a.paths).length > 0 ? "give paths or all, not both" : list(a.paths).some((p) => p.startsWith("--")) ? "a path does not start with --" : "";
      // the command reads this word as its flag
      case "send": return str(a.text) === "--ask" ? "the text cannot be --ask" : "";
      case "term": return a.wait !== undefined && !(Number(a.wait) > 0 && Number(a.wait) <= 9) ? "wait: minutes, more than 0 and at most 9" : "";
      case "terms": return str(a.read) !== "" && str(a.keys) !== "" ? "give read or keys, not both" : str(a.keys) !== "" && a.text === undefined ? "keys needs text" : "";
      default: return "";
    }
  },
});

/** The processes of a session: a check runs under timeout, which makes a process group of its own, but it stays in the
 *  session of the run. /proc on Linux; ps elsewhere. */
const session = resource({
  label: "mcp.session",
  factory: () => ({
    /** Signal a session. Once its leader has exited (gone: true), its pid may be another process's: only the members
     *  then, whose being there keeps the number taken. The group too, for a ps that does not give the session. */
    kill: (sid: number, sig: NodeJS.Signals, gone: boolean): void => {
      let members: number[];
      try {
        members = readdirSync("/proc").filter((d) => /^\d+$/.test(d)).flatMap((d) => {
          try { const st = readFileSync(`/proc/${d}/stat`, "utf8"); return Number(st.slice(st.lastIndexOf(")") + 2).split(" ")[3]) === sid ? [Number(d)] : []; } catch { return []; }
        });
      } catch {
        const r = spawnSync("ps", ["-A", "-o", "pid=,sess="], { encoding: "utf8" });
        members = (r.stdout ?? "").split("\n").map((l) => l.trim().split(/\s+/).map(Number)).flatMap(([p, s]) => (s === sid && p !== undefined ? [p] : []));
      }
      for (const p of new Set([...(gone ? [] : [sid]), ...members])) { try { process.kill(p, sig); } catch { /* gone */ } }
      if (!gone) { try { process.kill(-sid, sig); } catch { /* none */ } }
    },
  }),
});

/** This program, as it was started (the compiled bin, or bun with the script), run with a tool's words, in a session of
 *  its own (detached), so its end takes the checks it started too: when the time is up (MISSION_MCP_CALL_MS), when the
 *  client cancels, and when it exits and a check left a process behind (bun run dev &), which would hold its output
 *  open, and with it the calls after it. */
const runner = resource({
  label: "mcp.runner",
  depends: { session },
  factory: ({ session }): Run => {
    const ms = Number(process.env.MISSION_MCP_CALL_MS) || CALL_MS;
    return (argv, signal, env) => new Promise((done) => {
      const a1 = process.argv[1] ?? "";
      const [cmd = "", ...pre] = a1 !== "" && !a1.startsWith("/$bunfs/") && /\.[cm]?[jt]s$/.test(a1) ? [process.execPath, a1] : [process.execPath];
      const p = spawn(cmd, [...pre, ...argv], { env: { ...process.env, ...env, MISSION_VIA: "mcp" }, stdio: ["ignore", "pipe", "pipe"], detached: true }), o: Buffer[] = [], e: Buffer[] = [];
      let why = "", code: number | null = null, over = false, exited = false;
      const timers: ReturnType<typeof setTimeout>[] = [];
      const finish = () => {
        if (over) return;
        over = true;
        for (const t of timers) clearTimeout(t);
        p.stdout.destroy(); p.stderr.destroy();
        if (p.pid !== undefined) session.kill(p.pid, "SIGKILL", exited);
        done({ code: why === "" ? code : 1, out: Buffer.concat(o).toString("utf8"), err: [Buffer.concat(e).toString("utf8").replace(/\n+$/, ""), why].filter((x) => x !== "").join("\n") });
      };
      const end = (w: string) => {
        // a command that is done stays done: what it left goes in finish
        if (why !== "" || over || exited || p.pid === undefined) return;
        why = w;
        session.kill(p.pid, "SIGTERM", false);
        timers.push(setTimeout(finish, 2000));
      };
      timers.push(setTimeout(end, ms, `mission mcp: ended after ${Math.round(ms / 1000)}s`));
      signal?.addEventListener("abort", () => end("mission mcp: cancelled"));
      p.stdout.on("data", (b: Buffer) => o.push(b));
      p.stderr.on("data", (b: Buffer) => e.push(b));
      p.on("error", (err) => { why = why || err.message; finish(); });
      // a second for the last of its output, then what it left behind goes
      p.on("exit", (c) => { code = c; exited = true; timers.push(setTimeout(finish, 1000)); });
      p.on("close", () => finish());
    });
  },
});

/** One request in (it has an id), its answer out. env is this server's: who asks. */
const handle = operation({
  label: "mcp.handle",
  depends: { words, argv, wrong, runner },
  run: async (d, { input }: Operation.Ctx<{ m: Msg; env: Record<string, string | undefined>; signal?: AbortSignal }>): Promise<object> => {
    const { m, env, signal } = input, { str, reply, error, said, isRecord } = d.words;
    switch (m.method) {
      case "initialize": {
        const asked = str(m.params?.protocolVersion);
        return reply(m.id, { protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0], capabilities: { tools: {} }, serverInfo: { name: "mission", version: pkg.version }, instructions: INSTRUCTIONS });
      }
      case "ping": return reply(m.id, {});
      case "tools/list": return reply(m.id, { tools: toolList });
      case "tools/call": {
        const t = TOOLS.find((x) => x.name === m.params?.name);
        if (!t) return error(m.id, -32602, `no tool ${String(m.params?.name)}`);
        const raw = m.params?.arguments ?? {};
        if (!isRecord(raw)) return error(m.id, -32602, "arguments must be an object");
        const a = raw, w = d.wrong.run({ input: { t, a } });
        if (w !== "") return reply(m.id, said(w, true));
        // the command takes a caller with no agent id for the human: here the caller is always an agent, so a tool that
        // writes needs the harness to pass who it is (Claude Code passes its environment; others take an env list)
        // a sender's send (server/lead-mcp.ts, MISSION_FAR_SENDER) goes with no agent id: never as a lead
        if (t.writes && !env.PASEO_AGENT_ID && !(t.name === "send" && env.MISSION_FAR_SENDER)) return reply(m.id, said("mission mcp: no PASEO_AGENT_ID in this server's environment, so it cannot tell whose mission this is. The harness must pass it to the MCP server (its env). Read with road and who.", true));
        const r = await d.runner(d.argv.run({ input: { name: t.name, a } }), signal, env);
        const text = [r.out.replace(/\n+$/, ""), r.err.replace(/\n+$/, "")].filter((x) => x !== "").join("\n");
        // a lead on another host (server/lead-mcp.ts) gets the run as it was too: the mission command there prints both
        // streams and ends with the code, as the command here does (mission/hosts, the shim)
        const meta = env.MISSION_FAR_MISSION || env.MISSION_FAR_SENDER ? { _meta: { mission: { exit: r.code, out: r.out, err: r.err } } } : {};
        return reply(m.id, { ...said(text === "" ? `exit ${r.code}` : text, r.code !== 0), ...meta });
      }
      case undefined:
      default: return error(m.id, -32601, `no method ${String(m.method)}`);
    }
  },
});

/** The tool calls of the server: they run one at a time, in the order they came. A cancelled call gets no answer, as the
 *  spec says; a signal to the server (quit) ends the running call first: no orphan writes the ledger. */
const calls = resource({
  label: "mcp.calls",
  depends: { words },
  factory: ({ words }) => {
    let chain: Promise<void> = Promise.resolve();
    const pending = new Set<string | number>(), cancelled = new Set<string | number>();
    let now: { id: string | number; stop: AbortController } | null = null, quitting = false;
    return {
      pending: (id: string | number): boolean => pending.has(id),
      cancel: (rid: string | number): void => { if (pending.has(rid)) { cancelled.add(rid); if (now !== null && now.id === rid) now.stop.abort(); } },
      /** the call after those before it: its answer, or null when it was cancelled or the server quits */
      queue: (id: string | number, call: (signal: AbortSignal) => Promise<object>): Promise<object | null> => {
        pending.add(id);
        const res = chain.then(async (): Promise<object | null> => {
          if (cancelled.has(id) || quitting) return null;
          const stop = new AbortController();
          now = { id, stop };
          const a = await call(stop.signal).catch((err) => words.error(id, -32603, String(err)));
          now = null;
          return cancelled.has(id) ? null : a;
        }).finally(() => { pending.delete(id); cancelled.delete(id); });
        chain = res.then(() => {}, () => {});
        return res;
      },
      /** the server quits: the running call ends; the calls queued get no answer */
      quit: (): Promise<void> => { quitting = true; if (now !== null) now.stop.abort(); return chain; },
      /** the calls queued so far, done */
      done: (): Promise<void> => chain,
    };
  },
});

/** Where the answers go: this process's stdout. flushed: the callback of the last write came, so it is out. */
const wire = resource({
  label: "mcp.wire",
  factory: () => {
    let last: Promise<void> = Promise.resolve();
    return {
      write: (s: string): void => { last = new Promise<void>((done) => process.stdout.write(s, () => done())); },
      flushed: (): Promise<void> => last,
    };
  },
});

/** One message: its answer, or null (a notification, a cancelled call, an answer from the client). The tool calls
 *  queue; the rest (initialize, ping, tools/list) are answered at once. */
const answer = operation({
  label: "mcp.answer",
  depends: { words, calls, handle },
  run: (d, { input }: Operation.Ctx<{ m: unknown; env: Record<string, string | undefined> }>): Promise<object | null> => {
    const { m, env } = input, { error, isRecord, isId } = d.words;
    if (!isRecord(m)) return Promise.resolve(error(null, -32600, "invalid request"));
    const x = m;
    if (typeof x.method !== "string") return Promise.resolve("result" in x || "error" in x ? null : error(isId(x.id) ? x.id : null, -32600, "invalid request"));
    if (x.id === undefined) {
      // a notification: nothing runs, nothing is answered; a cancel ends its call
      if (x.method === "notifications/cancelled") {
        const rid = isRecord(x.params) ? x.params.requestId : undefined;
        if (isId(rid)) d.calls.cancel(rid);
      }
      return Promise.resolve(null);
    }
    const id = x.id;
    if (!isId(id) || x.jsonrpc !== "2.0") return Promise.resolve(error(null, -32600, "invalid request"));
    const msg: Msg = { jsonrpc: "2.0", id, method: x.method, params: isRecord(x.params) ? x.params : undefined };
    if (msg.method !== "tools/call") return d.handle.run({ input: { m: msg, env } });
    // an id that is still pending would share its cancel with the other call
    if (d.calls.pending(id)) return Promise.resolve(error(id, -32600, `id ${JSON.stringify(id)} is pending already`));
    return d.calls.queue(id, (signal) => d.handle.run({ input: { m: msg, env, signal } }));
  },
});

/** One line of input: its answers out. A batch (2025-03-26) gets one array back. */
const line = operation({
  label: "mcp.line",
  depends: { words, wire, answer },
  run: async (d, { input }: Operation.Ctx<{ line: string; env: Record<string, string | undefined> }>): Promise<void> => {
    const { env } = input;
    if (input.line.trim() === "") return;
    let m: unknown;
    try { m = JSON.parse(input.line); } catch { d.wire.write(`${JSON.stringify(d.words.error(null, -32700, "parse error"))}\n`); return; }
    if (!Array.isArray(m)) { const a = await d.answer.run({ input: { m, env } }); if (a !== null) d.wire.write(`${JSON.stringify(a)}\n`); return; }
    if (m.length === 0) { d.wire.write(`${JSON.stringify(d.words.error(null, -32600, "an empty batch"))}\n`); return; }
    const got = (await Promise.all(m.map((x: unknown) => d.answer.run({ input: { m: x, env } })))).filter((a) => a !== null);
    if (got.length > 0) d.wire.write(`${JSON.stringify(got)}\n`);
  },
});

/** Serve on stdin (or the input given) until it ends. A signal to the server ends the running call, then the process
 *  (signals: only the real entry sets it). */
export interface Serve {
  input?: AsyncIterable<Buffer | string>;
  env?: Record<string, string | undefined>;
  /** the server is the process: a signal ends the running call, then the process */
  signals?: boolean;
}
const serve = operation({
  label: "mcp.serve",
  depends: { calls, wire, line },
  run: async (d, { input: o }: Operation.Ctx<Serve>): Promise<number> => {
    const input = o.input ?? process.stdin, env = o.env ?? process.env;
    const sigs: [NodeJS.Signals, number][] = [["SIGTERM", 15], ["SIGINT", 2], ["SIGHUP", 1]];
    const ons = sigs.map(([s, n]) => [s, () => {
      void d.calls.quit().then(() => d.wire.flushed()).then(() => process.exit(128 + n));
    }] as const);
    if (o.signals) for (const [s, f] of ons) process.on(s, f);
    try {
      const dec = new StringDecoder("utf8");
      let buf = "";
      for await (const chunk of input) {
        buf += typeof chunk === "string" ? chunk : dec.write(chunk);
        let i: number;
        while ((i = buf.indexOf("\n")) >= 0) { void d.line.run({ input: { line: buf.slice(0, i).replace(/\r$/, ""), env } }); buf = buf.slice(i + 1); }
      }
      void d.line.run({ input: { line: (buf + dec.end()).replace(/\r$/, ""), env } });
      await d.calls.done();
      // the answers that are not tool calls are out after a turn of the loop
      await new Promise((done) => setTimeout(done, 0));
      // the answers out before the process ends: the callback of the last write comes when it is out
      await d.wire.flushed();
    } finally { for (const [s, f] of ons) process.off(s, f); }
    return 0;
  },
});

/** A lead on another host as its token names it (server/lead-tokens.ts Lead). */
export interface FarCaller { mission: string; agentId: string; serverId: string; name?: string; kind?: "sender"; to?: string[] }
/** A mission as a lead names it: <project>/<slug>, no path in it (as server/lead-tokens.ts MISSION). */
const MISSION_KEY = /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/;
/** The lines of the mission note that the tool itself writes and reads back (src/mission/ctx.ts worktreeOf, worktreeMade,
 *  checkoutOf): a lead on another host may not write them, or it would choose the folder where this machine runs git. */
const TOOL_LINES = /^\s*(worktree( made| gone)?:|checkout:|run:|host:)/i;
export type Refusal = { kind: "ok" } | { kind: "badMission"; text: string } | { kind: "notOwn"; text: string } | { kind: "toolLine"; text: string } | { kind: "notSender"; text: string };

/** Whether a lead on another host may make this call (server/lead-mcp.ts asks before each one): the trust boundary of the
 *  lead MCP (docs/research/hosts.md, Trust). A call that is not a tool call, or names no tool, is the handler's to answer. */
const refusal = operation({
  label: "mcp.refusal",
  depends: { words },
  run: (d, { input }: Operation.Ctx<{ lead: FarCaller; m: Msg }>): Refusal => {
    const { lead, m } = input;
    const raw = m.params?.arguments, a = d.words.isRecord(raw) ? raw : {};
    // a sender (a plain process on a host, not a lead): the list and send, only to the missions of its token
    if (lead.kind === "sender") {
      const at = `a sender on host ${lead.name ?? lead.serverId}`;
      if (m.method !== "tools/call") return m.method === "initialize" || m.method === "ping" || m.method === "tools/list" ? { kind: "ok" } : { kind: "notSender", text: `mission: ${at} only sends (send), not ${String(m.method)}` };
      if (m.params?.name !== "send") return { kind: "notSender", text: `mission: ${at} only sends (send), not ${String(m.params?.name)}` };
      if (typeof a.mission !== "string" || !(lead.to ?? []).includes(a.mission)) return { kind: "notSender", text: `mission: ${at} sends only to ${(lead.to ?? []).join(", ")}, not ${String(a.mission)}` };
      return { kind: "ok" };
    }
    if (m.method !== "tools/call") return { kind: "ok" };
    const t = TOOLS.find((x) => x.name === m.params?.name);
    if (!t) return { kind: "ok" };
    if ("mission" in a && (typeof a.mission !== "string" || !MISSION_KEY.test(a.mission))) return { kind: "badMission", text: "mission: a mission is <project>/<slug>, letters, digits, . _ -" };
    // term and terms name no mission: they act for the caller's own, which the command takes from the token (callerMission)
    const own = t.name === "term" || t.name === "terms";
    if (t.writes && t.name !== "send" && !own && a.mission !== lead.mission) return { kind: "notOwn", text: `mission: a lead on host ${lead.name ?? lead.serverId} writes only its own mission, ${lead.mission}` };
    if (t.name === "log" && a.stream === "-" && typeof a.text === "string" && TOOL_LINES.test(a.text)) return { kind: "toolLine", text: "mission: worktree, checkout, run and host lines of the mission note are the tool's own" };
    return { kind: "ok" };
  },
});

/** The server and its parts, as the cmd installs them; a test swaps the runner and the wire. */
export const mcpTool = capsule({
  label: "mcp",
  exports: { serve, handle, argv, runner, wire, refusal },
});
